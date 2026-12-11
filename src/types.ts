export type Encoding = 'utf-8' | 'gb18030';

export interface ScanSettings {
  thresholdMB: number;
  tailLines: number;
  encoding: Encoding;
  caseSensitive: boolean;
  multiline: boolean;
  dotAll: boolean;
  literal: boolean;
}

export const DEFAULT_SETTINGS: ScanSettings = {
  thresholdMB: 50,
  tailLines: 10,
  encoding: 'utf-8',
  caseSensitive: false,
  multiline: false,
  dotAll: false,
  literal: false,
};

export interface Match {
  line: number;
  start: number;
  end: number;
}

export interface ScanRequest {
  type: 'scan';
  file: File;
  encoding: Encoding;
  pattern: string;
  caseSensitive: boolean;
  multiline: boolean;
  dotAll: boolean;
  literal: boolean;
  startByte: number;
  endByte: number;
  lineNoBase: number;
}

export interface ScanProgress {
  type: 'progress';
  scannedBytes: number;
  totalBytes: number;
}

export interface ScanDone {
  type: 'done';
  lineStarts: number[];
  lineEnds: number[];
  totalLines: number;
  matches: Match[];
  firstLine: number;
  lastLine: number;
  truncated: boolean;
}

export interface ScanError {
  type: 'error';
  message: string;
}

export type WorkerOut = ScanProgress | ScanDone | ScanError;
