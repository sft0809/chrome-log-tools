import type { Match } from './types';

// 对单行文本直接跑正则得到命中区间。
// 高亮在渲染时按行现算，不依赖扫描结果的行号映射，避免索引偏差导致高亮丢失。
export function matchLine(text: string, regex: RegExp): Match[] {
  const out: Match[] = [];
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    out.push({ line: 0, start: m.index, end: m.index + m[0].length });
    if (m[0].length === 0) regex.lastIndex += 1;
    if (out.length > 200) break;
  }
  return out;
}

export function buildHighlightedLine(text: string, lineMatches: Match[]): HTMLElement {
  const el = document.createElement('div');
  el.className = 'log-line';
  const no = document.createElement('span');
  no.className = 'line-no';
  el.appendChild(no);

  const content = document.createElement('span');
  content.className = 'line-content';

  if (lineMatches.length === 0) {
    content.textContent = text || ' ';
  } else {
    let cursor = 0;
    for (const m of lineMatches) {
      if (m.start > cursor) {
        content.appendChild(document.createTextNode(text.slice(cursor, m.start)));
      }
      const mark = document.createElement('mark');
      mark.textContent = text.slice(m.start, m.end);
      content.appendChild(mark);
      cursor = m.end;
    }
    if (cursor < text.length) {
      content.appendChild(document.createTextNode(text.slice(cursor)));
    }
  }
  el.appendChild(content);
  return el;
}

export function setLineNumber(el: HTMLElement, lineNo: number, isFirst: boolean, isLast: boolean): void {
  const no = el.querySelector('.line-no');
  if (!no) return;
  no.textContent = String(lineNo);
  if (isFirst) no.classList.add('first-hit');
  if (isLast) no.classList.add('last-hit');
}

// 把某一行标记为"当前命中行"，并把该行第 ordinal 个命中标成醒目色。
// 直接操作已渲染的 DOM，不重建虚拟列表，避免重新读文件。
export function markCurrentHit(
  el: HTMLElement,
  lineNo: number,
  activeLine: number,
  activeOrdinal: number
): void {
  el.dataset.line = String(lineNo);
  el.classList.remove('current-hit-line');
  el.querySelectorAll('mark').forEach((m) => m.classList.remove('current-hit'));
  if (lineNo === activeLine && activeOrdinal >= 0) {
    el.classList.add('current-hit-line');
    el.querySelectorAll('mark')[activeOrdinal]?.classList.add('current-hit');
  }
}
