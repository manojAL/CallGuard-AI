import React, { createContext, useContext, useState, ReactNode } from 'react';

interface Segment {
  id: number;
  transcription: string;
  translation: string;
  classification: 'fraud' | 'spam' | 'normal';
  probability: number;
}

interface CallData {
  audioFile: File | null;
  segments: Segment[];
  language: string;
  isAnalyzing: boolean;
  currentSegment: number;
}

interface CallContextType {
  callData: CallData;
  setAudioFile: (file: File) => void;
  addSegment: (segment: Segment) => void;
  setLanguage: (lang: string) => void;
  setIsAnalyzing: (val: boolean) => void;
  setCurrentSegment: (num: number) => void;
  resetCall: () => void;
}

const defaultCallData: CallData = {
  audioFile: null,
  segments: [],
  language: 'Tamil',
  isAnalyzing: false,
  currentSegment: 0,
};

const CallContext = createContext<CallContextType | undefined>(undefined);

export const CallProvider = ({ children }: { children: ReactNode }) => {
  const [callData, setCallData] = useState<CallData>(defaultCallData);

  const setAudioFile = (file: File) => setCallData(prev => ({ ...prev, audioFile: file }));
  const addSegment = (segment: Segment) => setCallData(prev => ({ ...prev, segments: [...prev.segments, segment] }));
  const setLanguage = (lang: string) => setCallData(prev => ({ ...prev, language: lang }));
  const setIsAnalyzing = (val: boolean) => setCallData(prev => ({ ...prev, isAnalyzing: val }));
  const setCurrentSegment = (num: number) => setCallData(prev => ({ ...prev, currentSegment: num }));
  const resetCall = () => setCallData(defaultCallData);

  return (
    <CallContext.Provider value={{ callData, setAudioFile, addSegment, setLanguage, setIsAnalyzing, setCurrentSegment, resetCall }}>
      {children}
    </CallContext.Provider>
  );
};

export const useCall = () => {
  const context = useContext(CallContext);
  if (!context) throw new Error('useCall must be used within CallProvider');
  return context;
};
