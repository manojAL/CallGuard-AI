import React, { createContext, useContext, useState, ReactNode, useCallback } from 'react';
import { CallAnalysisData, AudioSegment, CallReport, RiskIndicator } from '@/types/callAnalysis';

const SESSION_STORAGE_KEY = 'callguard_session_id';

interface CallAnalysisContextType {
  callData: CallAnalysisData;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  setAudioFile: (file: File | null) => void;
  setAudioDuration: (duration: number) => void;
  setSegmentDuration: (duration: number) => void;
  addSegment: (segment: AudioSegment) => void;
  setSegmentsBulk: (segments: AudioSegment[]) => void;
  updateSegment: (id: number, updates: Partial<AudioSegment>) => void;
  setCurrentSegmentIndex: (index: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsCompleted: (completed: boolean) => void;
  setDetectedLanguage: (language: string) => void;
  generateReport: () => CallReport;
  resetAnalysis: () => void;
  clearSegments: () => void;
}

const initialCallData: CallAnalysisData = {
  audioFile: null,
  audioDuration: 0,
  segmentDuration: 5,
  segments: [],
  currentSegmentIndex: 0,
  isPlaying: false,
  isCompleted: false,
  detectedLanguage: 'Detecting...',
};

const CallAnalysisContext = createContext<CallAnalysisContextType | undefined>(undefined);

function readStoredSessionId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function CallAnalysisProvider({ children }: { children: ReactNode }) {
  const [callData, setCallData] = useState<CallAnalysisData>(initialCallData);
  const [sessionId, setSessionIdState] = useState<string | null>(readStoredSessionId);

  const setSessionId = useCallback((id: string | null) => {
    setSessionIdState(id);
    try {
      if (id) {
        sessionStorage.setItem(SESSION_STORAGE_KEY, id);
      } else {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const setAudioFile = useCallback((file: File | null) => {
    setCallData((prev) => ({ ...prev, audioFile: file }));
  }, []);

  const setAudioDuration = useCallback((duration: number) => {
    setCallData((prev) => ({
      ...prev,
      audioDuration: Number.isFinite(duration) ? duration : 0,
    }));
  }, []);

  const setSegmentDuration = useCallback((duration: number) => {
    setCallData((prev) => ({
      ...prev,
      segmentDuration: duration > 0 ? duration : 5,
    }));
  }, []);

  const addSegment = useCallback((segment: AudioSegment) => {
    setCallData((prev) => {
      const idx = prev.segments.findIndex((s) => s.id === segment.id);
      if (idx !== -1) {
        const next = [...prev.segments];
        next[idx] = { ...next[idx], ...segment };
        return { ...prev, segments: next };
      }
      const next = [...prev.segments, segment].sort((a, b) => a.id - b.id);
      return { ...prev, segments: next };
    });
  }, []);

  const setSegmentsBulk = useCallback((segments: AudioSegment[]) => {
    const deduped = Array.from(new Map(segments.map((s) => [s.id, s])).values()).sort(
      (a, b) => a.id - b.id
    );
    setCallData((prev) => ({ ...prev, segments: deduped }));
  }, []);

  const updateSegment = useCallback((id: number, updates: Partial<AudioSegment>) => {
    setCallData((prev) => ({
      ...prev,
      segments: prev.segments.map((seg) => (seg.id === id ? { ...seg, ...updates } : seg)),
    }));
  }, []);

  const setCurrentSegmentIndex = useCallback((index: number) => {
    setCallData((prev) => ({ ...prev, currentSegmentIndex: index }));
  }, []);

  const setIsPlaying = useCallback((playing: boolean) => {
    setCallData((prev) => ({ ...prev, isPlaying: playing }));
  }, []);

  const setIsCompleted = useCallback((completed: boolean) => {
    setCallData((prev) => ({ ...prev, isCompleted: completed }));
  }, []);

  const setDetectedLanguage = useCallback((language: string) => {
    if (!language || language === 'Silence' || language === 'Unknown') return;
    setCallData((prev) => ({ ...prev, detectedLanguage: language }));
  }, []);

  const clearSegments = useCallback(() => {
    setCallData((prev) => ({ ...prev, segments: [] }));
  }, []);

  const generateReport = useCallback((): CallReport => {
    const uniqueSegments = Array.from(
      new Map(callData.segments.map((s) => [s.id, s])).values()
    ).sort((a, b) => a.id - b.id);

    const speechList = uniqueSegments.filter((s) => !s.isSilence && (s.transcription || s.translation));
    const scoredSegments = speechList.length > 0 ? speechList : uniqueSegments;

    const totalSegments = uniqueSegments.length;
    const speechSegments = speechList.length;
    const denom = scoredSegments.length;

    const fraudulentSegments = scoredSegments.filter((s) => s.classification === 'fraud').length;
    const spamSegments = scoredSegments.filter((s) => s.classification === 'spam').length;
    const normalSegments = scoredSegments.filter((s) => s.classification === 'normal').length;

    const fraudContentPercent = denom > 0 ? (fraudulentSegments / denom) * 100 : 0;
    const spamContentPercent = denom > 0 ? (spamSegments / denom) * 100 : 0;
    const normalContentPercent = denom > 0 ? (normalSegments / denom) * 100 : 0;
    const totalSuspiciousPercent = fraudContentPercent + spamContentPercent;

    const riskScores = scoredSegments.map((s) => s.riskScore ?? Math.round((s.fraudProbability || 0) * 100));
    const averageRiskScore =
      riskScores.length > 0
        ? Math.round((riskScores.reduce((acc, v) => acc + v, 0) / riskScores.length) * 10) / 10
        : 0;
    const maxRiskScore = riskScores.length > 0 ? Math.max(...riskScores) : 0;

    let overallClassification: 'fraud' | 'spam' | 'normal' | 'suspicious' = 'normal';
    if (fraudContentPercent >= 25 || (fraudulentSegments >= 1 && maxRiskScore >= 80)) {
      overallClassification = 'fraud';
    } else if (spamContentPercent >= 25 || (spamSegments >= 2 && fraudulentSegments === 0)) {
      overallClassification = 'spam';
    } else if (totalSuspiciousPercent >= 15 || maxRiskScore >= 55) {
      overallClassification = 'suspicious';
    }

    const indicatorMap = new Map<string, RiskIndicator>();
    scoredSegments.forEach((seg) => {
      (seg.indicators || []).forEach((ind) => {
        if (!indicatorMap.has(ind.label)) {
          indicatorMap.set(ind.label, ind);
        }
      });
    });

    const transcriptions = scoredSegments.map((s) => ({
      segmentId: s.id,
      timestamp: s.timestamp || `${s.startTime.toFixed(1)}-${s.endTime.toFixed(1)}s`,
      original: s.transcription || '(No speech)',
      translated: s.translation || '(No speech)',
      classification: s.classification,
      fraudProbability: s.fraudProbability ?? 0,
      spamProbability: s.spamProbability ?? 0,
      riskScore: s.riskScore ?? 0,
      indicators: s.indicators || [],
    }));

    return {
      totalSegments,
      speechSegments,
      fraudulentSegments,
      spamSegments,
      normalSegments,
      fraudContentPercent,
      spamContentPercent,
      normalContentPercent,
      totalSuspiciousPercent,
      averageRiskScore,
      maxRiskScore,
      overallClassification,
      detectedIndicators: Array.from(indicatorMap.values()),
      transcriptions,
    };
  }, [callData.segments]);

  const resetAnalysis = useCallback(() => {
    setCallData(initialCallData);
    setSessionId(null);
  }, [setSessionId]);

  return (
    <CallAnalysisContext.Provider
      value={{
        callData,
        sessionId,
        setSessionId,
        setAudioFile,
        setAudioDuration,
        setSegmentDuration,
        addSegment,
        setSegmentsBulk,
        updateSegment,
        setCurrentSegmentIndex,
        setIsPlaying,
        setIsCompleted,
        setDetectedLanguage,
        generateReport,
        resetAnalysis,
        clearSegments,
      }}
    >
      {children}
    </CallAnalysisContext.Provider>
  );
}

export function useCallAnalysis() {
  const context = useContext(CallAnalysisContext);
  if (!context) {
    throw new Error('useCallAnalysis must be used within a CallAnalysisProvider');
  }
  return context;
}
