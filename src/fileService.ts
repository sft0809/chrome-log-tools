import type { Encoding } from './types';

export interface OpenedFile {
  handle: FileSystemFileHandle;
  file: File;
  name: string;
  size: number;
  encoding: Encoding;
}

export async function openFile(): Promise<OpenedFile | null> {
  if (typeof window.showOpenFilePicker !== 'function') {
    throw new Error('当前浏览器不支持文件选择器，请使用 Chrome/Edge 86+');
  }
  let handles: FileSystemFileHandle[];
  try {
    handles = await window.showOpenFilePicker({
      multiple: false,
      types: [{ description: '日志文件', accept: { 'text/plain': ['.log', '.txt', '.out'] } }],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
  const handle = handles[0];
  const file = await handle.getFile();
  return {
    handle,
    file,
    name: file.name,
    size: file.size,
    encoding: detectEncodingSync(file),
  };
}

function detectEncodingSync(file: File): Encoding {
  // 同步探测放在异步读取处完成，这里返回默认值，由主流程探测后覆盖
  void file;
  return 'utf-8';
}

export async function detectEncoding(file: File): Promise<Encoding> {
  const head = new Uint8Array(await file.slice(0, Math.min(65536, file.size)).arrayBuffer());
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return 'utf-8';
  } catch {
    return 'gb18030';
  }
}

export async function readRange(file: File, startByte: number, endByte: number, encoding: Encoding): Promise<string> {
  const bytes = new Uint8Array(await file.slice(startByte, endByte).arrayBuffer());
  return new TextDecoder(encoding).decode(bytes);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

export async function saveRegionBlob(
  sourceHandle: FileSystemFileHandle,
  blob: Blob,
  suggestedName: string,
  onProgress?: (written: number, total: number) => void
): Promise<boolean> {
  if (typeof window.showSaveFilePicker !== 'function') {
    throw new Error('当前浏览器不支持保存文件选择器');
  }
  let saveHandle: FileSystemFileHandle;
  try {
    saveHandle = await window.showSaveFilePicker({
      suggestedName,
      startIn: sourceHandle,
      types: [{ description: '日志文件', accept: { 'text/plain': ['.log', '.txt'] } }],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return false;
    throw err;
  }
  const writable = await saveHandle.createWritable();
  const total = blob.size;
  const reader = blob.stream().getReader();
  let written = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    await writable.write(value);
    written += value.byteLength;
    onProgress?.(written, total);
  }
  await writable.close();
  return true;
}
