import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import {
  PhoneOff,
  AlertTriangle,
  Shield,
  Volume2,
  VolumeX,
  Clock,
  Globe,
  User,
  Play,
  Pause,
  FileText,
  Radio,
  ArrowLeft,
  Bell,
  BellOff,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { useCallAnalysis } from '../context/CallAnalysisContext';
import { AudioSegment } from '@/types/callAnalysis';
import { BACKEND_URL, mapBackendSegment } from '@/lib/api';
import io, { Socket } from 'socket.io-client';

const CallAnalysis = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {
    callData,
    addSegment,
    setSegmentsBulk,
    setCurrentSegmentIndex,
    setAudioDuration,
    setSegmentDuration,
    setIsPlaying,
    setIsCompleted,
    setDetectedLanguage,
    sessionId,
    setSessionId,
  } = useCallAnalysis();

  const audioRef = useRef<HTMLAudioElement>(null);
  const socketRef = useRef<Socket | null>(null);
  const analysisStartedRef = useRef(false);
  const autoPlayAttemptedRef = useRef(false);
  const userPausedRef = useRef(false);
  const lastAlertedSegmentRef = useRef<number>(0);

  const analysisSessionId =
    searchParams.get('session') || location.state?.sessionId || sessionId;

  const [audioUrl, setAudioUrl] = useState<string>('');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(
    location.state?.audioDuration || callData.audioDuration || 0
  );
  const [expectedTotalSegments, setExpectedTotalSegments] = useState<number>(0);
  const [backendConnection, setBackendConnection] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [followLatest, setFollowLatest] = useState(false);
  const [alertSoundEnabled, setAlertSoundEnabled] = useState(true);
  const [callDuration, setCallDuration] = useState(0);
  const [analysisStage, setAnalysisStage] = useState<string>('Connecting...');
  const [analysisStatus, setAnalysisStatus] = useState<
    'waiting' | 'processing' | 'completed' | 'stopped' | 'error'
  >('waiting');
  const [segments, setSegments] = useState<AudioSegment[]>([]);

  // Persist session ID in context
  useEffect(() => {
    if (analysisSessionId && analysisSessionId !== sessionId) {
      setSessionId(analysisSessionId);
    }
  }, [analysisSessionId, sessionId, setSessionId]);

  // Create stable audio object URL (never inside JSX render!)
  useEffect(() => {
    if (callData.audioFile) {
      const objectUrl = URL.createObjectURL(callData.audioFile);
      setAudioUrl(objectUrl);
      return () => {
        URL.revokeObjectURL(objectUrl);
      };
    }
    if (analysisSessionId) {
      setAudioUrl(`${BACKEND_URL}/api/session/${encodeURIComponent(analysisSessionId)}/audio`);
    }
  }, [callData.audioFile, analysisSessionId]);

  // Call timer
  useEffect(() => {
    const interval = setInterval(() => {
      setCallDuration((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const formatTime = (seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // Play subtle Web Audio API alert beep on fraud detection
  const playFraudBeep = useCallback(() => {
    if (!alertSoundEnabled) return;
    try {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
      setTimeout(() => ctx.close().catch(() => {}), 350);
    } catch {
      // ignore Web Audio restrictions
    }
  }, [alertSoundEnabled]);

  const attemptAutoPlay = useCallback(() => {
    if (
      !audioRef.current ||
      autoPlayAttemptedRef.current ||
      userPausedRef.current
    ) {
      return;
    }
    autoPlayAttemptedRef.current = true;
    audioRef.current
      .play()
      .then(() => {
        setIsAudioPlaying(true);
        setIsPlaying(true);
        setAutoplayBlocked(false);
      })
      .catch(() => {
        setAutoplayBlocked(true);
        setIsAudioPlaying(false);
        setIsPlaying(false);
      });
  }, [setIsPlaying]);

  const togglePlayPause = () => {
    if (!audioRef.current) return;
    if (audioRef.current.paused) {
      userPausedRef.current = false;
      audioRef.current
        .play()
        .then(() => {
          setIsAudioPlaying(true);
          setIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => setAutoplayBlocked(true));
    } else {
      userPausedRef.current = true;
      audioRef.current.pause();
      setIsAudioPlaying(false);
      setIsPlaying(false);
    }
  };

  const seekToSegment = (seg: AudioSegment) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = seg.startTime;
    setCurrentTime(seg.startTime);
    setFollowLatest(false);
    if (audioRef.current.paused) {
      userPausedRef.current = false;
      audioRef.current
        .play()
        .then(() => {
          setIsAudioPlaying(true);
          setIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => {});
    }
  };

  const applySegmentsSnapshot = useCallback(
    (rawSegments: any[], segDurationFallback: number) => {
      if (!Array.isArray(rawSegments) || rawSegments.length === 0) return;
      const mapped = rawSegments
        .map((r) => mapBackendSegment(r, segDurationFallback))
        .sort((a, b) => a.id - b.id);
      setSegments(mapped);
      setSegmentsBulk(mapped);
      const firstSpeech = mapped.find((s) => !s.isSilence && s.language);
      if (firstSpeech) {
        setDetectedLanguage(firstSpeech.language);
      }
      attemptAutoPlay();
    },
    [setSegmentsBulk, setDetectedLanguage, attemptAutoPlay]
  );

  const startAnalysis = useCallback(async () => {
    if (!analysisSessionId || analysisStartedRef.current) return;
    analysisStartedRef.current = true;
    try {
      const response = await fetch(
        `${BACKEND_URL}/api/analyze/${encodeURIComponent(analysisSessionId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            segment_duration:
              location.state?.segmentDuration || callData.segmentDuration || 5,
          }),
        }
      );
      const data = await response.json();
      if (data.success) {
        setAnalysisStatus('processing');
        setAnalysisStage('Preparing audio segments...');
      } else {
        setConnectionError(data.error || 'Failed to start analysis');
        analysisStartedRef.current = false;
      }
    } catch (err: any) {
      setConnectionError(err?.message || 'Unable to reach backend server');
      analysisStartedRef.current = false;
    }
  }, [analysisSessionId, location.state, callData.segmentDuration]);

  // WebSocket setup & guaranteed session_sync
  useEffect(() => {
    if (!analysisSessionId) {
      navigate('/');
      return;
    }

    const socket = io(BACKEND_URL, {
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 5000,
      timeout: 10000,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setBackendConnection(true);
      setConnectionError(null);
      socket.emit('register_session', { session_id: analysisSessionId });
    });

    socket.on('connect_error', (err) => {
      setBackendConnection(false);
      setConnectionError(`WebSocket disconnected: ${err.message}`);
    });

    socket.on('disconnect', () => {
      setBackendConnection(false);
    });

    socket.on('session_error', (data) => {
      setConnectionError(data?.message || 'Session not found on backend');
      setAnalysisStatus('error');
    });

    socket.on('session_sync', (snap) => {
      if (!snap || snap.session_id !== analysisSessionId) return;
      if (snap.audio_duration > 0) {
        setDuration((prev) => (prev > 0 ? prev : snap.audio_duration));
        setAudioDuration(snap.audio_duration);
      }
      if (snap.segment_duration > 0) {
        setSegmentDuration(snap.segment_duration);
      }
      if (snap.total_segments > 0) {
        setExpectedTotalSegments(snap.total_segments);
      }
      if (snap.detected_language) {
        setDetectedLanguage(snap.detected_language);
      }
      if (Array.isArray(snap.segments) && snap.segments.length > 0) {
        applySegmentsSnapshot(snap.segments, snap.segment_duration || 5);
      }

      if (snap.status === 'completed') {
        setAnalysisStatus('completed');
        setAnalysisStage('Analysis complete');
        setIsCompleted(true);
      } else if (snap.status === 'stopped') {
        setAnalysisStatus('stopped');
        setAnalysisStage('Analysis stopped');
      } else if (snap.status === 'error') {
        setAnalysisStatus('error');
        setConnectionError(snap.error || 'Analysis failed');
      } else if (snap.status === 'processing') {
        setAnalysisStatus('processing');
        setAnalysisStage('Analyzing audio in real time...');
      } else {
        startAnalysis();
      }
    });

    socket.on('analysis_started', (data) => {
      if (data.session_id !== analysisSessionId) return;
      setAnalysisStatus('processing');
      setExpectedTotalSegments(data.total_segments || 0);
      if (data.audio_duration > 0) {
        setDuration((prev) => (prev > 0 ? prev : data.audio_duration));
        setAudioDuration(data.audio_duration);
      }
      setAnalysisStage(`Analyzing 0 / ${data.total_segments || '?'} segments...`);
    });

    socket.on('analysis_progress', (data) => {
      if (data.session_id !== analysisSessionId) return;
      setAnalysisStage(
        `Transcribing & classifying segment ${data.current_segment} of ${data.total_segments}...`
      );
    });

    socket.on('segment_update', (data) => {
      if (data.session_id !== analysisSessionId || !data.segment) return;
      const mapped = mapBackendSegment(data.segment, callData.segmentDuration || 5);

      setSegments((prev) => {
        const idx = prev.findIndex((s) => s.id === mapped.id);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = mapped;
          return next;
        }
        return [...prev, mapped].sort((a, b) => a.id - b.id);
      });

      addSegment(mapped);
      if (!mapped.isSilence && mapped.language) {
        setDetectedLanguage(mapped.language);
      }
      if (data.expected_total_segments) {
        setExpectedTotalSegments(data.expected_total_segments);
      }
      setAnalysisStatus('processing');

      if (
        mapped.classification === 'fraud' &&
        lastAlertedSegmentRef.current < mapped.id
      ) {
        lastAlertedSegmentRef.current = mapped.id;
        playFraudBeep();
      }

      attemptAutoPlay();
    });

    socket.on('analysis_complete', (data) => {
      if (data.session_id !== analysisSessionId) return;
      if (Array.isArray(data.segments)) {
        applySegmentsSnapshot(data.segments, callData.segmentDuration || 5);
      }
      setAnalysisStatus('completed');
      setAnalysisStage('All segments analyzed');
      setIsCompleted(true);
    });

    socket.on('analysis_stopped', (data) => {
      if (data.session_id !== analysisSessionId) return;
      setAnalysisStatus('stopped');
      setAnalysisStage('Stopped by user');
      setIsPlaying(false);
      setIsAudioPlaying(false);
    });

    socket.on('analysis_error', (data) => {
      if (data.session_id !== analysisSessionId) return;
      setAnalysisStatus('error');
      setConnectionError(data.message || 'Analysis failed');
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [
    analysisSessionId,
    navigate,
    addSegment,
    applySegmentsSnapshot,
    attemptAutoPlay,
    callData.segmentDuration,
    playFraudBeep,
    setAudioDuration,
    setDetectedLanguage,
    setIsCompleted,
    setIsPlaying,
    setSegmentDuration,
    startAnalysis,
  ]);

  // Fallback polling when WebSocket is offline during active processing
  useEffect(() => {
    if (!analysisSessionId || analysisStatus !== 'processing' || backendConnection) {
      return;
    }
    const poll = setInterval(async () => {
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/session/${encodeURIComponent(analysisSessionId)}/results`
        );
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.segments)) {
          applySegmentsSnapshot(data.segments, data.segment_duration || 5);
        }
        if (data.status === 'completed') {
          setAnalysisStatus('completed');
          setIsCompleted(true);
        }
      } catch {
        // retry on next tick
      }
    }, 3000);
    return () => clearInterval(poll);
  }, [
    analysisSessionId,
    analysisStatus,
    backendConnection,
    applySegmentsSnapshot,
    setIsCompleted,
  ]);

  // Audio element events
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        setAudioDuration(audio.duration);
      }
    };
    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onPlay = () => {
      setIsAudioPlaying(true);
      setIsPlaying(true);
      setAutoplayBlocked(false);
    };
    const onPause = () => {
      setIsAudioPlaying(false);
      setIsPlaying(false);
    };
    const onEnded = () => {
      setIsAudioPlaying(false);
      setIsPlaying(false);
      if (analysisStatus === 'completed') {
        setIsCompleted(true);
        navigate(`/report?session=${encodeURIComponent(analysisSessionId || '')}`, {
          state: { sessionId: analysisSessionId, audioComplete: true },
        });
      }
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [
    audioUrl,
    analysisStatus,
    analysisSessionId,
    navigate,
    setAudioDuration,
    setIsCompleted,
    setIsPlaying,
  ]);

  // Determine active segment by exact timestamp or latest live prediction
  const activeSegment = useMemo(() => {
    if (segments.length === 0) return null;
    if (followLatest || (!isAudioPlaying && currentTime === 0)) {
      const latestSpeech = [...segments].reverse().find((s) => !s.isSilence);
      return latestSpeech || segments[segments.length - 1];
    }
    const exactMatch = segments.find(
      (s) => currentTime >= s.startTime && currentTime < s.endTime
    );
    if (exactMatch) return exactMatch;
    const pastSegments = segments.filter((s) => s.startTime <= currentTime);
    if (pastSegments.length > 0) return pastSegments[pastSegments.length - 1];
    return segments[0];
  }, [segments, currentTime, isAudioPlaying, followLatest]);

  const latestPredictedSegment = useMemo(() => {
    if (segments.length === 0) return null;
    return [...segments].reverse().find((s) => !s.isSilence) || segments[segments.length - 1];
  }, [segments]);

  useEffect(() => {
    if (activeSegment) {
      setCurrentSegmentIndex(activeSegment.id - 1);
    }
  }, [activeSegment, setCurrentSegmentIndex]);

  const speechSegments = useMemo(
    () => segments.filter((s) => !s.isSilence),
    [segments]
  );

  const overallRiskStats = useMemo(() => {
    const fraudCount = speechSegments.filter((s) => s.classification === 'fraud').length;
    const spamCount = speechSegments.filter((s) => s.classification === 'spam').length;
    const maxRisk = speechSegments.reduce(
      (acc, s) => Math.max(acc, s.riskScore ?? 0),
      0
    );
    return { fraudCount, spamCount, maxRisk };
  }, [speechSegments]);

  const activeClassification = activeSegment?.classification || 'normal';
  const playbackProgress =
    duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const analysisProgress =
    expectedTotalSegments > 0
      ? Math.min(100, (segments.length / expectedTotalSegments) * 100)
      : analysisStatus === 'completed'
      ? 100
      : 0;

  const handleEndCall = async () => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsAudioPlaying(false);
    setIsPlaying(false);
    setIsCompleted(true);

    if (analysisSessionId && analysisStatus === 'processing') {
      try {
        await fetch(
          `${BACKEND_URL}/api/session/${encodeURIComponent(analysisSessionId)}/stop`,
          { method: 'POST' }
        );
      } catch {
        // ignore stop error
      }
    }

    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    navigate(`/report?session=${encodeURIComponent(analysisSessionId || '')}`, {
      state: { sessionId: analysisSessionId, manualStop: true },
    });
  };

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      <div
        className={`absolute inset-0 transition-all duration-500 ${
          activeClassification === 'fraud'
            ? 'bg-[radial-gradient(ellipse_at_center,hsl(0_84%_60%/0.18),transparent_70%)]'
            : activeClassification === 'spam'
            ? 'bg-[radial-gradient(ellipse_at_center,hsl(38_92%_50%/0.15),transparent_70%)]'
            : 'bg-[radial-gradient(ellipse_at_center,hsl(142_76%_45%/0.1),transparent_70%)]'
        }`}
      />

      {audioUrl && (
        <audio ref={audioRef} src={audioUrl} className="hidden" preload="auto" />
      )}

      <div className="relative z-10 container mx-auto px-4 py-6 min-h-screen flex flex-col max-w-5xl">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <Button variant="ghost" size="sm" onClick={() => navigate('/')}>
            <ArrowLeft className="w-4 h-4 mr-2" />
            Home
          </Button>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border ${
                backendConnection
                  ? 'bg-primary/10 text-primary border-primary/30'
                  : 'bg-destructive/10 text-destructive border-destructive/30'
              }`}
            >
              <Radio
                className={`w-3.5 h-3.5 ${
                  backendConnection && analysisStatus === 'processing'
                    ? 'animate-pulse'
                    : ''
                }`}
              />
              <span>
                {analysisStatus === 'completed'
                  ? 'Analysis Complete'
                  : analysisStatus === 'processing'
                  ? analysisStage
                  : analysisStatus === 'stopped'
                  ? 'Stopped'
                  : backendConnection
                  ? 'Connected'
                  : 'Reconnecting...'}
              </span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card border border-border text-muted-foreground">
              <Clock className="w-3.5 h-3.5" />
              <span>{formatTime(callDuration)}</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card border border-border text-muted-foreground">
              <Globe className="w-3.5 h-3.5" />
              <span>{callData.detectedLanguage}</span>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setAlertSoundEnabled((v) => !v)}
              title="Toggle fraud alert sound"
            >
              {alertSoundEnabled ? (
                <Bell className="w-3.5 h-3.5 text-primary" />
              ) : (
                <BellOff className="w-3.5 h-3.5 text-muted-foreground" />
              )}
            </Button>
          </div>
        </div>

        {connectionError && (
          <div className="mb-4 p-3 rounded-xl bg-destructive/15 border border-destructive/40 text-sm text-destructive flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{connectionError}</span>
          </div>
        )}

        {/* Live Fraud Alert Banner if fraud was detected anywhere in call */}
        {overallRiskStats.fraudCount > 0 && (
          <div className="mb-4 p-4 rounded-xl bg-destructive/15 border border-destructive/50 flex flex-wrap items-center justify-between gap-3 glow-fraud">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-6 h-6 text-destructive shrink-0 animate-pulse" />
              <div>
                <p className="font-bold text-destructive">
                  HIGH RISK: {overallRiskStats.fraudCount} Fraudulent Segment
                  {overallRiskStats.fraudCount > 1 ? 's' : ''} Detected (Peak Risk:{' '}
                  {overallRiskStats.maxRisk}%)
                </p>
                <p className="text-xs text-muted-foreground">
                  Do not share OTPs, bank details, or remote screen access.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                navigate(
                  `/report?session=${encodeURIComponent(analysisSessionId || '')}`,
                  { state: { sessionId: analysisSessionId } }
                )
              }
            >
              View Risk Report
            </Button>
          </div>
        )}

        {/* Current Segment Classification Card */}
        <Card
          className={`glass-card mb-5 transition-all duration-300 ${
            activeClassification === 'fraud'
              ? 'border-destructive/60 glow-fraud'
              : activeClassification === 'spam'
              ? 'border-[hsl(38_92%_50%/0.6)] glow-spam'
              : 'border-primary/30'
          }`}
        >
          <CardContent className="p-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div
                  className={`p-3 rounded-2xl ${
                    activeClassification === 'fraud'
                      ? 'bg-destructive/15'
                      : activeClassification === 'spam'
                      ? 'bg-[hsl(38_92%_50%/0.15)]'
                      : 'bg-primary/15'
                  }`}
                >
                  {activeClassification === 'normal' ? (
                    <Shield className="w-8 h-8 text-primary" />
                  ) : (
                    <AlertTriangle
                      className={`w-8 h-8 ${
                        activeClassification === 'fraud'
                          ? 'text-destructive'
                          : 'text-[hsl(38_92%_50%)]'
                      }`}
                    />
                  )}
                </div>

                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2
                      className={`text-xl font-bold ${
                        activeClassification === 'fraud'
                          ? 'text-destructive'
                          : activeClassification === 'spam'
                          ? 'text-[hsl(38_92%_50%)]'
                          : 'text-primary'
                      }`}
                    >
                      {!activeSegment
                        ? 'Initializing Real-Time Analysis...'
                        : activeSegment.isSilence
                        ? 'Silence / No Speech'
                        : activeClassification === 'fraud'
                        ? 'FRAUD DETECTED'
                        : activeClassification === 'spam'
                        ? 'SPAM DETECTED'
                        : 'Normal Conversation'}
                    </h2>
                    {activeSegment && !activeSegment.isSilence && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-muted font-medium">
                        Risk: {activeSegment.riskScore ?? 0}/100
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    {activeSegment?.reason ||
                      'Streaming audio segments for transcription, translation & risk scoring'}
                  </p>
                </div>
              </div>

              {/* Probabilities + Segment Counter */}
              <div className="flex items-center gap-6">
                {activeSegment && !activeSegment.isSilence && (
                  <div className="grid grid-cols-3 gap-3 text-center text-xs">
                    <div>
                      <p className="text-muted-foreground">Fraud</p>
                      <p className="font-bold text-destructive">
                        {(activeSegment.fraudProbability * 100).toFixed(0)}%
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Spam</p>
                      <p className="font-bold text-[hsl(38_92%_50%)]">
                        {(activeSegment.spamProbability * 100).toFixed(0)}%
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Normal</p>
                      <p className="font-bold text-primary">
                        {((activeSegment.normalProbability ?? 0) * 100).toFixed(0)}%
                      </p>
                    </div>
                  </div>
                )}

                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Analyzed</p>
                  <p className="text-xl font-bold">
                    {segments.length}
                    {expectedTotalSegments > 0 ? ` / ${expectedTotalSegments}` : ''}
                  </p>
                </div>
              </div>
            </div>

            {/* Active Red-Flag Indicators */}
            {activeSegment?.indicators && activeSegment.indicators.length > 0 && (
              <div className="mt-4 pt-3 border-t border-border/50 flex flex-wrap gap-2">
                {activeSegment.indicators.map((ind, idx) => (
                  <span
                    key={idx}
                    className={`text-xs px-2.5 py-1 rounded-full font-medium border ${
                      ind.category === 'fraud'
                        ? 'bg-destructive/10 text-destructive border-destructive/30'
                        : 'bg-[hsl(38_92%_50%/0.1)] text-[hsl(38_92%_50%)] border-[hsl(38_92%_50%/0.3)]'
                    }`}
                  >
                    {ind.label}: &ldquo;{ind.matched}&rdquo;
                  </span>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Live Transcription & Translation + Timeline */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 mb-6">
          {/* Left 2 columns: Active Transcription & Translation */}
          <Card className="glass-card lg:col-span-2 flex flex-col">
            <CardContent className="p-6 flex-1 flex flex-col space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <User className="w-4 h-4 text-primary" />
                  <h3 className="font-semibold">
                    {followLatest ? 'Latest Live Segment' : 'Synced Call Transcript'}
                  </h3>
                  {activeSegment && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                      #{activeSegment.id} ({activeSegment.timestamp})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setFollowLatest((v) => !v)}
                    className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${
                      followLatest
                        ? 'bg-primary/15 text-primary border-primary/40'
                        : 'bg-muted/50 text-muted-foreground border-border'
                    }`}
                  >
                    {followLatest ? 'Following Live Feed' : 'Synced to Audio'}
                  </button>
                </div>
              </div>

              {/* Original Language */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs text-muted-foreground uppercase tracking-wide">
                  <Globe className="w-3.5 h-3.5" />
                  <span>
                    Original ({activeSegment?.language || callData.detectedLanguage})
                  </span>
                </div>
                <div className="p-4 rounded-xl bg-muted/50 min-h-[84px] flex items-center">
                  <p className="text-base leading-relaxed">
                    {activeSegment ? (
                      activeSegment.isSilence ? (
                        <span className="text-muted-foreground italic">
                          (Silence / background noise in {activeSegment.timestamp})
                        </span>
                      ) : (
                        activeSegment.transcription
                      )
                    ) : (
                      <span className="text-muted-foreground italic">
                        Waiting for first real-time segment...
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {/* English Translation */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs text-muted-foreground uppercase tracking-wide">
                  <Globe className="w-3.5 h-3.5" />
                  <span>English Translation</span>
                </div>
                <div className="p-4 rounded-xl bg-primary/5 border border-primary/15 min-h-[84px] flex items-center">
                  <p className="text-base leading-relaxed">
                    {activeSegment ? (
                      activeSegment.isSilence ? (
                        <span className="text-muted-foreground italic">
                          (No speech detected)
                        </span>
                      ) : (
                        activeSegment.translation
                      )
                    ) : (
                      <span className="text-muted-foreground italic">
                        Live English translation will appear here...
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {/* Live Ahead Ticker if backend is ahead of audio */}
              {latestPredictedSegment &&
                activeSegment &&
                latestPredictedSegment.id !== activeSegment.id && (
                  <div className="p-3 rounded-xl bg-card border border-border/70 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-primary mr-2">
                        Latest Predicted (#{latestPredictedSegment.id}):
                      </span>
                      <span className="text-muted-foreground truncate">
                        {latestPredictedSegment.translation}
                      </span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-semibold shrink-0 ${
                        latestPredictedSegment.classification === 'fraud'
                          ? 'bg-destructive/20 text-destructive'
                          : latestPredictedSegment.classification === 'spam'
                          ? 'bg-[hsl(38_92%_50%/0.2)] text-[hsl(38_92%_50%)]'
                          : 'bg-primary/20 text-primary'
                      }`}
                    >
                      {latestPredictedSegment.classification.toUpperCase()}
                    </span>
                  </div>
                )}
            </CardContent>
          </Card>

          {/* Right column: Live Segment Feed (click to seek) */}
          <Card className="glass-card flex flex-col">
            <CardContent className="p-5 flex-1 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-sm">
                  Live Prediction Feed ({segments.length})
                </h3>
                <span className="text-xs text-muted-foreground">Click to seek</span>
              </div>

              <div className="flex-1 space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {segments.length === 0 ? (
                  <div className="h-40 flex items-center justify-center text-xs text-muted-foreground italic text-center">
                    Processing first {callData.segmentDuration}s chunk...
                  </div>
                ) : (
                  segments
                    .slice()
                    .reverse()
                    .map((seg) => {
                      const isActive = activeSegment?.id === seg.id;
                      return (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => seekToSegment(seg)}
                          className={`w-full text-left p-3 rounded-lg text-xs transition-all border ${
                            isActive
                              ? 'ring-2 ring-primary/60 bg-card'
                              : 'bg-muted/30 hover:bg-muted/60'
                          } ${
                            seg.classification === 'fraud'
                              ? 'border-destructive/50'
                              : seg.classification === 'spam'
                              ? 'border-[hsl(38_92%_50%/0.5)]'
                              : 'border-border/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="font-medium text-foreground">
                              #{seg.id} • {seg.timestamp}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded font-semibold ${
                                seg.isSilence
                                  ? 'bg-muted text-muted-foreground'
                                  : seg.classification === 'fraud'
                                  ? 'bg-destructive/20 text-destructive'
                                  : seg.classification === 'spam'
                                  ? 'bg-[hsl(38_92%_50%/0.2)] text-[hsl(38_92%_50%)]'
                                  : 'bg-primary/20 text-primary'
                              }`}
                            >
                              {seg.isSilence ? 'SILENCE' : seg.classification.toUpperCase()}
                            </span>
                          </div>
                          <p className="text-muted-foreground line-clamp-2">
                            {seg.isSilence
                              ? 'No speech detected'
                              : seg.translation || seg.transcription}
                          </p>
                        </button>
                      );
                    })
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Playback & Analysis Progress Controls */}
        <Card className="glass-card">
          <CardContent className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs text-muted-foreground mb-1">
                  <span>Audio Playback</span>
                  <span>
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </span>
                </div>
                <Progress value={playbackProgress} className="h-2" />
              </div>

              <div>
                <div className="flex justify-between text-xs text-muted-foreground mb-1">
                  <span>Backend AI Analysis</span>
                  <span>
                    {segments.length}
                    {expectedTotalSegments > 0 ? ` / ${expectedTotalSegments}` : ''} segments
                  </span>
                </div>
                <Progress value={analysisProgress} className="h-2" />
              </div>
            </div>

            {autoplayBlocked && (
              <div className="text-center text-xs text-[hsl(38_92%_50%)]">
                Browser blocked autoplay — press Play below to listen in sync.
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                variant="outline"
                size="lg"
                onClick={togglePlayPause}
                disabled={!audioUrl}
              >
                {isAudioPlaying ? (
                  <>
                    <Pause className="w-4 h-4 mr-2" />
                    Pause Audio
                  </>
                ) : (
                  <>
                    {audioUrl ? (
                      <Play className="w-4 h-4 mr-2" />
                    ) : (
                      <VolumeX className="w-4 h-4 mr-2" />
                    )}
                    Play Audio
                  </>
                )}
              </Button>

              <Button
                variant="secondary"
                size="lg"
                disabled={segments.length === 0}
                onClick={() =>
                  navigate(
                    `/report?session=${encodeURIComponent(analysisSessionId || '')}`,
                    { state: { sessionId: analysisSessionId } }
                  )
                }
              >
                <FileText className="w-4 h-4 mr-2" />
                View Report
              </Button>

              <Button
                variant="destructive"
                size="lg"
                className="glow-fraud"
                onClick={handleEndCall}
              >
                <PhoneOff className="w-4 h-4 mr-2" />
                {analysisStatus === 'processing' ? 'Stop & Finish' : 'End Call'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default CallAnalysis;
