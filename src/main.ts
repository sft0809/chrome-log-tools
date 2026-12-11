import './style.css';
import type { Match, ScanDone, ScanRequest, ScanSettings, WorkerOut } from './types';
import { DEFAULT_SETTINGS } from './types';
import { detectEncoding, formatBytes, formatNumber, openFile, readRange, saveRegionBlob, type OpenedFile } from './fileService';
import { buildHighlightedLine, markCurrentHit, matchLine, setLineNumber } from './highlight';
import { VirtualList } from './virtualList';

type Mode = 'idle' | 'scanning' | 'region' | 'fulltext';

interface Dataset {
  source: File;
  startByte: number;
  endByte: number;
  lineNoBase: number;
  result: ScanDone;
  regionStartLine: number;
  regionEndLine: number;
  tailFromLine: number;
  saveFromByte?: number;
  saveToByte?: number;
}

const app = document.querySelector<HTMLDivElement>('#app')!;

// 日志区空态文案：初始引导与零命中提示分开，避免检索无结果时仍显示「选择日志文件…」
const EMPTY_INITIAL = { title: '选择日志文件,输入关键词,点击「检索」,开启便捷之旅', sub: '关键词只负责定位，上下文才是分析对象' };
const EMPTY_NO_MATCH = { title: '未匹配到关键词相关内容', sub: '请检查关键词或正则写法，调整后重新点击「检索」' };

let settings: ScanSettings = { ...DEFAULT_SETTINGS };
let opened: OpenedFile | null = null;
let dataset: Dataset | null = null;
let mode: Mode = 'idle';
let activeMatch = -1;
let debounceTimer = 0;
let watchdogTimer = 0;
let worker: Worker | null = null;
let scanToken = 0;
let list: VirtualList | null = null;
let flatMatches: Match[] = [];
let renderRegex: RegExp | null = null;
let activeLine = -1;      // 当前命中所在的全局行号
let activeOrdinal = -1;   // 当前命中在该行内的第几处（0 起）

app.innerHTML = `
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <svg width="17" height="17" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 6h8M4 9h8M4 12h5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>
      <span>日志检索器</span>
    </div>
    <span class="url">v1.0.0</span>
  </header>

  <section class="filebar">
    <div class="fileinfo">
      <div class="filename" id="filename">未选择文件</div>
      <div class="filemeta" id="filemeta">选择一个本地日志文件开始</div>
    </div>
    <button class="btn primary" id="btn-open">选择日志文件</button>
  </section>

  <section class="searchbar">
    <div class="search-row">
      <input id="keyword" type="text" placeholder="输入关键词，支持正则匹配" autocomplete="off" spellcheck="false" />
      <button class="btn accent" id="btn-scan">检索</button>
    </div>
    <div class="options-row">
      <div class="flags">
        <button class="flag active" data-flag="caseSensitive" title="区分大小写">Aa</button>
        <button class="flag" data-flag="multiline" title="多行模式">m</button>
        <button class="flag" data-flag="dotAll" title="点号匹配换行">s</button>
      </div>
      <label class="tail-input">末次命中后延伸 <input id="tail-lines" type="number" min="0" max="500" value="10" /> 行</label>
      <label class="tail-input">大文件阈值 <input id="threshold" type="number" min="1" max="2000" value="50" /> MB</label>
      <span class="hit-count" id="hit-count">—</span>
    </div>
  </section>

  <div class="rangebar" id="rangebar">
    <span class="pill pill-info" id="pill-first">首次 —</span>
    <span class="dash"></span>
    <span class="range-desc" id="range-desc">中间全部行（含未命中）</span>
    <span class="dash"></span>
    <span class="pill pill-warn" id="pill-last">末次 —</span>
    <span class="dash-dotted"></span>
    <span class="pill pill-muted">+<span id="tail-preview">10</span> 行</span>
  </div>

  <div class="toolbar">
    <div class="nav">
      <button class="btn" id="btn-prev">‹ 上一个</button>
      <span class="navpos" id="navpos">— / —</span>
      <button class="btn" id="btn-next">下一个 ›</button>
    </div>
    <div class="actions">
      <button class="btn" id="btn-fullscan">全文重扫</button>
      <button class="btn success" id="btn-save" disabled>保存到原目录</button>
    </div>
  </div>

  <div class="progress-wrap" id="progress-wrap" hidden>
    <div class="progress-bar"><div class="progress-fill" id="progress-fill"></div></div>
    <span class="progress-text" id="progress-text">扫描中…</span>
  </div>

  <div class="logview" id="logview">
    <div class="empty-state" id="empty-state">
      <div class="empty-title">选择日志文件,输入关键词,点击"检索",开启便捷之旅</div>
      <div class="empty-sub">关键词只负责定位，上下文才是分析对象</div>
    </div>
  </div>

  <footer class="statusbar">
    <span id="status-left">就绪</span>
    <span id="status-right">纯本地处理 · 日志不上传</span>
  </footer>
</div>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  filename: $('filename'), filemeta: $('filemeta'), btnOpen: $<HTMLButtonElement>('btn-open'),
  keyword: $<HTMLInputElement>('keyword'), btnScan: $<HTMLButtonElement>('btn-scan'),
  tailLines: $<HTMLInputElement>('tail-lines'), threshold: $<HTMLInputElement>('threshold'),
  hitCount: $('hit-count'), rangebar: $('rangebar'), pillFirst: $('pill-first'), pillLast: $('pill-last'),
  rangeDesc: $('range-desc'), tailPreview: $('tail-preview'),
  btnPrev: $<HTMLButtonElement>('btn-prev'), btnNext: $<HTMLButtonElement>('btn-next'), navpos: $('navpos'),
  btnFullscan: $<HTMLButtonElement>('btn-fullscan'), btnSave: $<HTMLButtonElement>('btn-save'),
  progressWrap: $('progress-wrap'), progressFill: $('progress-fill'), progressText: $('progress-text'),
  logview: $('logview'), emptyState: $('empty-state'),
  statusLeft: $('status-left'), statusRight: $('status-right'),
};

void (async () => {
  const saved = await chrome.storage.local.get('settings');
  if (saved.settings) settings = { ...settings, ...saved.settings };
  applySettingsToUI();
})();

// 日志区字号固定 12px：虚拟列表的行高与折行预估参数（与 CSS .log-line 保持一致）。
const LOG_METRICS = {
  rowHeight: 24,        // line-height 18px + 上下 padding 各 3px
  lineHeight: 18,
  charsPerLine: 140,    // 12px 等宽字体下每行约 140 字符
} as const;

function applySettingsToUI(): void {
  els.tailLines.value = String(settings.tailLines);
  els.threshold.value = String(settings.thresholdMB);
  els.tailPreview.textContent = String(settings.tailLines);
  document.querySelectorAll<HTMLButtonElement>('.flag').forEach((b) => {
    b.classList.toggle('active', Boolean(settings[b.dataset.flag as keyof ScanSettings]));
  });
}

function readSettingsFromUI(): void {
  settings.tailLines = Math.max(0, Math.min(500, Number(els.tailLines.value) || 0));
  settings.thresholdMB = Math.max(1, Math.min(2000, Number(els.threshold.value) || 50));
  settings.literal = false;
  document.querySelectorAll<HTMLButtonElement>('.flag').forEach((b) => {
    (settings as unknown as Record<string, boolean>)[b.dataset.flag!] = b.classList.contains('active');
  });
  void chrome.storage.local.set({ settings });
  els.tailPreview.textContent = String(settings.tailLines);
}

function setStatus(text: string): void {
  els.statusLeft.textContent = text;
}

function showProgress(text: string, ratio: number): void {
  els.progressWrap.hidden = false;
  els.progressText.textContent = text;
  els.progressFill.style.width = `${Math.round(ratio * 100)}%`;
}

function hideProgress(): void {
  els.progressWrap.hidden = true;
}

function clearResults(emptyText: { title: string; sub: string } = EMPTY_INITIAL): void {
  killWorker();
  window.clearTimeout(debounceTimer);
  list?.destroy();
  list = null;
  dataset = null;
  mode = 'idle';
  activeMatch = -1;
  activeLine = -1;
  activeOrdinal = -1;
  flatMatches = [];
  renderRegex = null;
  els.hitCount.textContent = '—';
  els.pillFirst.textContent = '首次 —';
  els.pillLast.textContent = '末次 —';
  els.rangeDesc.textContent = '中间全部行（含未命中）';
  els.navpos.textContent = '— / —';
  els.btnPrev.disabled = true;
  els.btnNext.disabled = true;
  els.btnSave.disabled = true;
  let empty = els.logview.querySelector<HTMLElement>('#empty-state');
  if (!empty) {
    empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.id = 'empty-state';
    const title = document.createElement('div');
    title.className = 'empty-title';
    const sub = document.createElement('div');
    sub.className = 'empty-sub';
    empty.append(title, sub);
    els.logview.appendChild(empty);
  }
  empty.querySelector<HTMLElement>('.empty-title')!.textContent = emptyText.title;
  empty.querySelector<HTMLElement>('.empty-sub')!.textContent = emptyText.sub;
  els.emptyState = empty;
}

async function handleOpen(): Promise<void> {
  try {
    const result = await openFile();
    if (!result) return;
    const enc = await detectEncoding(result.file);
    clearResults();
    opened = { ...result, encoding: enc };
    els.filename.textContent = result.name;
    els.filemeta.textContent = `${formatBytes(result.size)} · ${formatNumber(await countLinesApprox(result.file))} 行 · ${enc === 'utf-8' ? 'UTF-8' : 'GB18030'}`;
    const bigHint = result.size > 100 * 1024 * 1024 ? ' · 文件较大，建议先切割再检索' : '';
    setStatus(`文件已就绪 · 输入关键词后点击「检索」开始${bigHint}`);
  } catch (err) {
    setStatus(`打开失败：${msg(err)}`);
  }
}

async function countLinesApprox(file: File): Promise<number> {
  if (file.size > 50 * 1024 * 1024) return Math.round(file.size / 450);
  const bytes = new Uint8Array(await file.slice(0, file.size).arrayBuffer());
  let count = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a) count++;
  return count;
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function buildRequest(source: File, startByte: number, endByte: number, lineNoBase: number): ScanRequest {
  const pattern = els.keyword.value;
  return {
    type: 'scan', file: source, encoding: opened?.encoding ?? 'utf-8',
    pattern, caseSensitive: settings.caseSensitive, multiline: settings.multiline,
    dotAll: settings.dotAll, literal: settings.literal, startByte, endByte, lineNoBase,
  };
}

type ScanKind = 'full' | 'rescan' | 'region-init';

function startScan(source: File, startByte: number, endByte: number, lineNoBase: number, kind: ScanKind): void {
  if (!source.size || endByte <= startByte) {
    setStatus('没有可扫描的内容');
    return;
  }
  readSettingsFromUI();
  const token = ++scanToken;
  activeMatch = -1;
  killWorker();
  worker = new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' });
  showProgress(kind === 'full' ? '扫描文件中…' : '重新匹配中…', 0);
  setStatus(kind === 'full' ? '全文件扫描中' : kind === 'region-init' ? '建立区间索引…' : '重新匹配中');

  watchdogTimer = window.setTimeout(() => {
    if (token !== scanToken) return;
    killWorker();
    hideProgress();
    setStatus('正则耗时过长，已终止。请简化正则后重试');
  }, 30000);

  worker.onmessage = (event: MessageEvent<WorkerOut>) => {
    if (token !== scanToken) return;
    const data = event.data;
    if (data.type === 'progress') {
      showProgress(`扫描中 ${formatBytes(data.scannedBytes)} / ${formatBytes(data.totalBytes)}`, data.scannedBytes / data.totalBytes);
    } else if (data.type === 'error') {
      clearTimeout(watchdogTimer);
      hideProgress();
      setStatus(`扫描失败：${data.message}`);
    } else if (data.type === 'done') {
      clearTimeout(watchdogTimer);
      hideProgress();
      if (data.truncated) setStatus('结果过多已截断，请缩小匹配范围');
      onScanDone(data, source, startByte, endByte, lineNoBase, kind);
    }
  };
  worker.onerror = (e) => {
    clearTimeout(watchdogTimer);
    hideProgress();
    setStatus(`扫描异常：${e.message}`);
  };
  worker.postMessage(buildRequest(source, startByte, endByte, lineNoBase));
}

function killWorker(): void {
  if (worker) { worker.terminate(); worker = null; }
  clearTimeout(watchdogTimer);
}

function startFullScan(): void {
  if (!opened) return;
  mode = 'scanning';
  startScan(opened.file, 0, opened.size, 1, 'full');
}

let pendingRegion: { firstLine: number; endLine: number; bytes: number; fromByte: number; toByte: number } | null = null;

function onScanDone(result: ScanDone, source: File, startByte: number, endByte: number, lineNoBase: number, kind: ScanKind): void {
  if (!opened) return;

  if (result.totalLines === 0) {
    setStatus('文件为空或无法解析');
    return;
  }

  const hasMatch = result.firstLine >= 0;

  if (!hasMatch) {
    clearResults(EMPTY_NO_MATCH);
    els.hitCount.textContent = '无匹配';
    setStatus('未匹配到关键词相关内容 · 未加载日志内容，请调整关键词后重试');
    return;
  }

  const regionBytes = hasMatch
    ? result.lineEnds[Math.min(result.lastLine - lineNoBase + settings.tailLines, result.totalLines - 1)] - result.lineStarts[result.firstLine - lineNoBase]
    : 0;
  const regionRatio = regionBytes / Math.max(1, opened.size);
  const tooLarge = regionBytes > 100 * 1024 * 1024 || regionRatio > 0.3;

  if (kind === 'full' && hasMatch && !tooLarge) {
    const firstIdx = result.firstLine - lineNoBase;
    const lastIdx = result.lastLine - lineNoBase;
    const endIdx = Math.min(result.totalLines - 1, lastIdx + settings.tailLines);
    const from = result.lineStarts[firstIdx];
    const to = result.lineEnds[endIdx];
    const regionBlob = opened.file.slice(from, to);
    const regionFile = new File([regionBlob], `${stripExt(opened.name)}.region.log`, { type: 'text/plain' });
    pendingRegion = { firstLine: result.firstLine, endLine: lineNoBase + endIdx, bytes: regionFile.size, fromByte: from, toByte: to };
    startScan(regionFile, 0, regionFile.size, result.firstLine, 'region-init');
    return;
  }

  if (kind === 'region-init' && pendingRegion) {
    const pr = pendingRegion;
    pendingRegion = null;
    dataset = {
      source, startByte: 0, endByte: source.size, lineNoBase,
      result, regionStartLine: pr.firstLine, regionEndLine: pr.endLine,
      tailFromLine: result.lastLine + 1, saveFromByte: pr.fromByte, saveToByte: pr.toByte,
    };
    mode = 'region';
    void renderDataset(`已提取区间 ${formatBytes(pr.bytes)}，可下载`, true);
    return;
  }

  const prev = dataset;
  const keepRegion = kind === 'rescan' && mode === 'region' && prev !== null;
  dataset = {
    source, startByte, endByte, lineNoBase, result,
    regionStartLine: keepRegion && prev ? prev.regionStartLine : lineNoBase,
    regionEndLine: keepRegion && prev ? prev.regionEndLine : lineNoBase + result.totalLines - 1,
    tailFromLine: keepRegion && prev ? prev.tailFromLine : -1,
    saveFromByte: keepRegion && prev ? prev.saveFromByte : undefined,
    saveToByte: keepRegion && prev ? prev.saveToByte : undefined,
  };
  if (!keepRegion) mode = 'fulltext';
  const label = tooLarge
    ? '命中过于分散，不生成区间文件 · 已高亮全文'
    : keepRegion
      ? '已在当前区间内重新匹配'
      : '全文模式';
  void renderDataset(label, keepRegion);
}

function stripExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

async function renderDataset(status: string, canSave: boolean, keepActive = false): Promise<void> {
  if (!dataset || !opened) return;
  setStatus(status);
  els.btnSave.disabled = !canSave;
  const d = dataset;

  flatMatches = d.result.firstLine >= 0 ? [...d.result.matches] : [];

  els.hitCount.textContent = flatMatches.length > 0 ? `命中 ${formatNumber(flatMatches.length)} 处` : '无匹配';
  els.pillFirst.textContent = d.result.firstLine >= 0 ? `首次 #${formatNumber(d.result.firstLine)}`.replace(')', '') : '首次 —';
  els.pillLast.textContent = d.result.lastLine >= 0 ? `末次 #${formatNumber(d.result.lastLine)}` : '末次 —';
  els.rangeDesc.textContent = mode === 'region' ? '中间全部行（含未命中）' : '全文浏览';
  els.tailPreview.textContent = String(settings.tailLines);
  updateNav();

  // 渲染期高亮正则：对每一行文本现算命中，不依赖扫描结果的行号映射。
  // 所有命中统一高亮；「上一个/下一个」只滚动并把当前那一处换成醒目色。
  let flags = 'g';
  if (!settings.caseSensitive) flags += 'i';
  if (settings.multiline) flags += 'm';
  if (settings.dotAll) flags += 's';
  try {
    renderRegex = els.keyword.value ? new RegExp(els.keyword.value, flags) : null;
  } catch {
    renderRegex = null;
  }

  els.emptyState.remove();
  if (list) { list.destroy(); list = null; }
  const fixed = mode !== 'region';  // 全文浏览：固定行高不折行，避免 110 万行折行后累积高度爆浏览器上限
  els.logview.classList.toggle('fixed', fixed);
  const fm = LOG_METRICS;
  list = new VirtualList({
    container: els.logview,
    rowHeight: fm.rowHeight,
    overscan: 12,
    totalLines: d.result.totalLines,
    fixedHeight: fixed,
    // 按字节粗估折行高度，让滚动条在内容渲染前就接近真实位置；渲染后会按实测高度校正
    estimateHeight: (_i, bytes) => {
      const approxChars = Math.max(1, Math.round(bytes * 0.75));
      const wrappedLines = Math.max(1, Math.ceil(approxChars / fm.charsPerLine));
      return Math.max(fm.rowHeight, wrappedLines * fm.lineHeight + 6);
    },
    getLineOffset: (i) => {
      if (i < 0 || i >= d.result.lineStarts.length) return null;
      return { start: d.result.lineStarts[i], end: d.result.lineEnds[i] };
    },
    renderLine: async (i, start, end) => {
      const encoding = opened!.encoding;
      const text = await readRange(d.source, d.startByte + start, d.startByte + end, encoding);
      const globalLine = d.lineNoBase + i;
      const isTail = d.tailFromLine >= 0 && globalLine >= d.tailFromLine && globalLine <= d.regionEndLine;
      const lineMatches = !isTail && renderRegex ? matchLine(text, renderRegex) : [];
      const el = buildHighlightedLine(text, lineMatches);
      setLineNumber(el, globalLine, globalLine === d.result.firstLine, globalLine === d.result.lastLine);
      markCurrentHit(el, globalLine, activeLine, activeOrdinal);
      if (isTail) el.classList.add('tail-line');
      return el;
    },
  });

  if (flatMatches.length > 0) {
    goToMatch(keepActive ? activeMatch : 0);
  }
}

function updateNav(): void {
  if (flatMatches.length === 0) {
    els.navpos.textContent = '— / —';
    els.btnPrev.disabled = true;
    els.btnNext.disabled = true;
  } else {
    els.navpos.textContent = `${activeMatch + 1} / ${formatNumber(flatMatches.length)}`;
    els.btnPrev.disabled = activeMatch <= 0;
    els.btnNext.disabled = activeMatch >= flatMatches.length - 1;
  }
}

// 只更新已渲染行的"当前命中"配色，不重建列表、不重新读文件。
function refreshCurrentHighlight(): void {
  els.logview.querySelectorAll<HTMLElement>('.log-line[data-line]').forEach((el) => {
    markCurrentHit(el, Number(el.dataset.line), activeLine, activeOrdinal);
  });
}

function goToMatch(index: number): void {
  if (flatMatches.length === 0 || !dataset) return;
  activeMatch = (index + flatMatches.length) % flatMatches.length;
  const m = flatMatches[activeMatch];
  activeLine = m.line;
  // 当前命中是这一行的第几处：flatMatches 按扫描顺序排列，同一行的命中连续。
  let ordinal = 0;
  for (let i = activeMatch - 1; i >= 0 && flatMatches[i].line === m.line; i--) ordinal++;
  activeOrdinal = ordinal;

  list?.scrollToLine(m.line - dataset.lineNoBase);
  refreshCurrentHighlight();
  updateNav();
}

async function handleSave(): Promise<void> {
  if (!dataset || !opened || mode !== 'region') return;
  const d = dataset;
  const fromByte = d.saveFromByte ?? 0;
  const toByte = d.saveToByte ?? opened.size;
  const blob = opened.file.slice(fromByte, toByte);
  const name = `${stripExt(opened.name)}.${d.regionStartLine}-${d.regionEndLine}.log`;
  try {
    setStatus('正在保存…');
    const ok = await saveRegionBlob(opened.handle, blob, name, (w, t) => {
      showProgress(`保存中 ${formatBytes(w)} / ${formatBytes(t)}`, w / t);
    });
    hideProgress();
    setStatus(ok ? `已保存：${name}` : '已取消保存');
  } catch (err) {
    hideProgress();
    setStatus(`保存失败：${msg(err)}`);
  }
}

els.btnOpen.addEventListener('click', () => void handleOpen());
els.btnScan.addEventListener('click', () => {
  if (!opened) { setStatus('请先选择日志文件'); return; }
  if (!els.keyword.value.trim()) {
    clearResults();
    setStatus('请输入关键词后再检索');
    return;
  }
  startFullScan();
});
els.keyword.addEventListener('input', () => {
  if (!els.keyword.value.trim()) { clearResults(); setStatus('请输入关键词后再检索'); }
});
document.querySelectorAll<HTMLButtonElement>('.flag').forEach((b) => {
  b.addEventListener('click', () => { b.classList.toggle('active'); readSettingsFromUI(); });
});
els.tailLines.addEventListener('change', readSettingsFromUI);
els.threshold.addEventListener('change', readSettingsFromUI);
els.btnPrev.addEventListener('click', () => goToMatch(activeMatch - 1));
els.btnNext.addEventListener('click', () => goToMatch(activeMatch + 1));
els.btnFullscan.addEventListener('click', () => { if (opened) startFullScan(); });
els.btnSave.addEventListener('click', () => void handleSave());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && document.activeElement === els.keyword && opened) {
    if (!els.keyword.value.trim()) {
      clearResults();
      setStatus('请输入关键词后再检索');
      return;
    }
    window.clearTimeout(debounceTimer);
    startScan(dataset?.source ?? opened.file, dataset?.startByte ?? 0, dataset?.endByte ?? opened.size, dataset?.lineNoBase ?? 1, dataset ? 'rescan' : 'full');
  }
});
