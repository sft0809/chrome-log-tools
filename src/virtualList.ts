export interface VirtualListOptions {
  container: HTMLElement;
  rowHeight: number;          // 最小行高
  overscan: number;
  totalLines: number;
  renderLine: (lineIndex: number, lineStart: number, lineEnd: number) => Promise<HTMLElement>;
  getLineOffset: (lineIndex: number) => { start: number; end: number } | null;
  // 可选：按行字节长度预估折行后的高度，让内容渲染前滚动条就大致准确
  estimateHeight?: (lineIndex: number, byteLength: number) => number;
  // 固定行高模式：全文浏览超大文件时不折行、不实测校正，避免累积高度爆浏览器滚动上限
  fixedHeight?: boolean;
}

// 动态行高虚拟列表：日志行自动折行后每行高度不同，
// 用前缀和表维护累积高度，可见范围靠二分定位，渲染后按真实高度校正。
export class VirtualList {
  private opts: VirtualListOptions;
  private viewport: HTMLElement;
  private topSpacer: HTMLElement;
  private rowsWrap: HTMLElement;
  private bottomSpacer: HTMLElement;
  private heights: Float64Array;
  private cumulative: Float64Array;
  private rendered = new Map<number, HTMLElement>();
  private rafId = 0;
  private generation = 0;
  private dirty = false;
  private anchor: number | null = null;
  private anchorPending = false;
  private anchorRetries = 0;
  private onScroll = () => this.scheduleRender();

  constructor(opts: VirtualListOptions) {
    this.opts = opts;
    const n = opts.totalLines;
    this.heights = new Float64Array(n);
    this.cumulative = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const pos = opts.getLineOffset(i);
      const bytes = pos ? pos.end - pos.start : 0;
      this.heights[i] = !opts.fixedHeight && opts.estimateHeight
        ? Math.max(opts.rowHeight, opts.estimateHeight(i, bytes))
        : opts.rowHeight;
    }
    this.rebuildCumulative();

    this.viewport = document.createElement('div');
    this.viewport.style.position = 'relative';
    this.topSpacer = document.createElement('div');
    this.rowsWrap = document.createElement('div');
    this.bottomSpacer = document.createElement('div');
    this.viewport.append(this.topSpacer, this.rowsWrap, this.bottomSpacer);
    opts.container.appendChild(this.viewport);
    opts.container.addEventListener('scroll', this.onScroll, { passive: true });
    this.refresh();
  }

  destroy(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.opts.container.removeEventListener('scroll', this.onScroll);
    this.generation++;
    this.rendered.clear();
    this.viewport.remove();
  }

  refresh(): void {
    this.generation++;
    this.rendered.clear();
    this.rowsWrap.replaceChildren();
    this.scheduleRender();
  }

  scrollToLine(lineIndex: number): void {
    const { container } = this.opts;
    this.anchor = lineIndex;
    this.anchorPending = true;
    this.anchorRetries = 0;
    container.scrollTop = Math.max(0, this.cumulative[lineIndex] - container.clientHeight / 2);
    this.scheduleRender();
  }

  // 兼容旧调用：动态行高下与 scrollToLine 行为一致。
  focusLine(lineIndex: number): void {
    this.scrollToLine(lineIndex);
  }

  private rebuildCumulative(): void {
    let sum = 0;
    for (let i = 0; i < this.opts.totalLines; i++) {
      this.cumulative[i] = sum;
      sum += this.heights[i];
    }
    this.cumulative[this.opts.totalLines] = sum;
  }

  // 返回偏移 y 落在哪一行（二分查找累积高度表）
  private lineAtOffset(y: number): number {
    const n = this.opts.totalLines;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cumulative[mid + 1] <= y) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, Math.max(0, n - 1));
  }

  private totalHeight(): number {
    return this.cumulative[this.opts.totalLines];
  }

  private updateSpacers(first: number, last: number): void {
    // 关键：cumulative 是 Float64Array，大数值用模板字符串会输出科学计数法（如 2.2311e+07px），
    // CSS 不认识该格式会把高度当作 0，导致视口行挤压、中间出现大片空白。必须取整为普通数字字符串。
    this.topSpacer.style.height = `${Math.round(this.cumulative[first])}px`;
    this.bottomSpacer.style.height = `${Math.round(Math.max(0, this.totalHeight() - this.cumulative[last]))}px`;
  }

  private insertRow(el: HTMLElement, index: number): void {
    const keys = Array.from(this.rendered.keys()).sort((a, b) => a - b);
    for (const k of keys) {
      if (k > index) {
        const ref = this.rendered.get(k)!;
        ref.parentElement?.insertBefore(el, ref);
        return;
      }
    }
    this.rowsWrap.appendChild(el);
  }

  private scheduleRender(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      void this.render();
    });
  }

  private async render(): Promise<void> {
    const { container, overscan, totalLines, rowHeight } = this.opts;
    const gen = ++this.generation;
    const scrollTop = container.scrollTop;
    const viewH = container.clientHeight;
    const first = Math.max(0, this.lineAtOffset(scrollTop) - overscan);
    const last = Math.min(totalLines, this.lineAtOffset(scrollTop + viewH) + overscan + 1);

    // 只淘汰视口外的行。视口内的占位符保留，等异步渲染完成后替换成真实内容；
    // 若误删会导致 rendered.has(i) 跳过重建，视口空白。
    for (const [i, el] of this.rendered) {
      if (i < first || i >= last) {
        el.remove();
        this.rendered.delete(i);
      }
    }

    const tasks: Promise<void>[] = [];
    for (let i = first; i < last; i++) {
      if (this.rendered.has(i)) continue;
      const pos = this.opts.getLineOffset(i);
      if (!pos) continue;

      const placeholder = document.createElement('div');
      placeholder.className = 'log-line placeholder';
      placeholder.style.height = `${this.heights[i]}px`;
      this.insertRow(placeholder, i);
      this.rendered.set(i, placeholder);

      tasks.push(
        this.opts.renderLine(i, pos.start, pos.end).then((el) => {
          // 关键：只要这个占位符还在 DOM 里、且仍是当前记录的那一个，就必须替换成真实行。
          // 不能只看 gen——滚动事件会触发新一轮 render 让 gen 过期，但那一轮会因为
          // rendered.has(i) 跳过该行，若这里 return，占位符将永远留在视口里，表现为整片空白。
          if (!placeholder.isConnected || this.rendered.get(i) !== placeholder) return;
          placeholder.replaceWith(el);
          this.rendered.set(i, el);
          if (this.opts.fixedHeight) return;  // 固定行高：不实测、不校正
          // 折行后的真实高度，校正预估表
          const real = Math.max(rowHeight, el.getBoundingClientRect().height);
          if (Math.abs(real - this.heights[i]) > 0.5) {
            this.heights[i] = real;
            this.dirty = true;
          }
        })
      );
    }
    await Promise.allSettled(tasks);
    if (gen !== this.generation) return;

    if (this.dirty) {
      this.rebuildCumulative();
      this.dirty = false;
    }
    this.updateSpacers(first, last);

    if (this.anchorPending && this.anchor !== null) {
      const target = Math.max(0, this.cumulative[this.anchor] - container.clientHeight / 2);
      if (Math.abs(container.scrollTop - target) > 1 && this.anchorRetries < 3) {
        // 行高实测校正后目标位置会变，最多重试 3 次收敛，避免 scroll→render→校正 无限循环。
        this.anchorRetries++;
        container.scrollTop = target;
        this.scheduleRender();
      } else {
        this.anchorPending = false;
      }
    }
  }
}
