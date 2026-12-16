import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Upload,
  FileAudio,
  Shield,
  AlertTriangle,
  CheckCircle,
  Play,
  Mic,
  RefreshCw,
  Activity,
  Clock,
  History,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useCallAnalysis } from '../context/CallAnalysisContext';
import {
  BACKEND_URL,
  BackendHealth,
  BackendSessionSummary,
  fetchBackendHealth,
} from '@/lib/api';

const AUDIO_EXTENSIONS = [
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.opus',
  '.aac',
  '.flac',
  '.webm',
  '.amr',
  '.wma',
];

const CHUNK_OPTIONS = [
  { value: 5, label: '5s (Real-Time)' },
  { value: 10, label: '10s (Balanced)' },
  { value: 15, label: '15s (Detailed)' },
];

const Index = () => {
  const navigate = useNavigate();
  const {
    setAudioFile,
    setAudioDuration,
    setSegmentDuration,
    resetAnalysis,
    setSessionId,
  } = useCallAnalysis();
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [chunkSeconds, setChunkSeconds] = useState<number>(5);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(true);
  const [recentSessions, setRecentSessions] = useState<BackendSessionSummary[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const checkBackend = useCallback(async () => {
    setCheckingHealth(true);
    setHealthError(null);
    try {
      const data = await fetchBackendHealth();
      setHealth(data);
      try {
        const res = await fetch(`${BACKEND_URL}/api/sessions`);
        if (res.ok) {
          const json = await res.json();
          setRecentSessions(json.sessions || []);
        }
      } catch {
        // non-critical
      }
    } catch {
      setHealth(null);
      setHealthError('Backend server offline (start app.py on port 5000)');
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    checkBackend();
  }, [checkBackend]);

  const handleDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  }, []);

  const isSupportedAudio = (file: File) => {
    if (file.type && file.type.startsWith('audio/')) return true;
    const lower = file.name.toLowerCase();
    return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
  };

  const handleFile = (file: File) => {
    setErrorMessage(null);
    if (isSupportedAudio(file)) {
      setSelectedFile(file);
    } else {
      setErrorMessage(
        `Unsupported file type (${file.name}). Please choose MP3, WAV, M4A, OGG, FLAC, or WEBM.`
      );
    }
  };

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
    }
  };

  const readAudioDurationSafe = (file: File): Promise<number> => {
    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(file);
      const audio = new Audio();
      const timeout = setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
        resolve(0);
      }, 4000);

      audio.onloadedmetadata = () => {
        clearTimeout(timeout);
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        URL.revokeObjectURL(objectUrl);
        resolve(dur);
      };

      audio.onerror = () => {
        clearTimeout(timeout);
        URL.revokeObjectURL(objectUrl);
        resolve(0);
      };

      audio.src = objectUrl;
    });
  };

  const handleAnalyze = async () => {
    if (!selectedFile) return;

    setErrorMessage(null);
    setIsLoading(true);
    resetAnalysis();

    try {
      const formData = new FormData();
      formData.append('audio', selectedFile);

      const uploadResponse = await fetch(`${BACKEND_URL}/api/upload`, {
        method: 'POST',
        body: formData,
      });

      const uploadData = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok || !uploadData.session_id) {
        throw new Error(uploadData.error || 'Failed to upload audio to backend');
      }

      const newSessionId = uploadData.session_id as string;
      const duration = await readAudioDurationSafe(selectedFile);

      setSessionId(newSessionId);
      setAudioFile(selectedFile);
      setAudioDuration(duration);
      setSegmentDuration(chunkSeconds);
      setIsLoading(false);

      navigate(`/analysis?session=${encodeURIComponent(newSessionId)}`, {
        state: {
          sessionId: newSessionId,
          audioDuration: duration,
          segmentDuration: chunkSeconds,
        },
      });
    } catch (error: any) {
      setIsLoading(false);
      setErrorMessage(
        error?.message || 'Failed to upload audio. Ensure the backend server is running.'
      );
    }
  };

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,hsl(142_76%_45%/0.1),transparent_50%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_right,hsl(0_84%_60%/0.05),transparent_50%)]" />
      <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />

      <div className="relative z-10 container mx-auto px-4 py-10 min-h-screen flex flex-col">
        {/* Header */}
        <header className="text-center mb-8">
          <div className="inline-flex items-center gap-3 mb-4">
            <div className="p-3 rounded-2xl bg-primary/10 border border-primary/20 glow-primary">
              <Shield className="w-8 h-8 text-primary" />
            </div>
          </div>
          <h1 className="text-4xl md:text-5xl font-bold mb-3 bg-gradient-to-r from-foreground via-foreground to-muted-foreground bg-clip-text">
            CallGuard AI — Fraud &amp; Spam Detection
          </h1>
          <p className="text-muted-foreground text-lg max-w-2xl mx-auto mb-5">
            Real-time multilingual transcription, English translation, and live AI fraud &amp; spam classification.
          </p>

          {/* Backend Health Status Pill */}
          <div className="inline-flex flex-wrap items-center justify-center gap-3 px-4 py-2 rounded-full bg-card/80 border border-border/60 text-xs">
            <span className="inline-flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  checkingHealth
                    ? 'bg-muted-foreground animate-pulse'
                    : health?.status === 'healthy'
                    ? 'bg-primary animate-pulse'
                    : health
                    ? 'bg-[hsl(38_92%_50%)]'
                    : 'bg-destructive'
                }`}
              />
              {checkingHealth
                ? 'Checking backend...'
                : health
                ? `Backend Online (${health.whisper_model ? `Whisper: ${health.whisper_model}` : 'Whisper unavailable'} • ${health.model_loaded ? 'ML Model Ready' : 'Rule Fallback'})`
                : healthError}
            </span>
            <button
              type="button"
              onClick={checkBackend}
              className="inline-flex items-center gap-1 text-primary hover:underline"
              title="Refresh backend status"
            >
              <RefreshCw className={`w-3 h-3 ${checkingHealth ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </header>

        {/* Features */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8 max-w-4xl mx-auto w-full">
          <Card className="glass-card border-primary/20">
            <CardContent className="p-5 text-center">
              <div className="w-11 h-11 rounded-xl bg-primary/10 flex items-center justify-center mx-auto mb-3">
                <CheckCircle className="w-5 h-5 text-primary" />
              </div>
              <h3 className="font-semibold mb-1">Live Transcription &amp; Translation</h3>
              <p className="text-sm text-muted-foreground">
                Instant speech-to-text &amp; English translation across languages
              </p>
            </CardContent>
          </Card>
          <Card className="glass-card border-destructive/20">
            <CardContent className="p-5 text-center">
              <div className="w-11 h-11 rounded-xl bg-destructive/10 flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="w-5 h-5 text-destructive" />
              </div>
              <h3 className="font-semibold mb-1">Real-Time Risk Scoring</h3>
              <p className="text-sm text-muted-foreground">
                Detects OTP scams, impersonation, and promotional spam live
              </p>
            </CardContent>
          </Card>
          <Card className="glass-card border-[hsl(38_92%_50%/0.2)]">
            <CardContent className="p-5 text-center">
              <div className="w-11 h-11 rounded-xl bg-[hsl(38_92%_50%/0.1)] flex items-center justify-center mx-auto mb-3">
                <Activity className="w-5 h-5 text-[hsl(38_92%_50%)]" />
              </div>
              <h3 className="font-semibold mb-1">Live Mic &amp; Call Reports</h3>
              <p className="text-sm text-muted-foreground">
                Monitor live microphone audio or analyze recorded calls
              </p>
            </CardContent>
          </Card>
        </div>

        {/* Upload + Live Mic Options */}
        <div className="flex-1 flex flex-col items-center justify-center gap-6">
          <div className="w-full max-w-2xl space-y-4">
            {errorMessage && (
              <div className="p-4 rounded-xl bg-destructive/15 border border-destructive/40 text-sm text-destructive flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <Card className="glass-card overflow-hidden">
              <CardContent className="p-8">
                <div
                  className={`relative border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all duration-300 ${
                    dragActive
                      ? 'border-primary bg-primary/5 scale-[1.01]'
                      : selectedFile
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border hover:border-muted-foreground/50'
                  }`}
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDragOver={handleDrag}
                  onDrop={handleDrop}
                  onClick={() => inputRef.current?.click()}
                >
                  <input
                    ref={inputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.ogg,.opus,.aac,.flac,.webm"
                    onChange={handleInputChange}
                    className="hidden"
                  />

                  {selectedFile ? (
                    <div className="space-y-3">
                      <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto">
                        <FileAudio className="w-7 h-7 text-primary" />
                      </div>
                      <div>
                        <p className="font-semibold text-lg break-all">{selectedFile.name}</p>
                        <p className="text-sm text-muted-foreground">
                          {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                        </p>
                      </div>
                      <p className="text-xs text-primary">Click to change audio file</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="w-14 h-14 rounded-2xl bg-muted flex items-center justify-center mx-auto">
                        <Upload className="w-7 h-7 text-muted-foreground" />
                      </div>
                      <div>
                        <p className="font-semibold text-lg">Drop your call recording here</p>
                        <p className="text-sm text-muted-foreground">or click to browse</p>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Supports MP3, WAV, M4A, OGG, FLAC, WEBM (up to 100 MB)
                      </p>
                    </div>
                  )}
                </div>

                {/* Chunk Interval Selector */}
                <div className="mt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-muted/40 border border-border/50">
                  <div className="flex items-center gap-2 text-sm">
                    <Zap className="w-4 h-4 text-primary" />
                    <span className="font-medium">Prediction Interval:</span>
                  </div>
                  <div className="flex gap-2">
                    {CHUNK_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setChunkSeconds(opt.value)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                          chunkSeconds === opt.value
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-background/60 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Button
                    className="h-12 text-base font-semibold glow-primary"
                    onClick={handleAnalyze}
                    disabled={!selectedFile || isLoading || !health}
                  >
                    {isLoading ? (
                      <div className="flex items-center gap-2">
                        <div className="w-4 h-4 border-2 border-primary-foreground/30 border-t-primary-foreground rounded-full animate-spin" />
                        Uploading...
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <Play className="w-4 h-4" />
                        Analyze Recording
                      </div>
                    )}
                  </Button>

                  <Button
                    variant="outline"
                    className="h-12 text-base font-semibold border-primary/40 hover:bg-primary/10"
                    onClick={() => navigate('/live')}
                    disabled={!health}
                  >
                    <Mic className="w-4 h-4 mr-2 text-primary" />
                    Live Mic Monitor
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Recent Sessions */}
            {recentSessions.length > 0 && (
              <Card className="glass-card">
                <CardContent className="p-5">
                  <div className="flex items-center gap-2 mb-3 text-sm font-semibold text-muted-foreground">
                    <History className="w-4 h-4" />
                    <span>Recent Analysis Sessions</span>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {recentSessions.slice(0, 5).map((s) => (
                      <div
                        key={s.session_id}
                        className="flex items-center justify-between gap-3 p-3 rounded-lg bg-muted/40 hover:bg-muted/70 transition-colors text-sm"
                      >
                        <div className="min-w-0">
                          <p className="font-medium truncate">
                            {s.filename || s.session_id}
                          </p>
                          <p className="text-xs text-muted-foreground flex items-center gap-2">
                            <Clock className="w-3 h-3" />
                            <span>{s.speech_segments} speech segments</span>
                            <span>•</span>
                            <span
                              className={
                                s.fraud_segments > 0
                                  ? 'text-destructive font-medium'
                                  : s.spam_segments > 0
                                  ? 'text-[hsl(38_92%_50%)] font-medium'
                                  : 'text-primary'
                              }
                            >
                              {s.fraud_segments > 0
                                ? `${s.fraud_segments} Fraud`
                                : s.spam_segments > 0
                                ? `${s.spam_segments} Spam`
                                : 'Normal'}
                            </span>
                          </p>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSessionId(s.session_id);
                              navigate(
                                `/analysis?session=${encodeURIComponent(s.session_id)}`,
                                { state: { sessionId: s.session_id } }
                              );
                            }}
                          >
                            Open
                          </Button>
                          {s.total_segments > 0 && (
                            <Button
                              size="sm"
                              onClick={() => {
                                setSessionId(s.session_id);
                                navigate(
                                  `/report?session=${encodeURIComponent(s.session_id)}`,
                                  { state: { sessionId: s.session_id } }
                                );
                              }}
                            >
                              Report
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>

        <footer className="text-center mt-8 text-xs text-muted-foreground">
          <p>CallGuard AI • Whisper Multilingual Transcription + ML Fraud &amp; Spam Classifier</p>
        </footer>
      </div>
    </div>
  );
};

export default Index;
