import { AudioSegment } from '@/types/callAnalysis';

export const BACKEND_URL =
  import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000';

export interface BackendHealth {
  status: 'healthy' | 'degraded';
  sessions_active: number;
  model_loaded: boolean;
  transcription_loaded: boolean;
  whisper_model: string | null;
  ffmpeg_available: boolean;
  default_segment_duration: number;
  startup_errors?: string[];
}

export interface BackendSessionSummary {
  session_id: string;
  filename: string;
  mode: 'upload' | 'live';
  status: string;
  detected_language: string | null;
  created_at: string;
  total_segments: number;
  speech_segments: number;
  fraud_segments: number;
  spam_segments: number;
  normal_segments: number;
  average_risk_score: number;
  max_risk_score: number;
}

export function mapBackendSegment(
  raw: Record<string, any>,
  defaultSegmentDuration = 5
): AudioSegment {
  const segId = Number(raw.segment_id ?? raw.id ?? 1);
  const startTime =
    typeof raw.start_time === 'number'
      ? raw.start_time
      : (segId - 1) * defaultSegmentDuration;
  const endTime =
    typeof raw.end_time === 'number'
      ? raw.end_time
      : segId * defaultSegmentDuration;

  const classification =
    raw.classification === 'fraud' ||
    raw.classification === 'spam' ||
    raw.classification === 'normal'
      ? raw.classification
      : 'normal';

  return {
    id: segId,
    startTime,
    endTime,
    timestamp:
      raw.timestamp || `${startTime.toFixed(1)}-${endTime.toFixed(1)}s`,
    transcription: raw.original_text ?? raw.transcription ?? '',
    translation: raw.english_text ?? raw.translation ?? '',
    language: raw.language || 'Unknown',
    languageCode: raw.language_code || 'en',
    fraudProbability: Number(raw.fraud_probability ?? 0),
    spamProbability: Number(raw.spam_probability ?? 0),
    normalProbability: Number(raw.normal_probability ?? 1),
    riskScore: Number(raw.risk_score ?? 0),
    indicators: Array.isArray(raw.indicators) ? raw.indicators : [],
    reason: raw.reason || '',
    isSilence: Boolean(raw.is_silence),
    status: 'completed',
    classification,
  };
}

export async function fetchBackendHealth(): Promise<BackendHealth> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${BACKEND_URL}/api/health`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Health check failed (${res.status})`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}
