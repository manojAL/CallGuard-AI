import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Mic,
  MicOff,
  Shield,
  AlertTriangle,
  Globe,
  ArrowLeft,
  Radio,
  FileText,
  Volume2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { useCallAnalysis } from '../context/CallAnalysisContext';
import { AudioSegment } from '@/types/callAnalysis';
import { BACKEND_URL, mapBackendSegment } from '@/lib/api';
import io, { Socket } from 'socket.io-client';

const CHUNK_MS = 4000;

function pickSupportedMimeType(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result as string;
      const idx = dataUrl.indexOf(',');
      resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio chunk'));
    reader.readAsDataURL(blob);
  });
}

const LiveMonitor = () => {
  const navigate = useNavigate();
  const {
    resetAnalysis,
    setSessionId,
    addSegment,
    setDetectedLanguage,
    setIsCompleted,
  } = useCallAnalysis();

  const socketRef = useRef<Socket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const cycleTimerRef = useRef<number | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunkCounterRef = useRef<number>(0);
  const sessionIdRef = useRef<string | null>(null);
  const isRecordingRef = useRef<boolean>(false);

  const [isRecording, setIsRecording] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [backendConnected, setBackendConnected] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [segments, setSegments] = useState<AudioSegment[]>([]);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);

  useEffect(() => {
    if (!isRecording) return;
    const t = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [isRecording]);

  const stopMediaResources = useCallback(() => {
    isRecordingRef.current = false;
    if (cycleTimerRef.current !== null) {
      window.clearInterval(cycleTimerRef.current);
      cycleTimerRef.current = null;
    }
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
    setIsRecording(false);
  }, []);

  useEffect(() => {
    return () => {
      stopMediaResources();
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
    };
  }, [stopMediaResources]);

  const startRecorderCycle = useCallback((stream: MediaStream, mimeType: string) => {
    const startSingleRecorder = () => {
      if (!isRecordingRef.current || !stream.active) return;
      const chunks: BlobPart[] = [];
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (chunks.length === 0 || !sessionIdRef.current || !socketRef.current?.connected) {
          return;
        }
        try {
          const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
          if (blob.size < 256) return;
          chunkCounterRef.current += 1;
          const idx = chunkCounterRef.current;
          const b64 = await blobToBase64(blob);
          const chunkSec = CHUNK_MS / 1000;
          socketRef.current.emit('live_audio_chunk', {
            session_id: sessionIdRef.current,
            audio_base64: b64,
            mime_type: mimeType || 'audio/webm',
            chunk_index: idx,
            start_time: (idx - 1) * chunkSec,
            end_time: idx * chunkSec,
          });
        } catch {
          // skip failed chunk gracefully
        }
      };

      recorderRef.current = recorder;
      recorder.start();
    };

    startSingleRecorder();

    cycleTimerRef.current = window.setInterval(() => {
      if (!isRecordingRef.current) return;
      if (recorderRef.current && recorderRef.current.state === 'recording') {
        recorderRef.current.stop();
      }
      startSingleRecorder();
    }, CHUNK_MS);
  }, []);

  const handleStartLive = async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone capture is not supported in this browser.');
      return;
    }

    setIsStarting(true);
    resetAnalysis();
    setSegments([]);
    setElapsedSeconds(0);
    chunkCounterRef.current = 0;

    try {
      const res = await fetch(`${BACKEND_URL}/api/live/start`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.session_id) {
        throw new Error(data.error || 'Failed to start live session on backend');
      }

      const sid = data.session_id as string;
      sessionIdRef.current = sid;
      setLiveSessionId(sid);
      setSessionId(sid);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      // Connect WebSocket for this live session
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
      const socket = io(BACKEND_URL, {
        reconnection: true,
        transports: ['websocket', 'polling'],
      });
      socketRef.current = socket;

      socket.on('connect', () => {
        setBackendConnected(true);
        socket.emit('register_session', { session_id: sid });
      });

      socket.on('disconnect', () => {
        setBackendConnected(false);
      });

      socket.on('segment_update', (payload) => {
        if (payload.session_id !== sid || !payload.segment) return;
        const mapped = mapBackendSegment(payload.segment, CHUNK_MS / 1000);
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
      });

      // Audio volume meter
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const audioCtx = new AudioCtx();
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buffer = new Uint8Array(analyser.frequencyBinCount);

        const updateMeter = () => {
          if (!isRecordingRef.current) return;
          analyser.getByteFrequencyData(buffer);
          const avg = buffer.reduce((a, b) => a + b, 0) / buffer.length;
          setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
          animFrameRef.current = requestAnimationFrame(updateMeter);
        };
        isRecordingRef.current = true;
        animFrameRef.current = requestAnimationFrame(updateMeter);
      } else {
        isRecordingRef.current = true;
      }

      const mimeType = pickSupportedMimeType();
      startRecorderCycle(stream, mimeType);
      setIsRecording(true);
    } catch (err: any) {
      stopMediaResources();
      setErrorMsg(
        err?.message || 'Unable to access microphone or connect to backend.'
      );
    } finally {
      setIsStarting(false);
    }
  };

  const handleStopAndReport = async () => {
    stopMediaResources();
    setIsCompleted(true);
    if (sessionIdRef.current) {
      try {
        await fetch(
          `${BACKEND_URL}/api/session/${encodeURIComponent(sessionIdRef.current)}/stop`,
          { method: 'POST' }
        );
      } catch {
        // ignore
      }
      navigate(`/report?session=${encodeURIComponent(sessionIdRef.current)}`, {
        state: { sessionId: sessionIdRef.current },
      });
    }
  };

  const latestSpeech = useMemo(() => {
    const nonSilent = [...segments].reverse().find((s) => !s.isSilence);
    return nonSilent || segments[segments.length - 1] || null;
  }, [segments]);

  const activeClass = latestSpeech?.classification || 'normal';

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      <div
        className={`absolute inset-0 transition-all duration-500 ${
          activeClass === 'fraud'
            ? 'bg-[radial-gradient(ellipse_at_center,hsl(0_84%_60%/0.18),transparent_70%)]'
            : activeClass === 'spam'
            ? 'bg-[radial-gradient(ellipse_at_center,hsl(38_92%_50%/0.15),transparent_70%)]'
            : 'bg-[radial-gradient(ellipse_at_center,hsl(142_76%_45%/0.1),transparent_70%)]'
        }`}
      />

      <div className="relative z-10 container mx-auto px-4 py-6 max-w-4xl min-h-screen flex flex-col">
        <div className="flex items-center justify-between gap-3 mb-6">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              stopMediaResources();
              navigate('/');
            }}
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to Home
          </Button>

          <div className="flex items-center gap-3 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border ${
                isRecording
                  ? 'bg-destructive/10 text-destructive border-destructive/30'
                  : 'bg-card text-muted-foreground border-border'
              }`}
            >
              <Radio className={`w-3.5 h-3.5 ${isRecording ? 'animate-pulse' : ''}`} />
              {isRecording ? `Live • ${formatTime(elapsedSeconds)}` : 'Standby'}
            </span>
            <span className="px-3 py-1.5 rounded-full bg-card border border-border text-muted-foreground">
              {backendConnected ? 'Server Synced' : 'Ready'}
            </span>
          </div>
        </div>

        <header className="text-center mb-6">
          <h1 className="text-3xl font-bold mb-2">Live Microphone Call Monitor</h1>
          <p className="text-sm text-muted-foreground">
            Streams 4-second audio chunks for instant multilingual transcription, translation &amp; fraud alerts.
          </p>
        </header>

        {errorMsg && (
          <div className="mb-4 p-4 rounded-xl bg-destructive/15 border border-destructive/40 text-sm text-destructive flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Mic Control & Volume Meter */}
        <Card className="glass-card mb-6">
          <CardContent className="p-6 space-y-4">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div
                  className={`p-3 rounded-2xl ${
                    isRecording ? 'bg-destructive/15' : 'bg-primary/15'
                  }`}
                >
                  {isRecording ? (
                    <Mic className="w-6 h-6 text-destructive animate-pulse" />
                  ) : (
                    <MicOff className="w-6 h-6 text-primary" />
                  )}
                </div>
                <div>
                  <p className="font-semibold">
                    {isRecording
                      ? 'Listening & Analyzing Live...'
                      : 'Press Start to Monitor Microphone'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Speak or place call audio on speakerphone near your microphone
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                {!isRecording ? (
                  <Button
                    size="lg"
                    className="glow-primary"
                    onClick={handleStartLive}
                    disabled={isStarting}
                  >
                    <Mic className="w-4 h-4 mr-2" />
                    {isStarting ? 'Starting...' : 'Start Live Monitor'}
                  </Button>
                ) : (
                  <Button
                    size="lg"
                    variant="destructive"
                    onClick={handleStopAndReport}
                  >
                    <FileText className="w-4 h-4 mr-2" />
                    Stop &amp; View Report
                  </Button>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Volume2 className="w-3.5 h-3.5" />
                  Input Level
                </span>
                <span>{micLevel}%</span>
              </div>
              <Progress value={micLevel} className="h-2" />
            </div>
          </CardContent>
        </Card>

        {/* Live Status & Translation */}
        <Card
          className={`glass-card mb-6 ${
            activeClass === 'fraud'
              ? 'border-destructive/60 glow-fraud'
              : activeClass === 'spam'
              ? 'border-[hsl(38_92%_50%/0.6)] glow-spam'
              : 'border-primary/30'
          }`}
        >
          <CardContent className="p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                {activeClass === 'normal' ? (
                  <Shield className="w-7 h-7 text-primary" />
                ) : (
                  <AlertTriangle
                    className={`w-7 h-7 ${
                      activeClass === 'fraud'
                        ? 'text-destructive'
                        : 'text-[hsl(38_92%_50%)]'
                    }`}
                  />
                )}
                <div>
                  <h2 className="text-lg font-bold">
                    {!latestSpeech
                      ? 'Waiting for speech...'
                      : latestSpeech.isSilence
                      ? 'Listening (Silence)'
                      : activeClass === 'fraud'
                      ? 'FRAUD DETECTED'
                      : activeClass === 'spam'
                      ? 'SPAM DETECTED'
                      : 'Normal Speech'}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {latestSpeech?.reason || 'Real-time classification updates every 4 seconds'}
                  </p>
                </div>
              </div>
              {latestSpeech && !latestSpeech.isSilence && (
                <span className="text-sm font-bold px-3 py-1 rounded-full bg-muted">
                  Risk: {latestSpeech.riskScore ?? 0}/100
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-muted/50">
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                  <Globe className="w-3.5 h-3.5" />
                  Live Transcription ({latestSpeech?.language || 'Detecting'})
                </p>
                <p className="text-sm leading-relaxed">
                  {latestSpeech && !latestSpeech.isSilence
                    ? latestSpeech.transcription
                    : 'Speak to see live transcription...'}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-primary/5 border border-primary/15">
                <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                  <Globe className="w-3.5 h-3.5" />
                  Live English Translation
                </p>
                <p className="text-sm leading-relaxed">
                  {latestSpeech && !latestSpeech.isSilence
                    ? latestSpeech.translation
                    : 'English translation will appear here...'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Stream History */}
        <Card className="glass-card flex-1">
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold">
                Live Stream Log ({segments.length} chunks)
              </h3>
              {liveSessionId && segments.length > 0 && !isRecording && (
                <Button
                  size="sm"
                  onClick={() =>
                    navigate(`/report?session=${encodeURIComponent(liveSessionId)}`, {
                      state: { sessionId: liveSessionId },
                    })
                  }
                >
                  Open Full Report
                </Button>
              )}
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto">
              {segments
                .slice()
                .reverse()
                .map((seg) => (
                  <div
                    key={seg.id}
                    className={`p-3 rounded-lg text-xs border-l-4 ${
                      seg.classification === 'fraud'
                        ? 'bg-destructive/10 border-destructive'
                        : seg.classification === 'spam'
                        ? 'bg-[hsl(38_92%_50%/0.1)] border-[hsl(38_92%_50%)]'
                        : 'bg-muted/30 border-primary/40'
                    }`}
                  >
                    <div className="flex justify-between mb-1">
                      <span className="font-medium">
                        Chunk #{seg.id} ({seg.timestamp})
                      </span>
                      <span className="font-semibold uppercase">
                        {seg.isSilence ? 'Silence' : seg.classification}
                      </span>
                    </div>
                    <p className="text-muted-foreground">
                      {seg.isSilence ? 'No speech detected' : seg.translation}
                    </p>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default LiveMonitor;
