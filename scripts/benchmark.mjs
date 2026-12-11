// 产线性能基准：用真实 worker 扫描算法跑大日志，测耗时/内存/命中定位。
// 用法: node scripts/benchmark.mjs [日志文件路径] [关键词]
// 需要 esbuild 先把 worker 编译为可在 Node 运行的模块（脚本内自动完成）。
import { build } from 'esbuild';
import { writeFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const LOG = process.argv[2] || 'C:/Users/sft_0/Downloads/scm-mall-api-0.log';
const KEYWORD = process.argv[3] || '2130956409950498818';
const CHUNK = 4 * 1024 * 1024;

if (!statSync(LOG)) throw new Error(`文件不存在: ${LOG}`);

// 把 worker 源码里的 self.onmessage 改造成导出函数，便于 Node 直接调用
const tmp = mkdtempSync(join(tmpdir(), 'logbench-'));
const entry = join(tmp, 'worker-entry.ts');
let src = (await import('node:fs')).readFileSync(resolve('src/scanner.worker.ts'), 'utf8');
src = src.replace(
  /ctx\.onmessage = async \(event: MessageEvent<ScanRequest>\) => \{/,
  'export async function scan(event: { data: ScanRequest }) {'
);
src = src.replace(/ctx\.postMessage/g, 'emit');
src =
  'let emit: (m: unknown) => void = () => {};\n' +
  'export function setEmitter(fn: (m: unknown) => void) { emit = fn; }\n' +
  src;
writeFileSync(entry, src);
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: join(tmp, 'worker.mjs'), target: 'node22' });
const { scan, setEmitter } = await import(pathToFileURL(join(tmp, 'worker.mjs')).href);

const fileSize = statSync(LOG).size;
const buf = (await import('node:fs')).readFileSync(LOG);
const file = new File([buf], 'benchmark.log');

const messages = [];
setEmitter((m) => messages.push(m));
const req = {
  type: 'scan', file, encoding: 'utf-8', pattern: KEYWORD,
  caseSensitive: false, multiline: false, dotAll: false, literal: true,
  startByte: 0, endByte: fileSize, lineNoBase: 1,
};

if (global.gc) global.gc();
const memBefore = process.memoryUsage();
const t0 = performance.now();
await scan({ data: req });
const elapsed = performance.now() - t0;
const memAfter = process.memoryUsage();

const done = messages.find((m) => m.type === 'done');
const progress = messages.filter((m) => m.type === 'progress');

console.log(JSON.stringify({
  file: LOG,
  fileBytes: fileSize,
  fileMB: +(fileSize / 1024 / 1024).toFixed(1),
  keyword: KEYWORD,
  elapsedMs: Math.round(elapsed),
  elapsedSec: +(elapsed / 1000).toFixed(2),
  chunks: progress.length,
  matchCount: done.matches.length,
  firstLine: done.firstLine,
  lastLine: done.lastLine,
  totalLines: done.totalLines,
  truncated: done.truncated,
  heapUsedBeforeMB: +(memBefore.heapUsed / 1024 / 1024).toFixed(1),
  heapUsedAfterMB: +(memAfter.heapUsed / 1024 / 1024).toFixed(1),
  heapDeltaMB: +((memAfter.heapUsed - memBefore.heapUsed) / 1024 / 1024).toFixed(1),
  rssMB: +(memAfter.rss / 1024 / 1024).toFixed(1),
}, null, 2));

rmSync(tmp, { recursive: true, force: true });
