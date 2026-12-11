/// <reference lib="webworker" />
import type { ScanRequest, ScanDone, Match, Encoding } from './types';

const CHUNK_SIZE = 4 * 1024 * 1024;
const LF = 0x0a;
const LINE_BUDGET_MS = 400;

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRegex(req: ScanRequest): RegExp {
  const source = req.literal ? escapeRegExp(req.pattern) : req.pattern;
  let flags = 'g';
  if (!req.caseSensitive) flags += 'i';
  if (req.multiline) flags += 'm';
  if (req.dotAll) flags += 's';
  return new RegExp(source, flags);
}

function detectEncoding(bytes: Uint8Array): Encoding {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'utf-8';
  } catch {
    return 'gb18030';
  }
}

ctx.onmessage = async (event: MessageEvent<ScanRequest>) => {
  const req = event.data;
  if (req.type !== 'scan') return;

  try {
    const { file, startByte, endByte } = req;
    const totalBytes = endByte - startByte;

    const head = new Uint8Array(await file.slice(startByte, Math.min(startByte + 65536, endByte)).arrayBuffer());
    const encoding = detectEncoding(head);
    const decoder = new TextDecoder(encoding);
    const regex = buildRegex(req);

    const lineStarts: number[] = [];
    const lineEnds: number[] = [];
    const matches: Match[] = [];
    let firstLine = -1;
    let lastLine = -1;
    let lineNo = req.lineNoBase;
    let carry = new Uint8Array(0);
    let pos = startByte;
    let truncated = false;

    const processLine = (bytes: Uint8Array, lineNum: number, lineStartAbs: number) => {
      const text = decoder.decode(bytes);
      lineStarts.push(lineStartAbs - startByte);
      lineEnds.push(lineStartAbs - startByte + bytes.length);

      const t0 = performance.now();
      regex.lastIndex = 0;
      const countBefore = matches.length;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        matches.push({ line: lineNum, start: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) regex.lastIndex += 1;
        if (matches.length > 200000) {
          truncated = true;
          break;
        }
      }
      if (performance.now() - t0 > LINE_BUDGET_MS) {
        truncated = true;
      }
      if (matches.length > countBefore) {
        if (firstLine === -1) firstLine = lineNum;
        lastLine = lineNum;
      }
    };

    const appendCarry = (chunk: Uint8Array, chunkStartAbs: number) => {
      let data = chunk;
      let dataStart = chunkStartAbs;
      if (carry.length > 0) {
        const merged = new Uint8Array(carry.length + chunk.length);
        merged.set(carry, 0);
        merged.set(chunk, carry.length);
        data = merged;
        dataStart = chunkStartAbs - carry.length;
        carry = new Uint8Array(0);
      }

      let segStart = 0;
      for (let i = 0; i < data.length; i++) {
        if (data[i] === LF) {
          processLine(data.subarray(segStart, i), lineNo, dataStart + segStart);
          lineNo++;
          segStart = i + 1;
        }
      }
      if (segStart < data.length) {
        carry = data.slice(segStart);
      }
    };

    while (pos < endByte) {
      const size = Math.min(CHUNK_SIZE, endByte - pos);
      const buf = new Uint8Array(await file.slice(pos, pos + size).arrayBuffer());
      appendCarry(buf, pos);
      pos += size;
      ctx.postMessage({ type: 'progress', scannedBytes: pos - startByte, totalBytes });

      if (truncated) break;
    }
    if (!truncated && carry.length > 0) {
      processLine(carry, lineNo, pos - carry.length);
    }

    const done: ScanDone = {
      type: 'done',
      lineStarts,
      lineEnds,
      totalLines: lineStarts.length,
      matches,
      firstLine,
      lastLine,
      truncated,
    };
    ctx.postMessage(done);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.postMessage({ type: 'error', message });
  }
};
