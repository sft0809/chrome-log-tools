// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { buildHighlightedLine, setLineNumber, markCurrentHit, matchLine } from '../src/highlight';

describe('buildHighlightedLine - 高亮 DOM 与安全', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('无命中时纯文本显示，不产生 mark', () => {
    const el = buildHighlightedLine('plain text', []);
    expect(el.classList.contains('log-line')).toBe(true);
    expect(el.querySelector('.line-content')!.textContent).toBe('plain text');
    expect(el.querySelectorAll('mark')).toHaveLength(0);
  });

  it('命中处生成 mark，其余为文本节点', () => {
    const text = 'before KEY after';
    const ms = matchLine(text, /KEY/g);
    const el = buildHighlightedLine(text, ms);
    expect(el.querySelectorAll('mark')).toHaveLength(1);
    expect(el.querySelector('mark')!.textContent).toBe('KEY');
    expect(el.querySelector('.line-content')!.textContent).toBe(text);
  });

  it('XSS 安全：日志中的 HTML 标签作为文本，不解析为元素', () => {
    const evil = '<img src=x onerror=alert(1)> ERROR <script>alert(2)</script>';
    const ms = matchLine(evil, /ERROR/g);
    const el = buildHighlightedLine(evil, ms);
    // 不得出现真正的 img/script 元素
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    // 内容应作为纯文本完整保留
    expect(el.querySelector('.line-content')!.textContent).toBe(evil);
  });

  it('命中跨越 HTML 特殊字符时仍安全', () => {
    const text = 'value=<a&b> marker';
    const ms = matchLine(text, /<a&b>/g);
    const el = buildHighlightedLine(text, ms);
    expect(el.querySelector('mark')!.textContent).toBe('<a&b>');
    expect(el.querySelector('a')).toBeNull();
  });

  it('多处命中顺序正确、内容无丢失', () => {
    const text = 'a1 b2 a3 b4';
    const ms = matchLine(text, /[ab]\d/g);
    const el = buildHighlightedLine(text, ms);
    const marks = Array.from(el.querySelectorAll('mark')).map((m) => m.textContent);
    expect(marks).toEqual(['a1', 'b2', 'a3', 'b4']);
    expect(el.querySelector('.line-content')!.textContent).toBe(text);
  });
});

describe('setLineNumber - 行号与首末徽章', () => {
  it('设置行号并标记首末命中', () => {
    const el = buildHighlightedLine('x', []);
    setLineNumber(el, 1047235, true, false);
    const no = el.querySelector('.line-no')!;
    expect(no.textContent).toBe('1047235');
    expect(no.classList.contains('first-hit')).toBe(true);
    expect(no.classList.contains('last-hit')).toBe(false);
    setLineNumber(el, 1048147, false, true);
    expect(no.classList.contains('first-hit')).toBe(true); // 累加语义：仅添加不移除
    expect(no.classList.contains('last-hit')).toBe(true);
  });

  it('无 .line-no 时不抛错', () => {
    const div = document.createElement('div');
    expect(() => setLineNumber(div, 1, false, false)).not.toThrow();
  });
});

describe('markCurrentHit - 当前命中标记转移', () => {
  it('标出指定行第 N 处命中，撤销旧的标记', () => {
    const text = 'X foo X bar X';
    const ms = matchLine(text, /X/g);
    const el = buildHighlightedLine(text, ms);
    el.dataset.line = '100';

    markCurrentHit(el, 100, 100, 1);
    expect(el.classList.contains('current-hit-line')).toBe(true);
    const marks = el.querySelectorAll('mark');
    expect(marks[1].classList.contains('current-hit')).toBe(true);
    expect(marks[0].classList.contains('current-hit')).toBe(false);

    // 转移到另一行 / 非当前行：标记应清除
    markCurrentHit(el, 100, 200, 0);
    expect(el.classList.contains('current-hit-line')).toBe(false);
    expect(Array.from(el.querySelectorAll('mark')).some((m) => m.classList.contains('current-hit'))).toBe(false);
  });

  it('ordinal 越界时只标行、不标任何 mark', () => {
    const el = buildHighlightedLine('X Y', matchLine('X Y', /X/g));
    markCurrentHit(el, 5, 5, 9);
    expect(el.classList.contains('current-hit-line')).toBe(true);
    expect(Array.from(el.querySelectorAll('mark')).some((m) => m.classList.contains('current-hit'))).toBe(false);
  });
});
