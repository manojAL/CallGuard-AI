export interface RiskIndicator {
  label: string;
  matched: string;
  category: 'fraud' | 'spam';
}

export interface AudioSegment {
  id: number;
  startTime: number;
  endTime: number;
  timestamp?: string;
  transcription: string;
  translation: string;
  language: string;
  languageCode?: string;
  fraudProbability: number;
  spamProbability: number;
  normalProbability?: number;
  riskScore?: number;
  indicators?: RiskIndicator[];
  reason?: string;
  isSilence?: boolean;
  status: 'pending' | 'processing' | 'completed';
  classification: 'fraud' | 'spam' | 'normal';
}

export interface CallAnalysisData {
  audioFile: File | null;
  audioDuration: number;
  segmentDuration: number;
  segments: AudioSegment[];
  currentSegmentIndex: number;
  isPlaying: boolean;
  isCompleted: boolean;
  detectedLanguage: string;
}

export interface CallReport {
  totalSegments: number;
  speechSegments: number;
  fraudulentSegments: number;
  spamSegments: number;
  normalSegments: number;
  fraudContentPercent: number;
  spamContentPercent: number;
  normalContentPercent: number;
  totalSuspiciousPercent: number;
  averageRiskScore: number;
  maxRiskScore: number;
  overallClassification: 'fraud' | 'spam' | 'normal' | 'suspicious';
  detectedIndicators: RiskIndicator[];
  transcriptions: {
    segmentId: number;
    timestamp: string;
    original: string;
    translated: string;
    classification: 'fraud' | 'spam' | 'normal';
    fraudProbability: number;
    spamProbability: number;
    riskScore: number;
    indicators: RiskIndicator[];
  }[];
}
