export interface SpeechSettings {
  enabled: boolean;
  cleanup: boolean;
  terms: string;
}

export interface SpeechState {
  supported: boolean;
  installed: boolean;
  cached: boolean;
  installing: boolean;
  receivedBytes: number;
  downloadBytes: number;
  error?: string;
  model: string;
  settings: SpeechSettings;
}

export interface DictationRequest {
  id: string;
  topicId: string;
  sessionId: string;
  pcm: Float32Array;
}
export type DictationResult = { text: string; original?: string; warning?: string };

export interface SpeechBridge {
  state(): Promise<SpeechState>;
  configure(value: SpeechSettings): Promise<SpeechState>;
  install(): Promise<SpeechState>;
  importFiles(): Promise<SpeechState>;
  cancelInstall(): Promise<void>;
  uninstall(): Promise<SpeechState>;
  subscribe(listener: (state: SpeechState) => void): () => void;
  onSuspend(listener: () => void): () => void;
  arm(): Promise<void>;
  disarm(): Promise<void>;
  transcribe(input: DictationRequest): Promise<DictationResult>;
  cancel(id: string): Promise<void>;
}
