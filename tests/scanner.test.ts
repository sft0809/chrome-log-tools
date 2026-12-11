import { describe, it, expect, beforeAll } from 'vitest';
import type { ScanRequest, ScanDone, WorkerOut } from '../src/types';

// 在 Node 中驱动真实 worker 代码：mock 全局 self 的 postMessage，
// 导入 worker 模块后拿到它注册的 onmessage，直接投递 ScanRequest。
const messages: WorkerOut[] = [];
let handler: (e: MessageEvent<ScanRequest>) => Promise<void>;

beforeAll(async () => {
  (globalThis as unknown as { self: unknown }).self = {
    postMessage: (m: WorkerOut) => messages.push(m),
  };
  await import('../src/scanner.worker');
  handler = ((globalThis as unknown as { self: { onmessage: typeof handler } }).self).onmessage;
});

async function runScan(file: File, opts: Partial<ScanRequest> = {}): Promise<{
  done?: ScanDone;
  error?: string;
  progressCount: number;
}> {
  messages.length = 0;
  const req: ScanRequest = {
    type: 'scan', file, encoding: 'utf-8', pattern: 'ERROR',
    caseSensitive: false, multiline: false, dotAll: false, literal: false,
    startByte: 0, endByte: file.size, lineNoBase: 1, ...opts,
  };
  await handler({ data: req } as MessageEvent<ScanRequest>);
  const done = messages.find((m) => m.type === 'done') as ScanDone | undefined;
  const err = messages.find((m) => m.type === 'error');
  return {
    done,
    error: err && err.type === 'error' ? err.message : undefined,
    progressCount: messages.filter((m) => m.type === 'progress').length,
  };
}

function makeFile(parts: (string | Uint8Array)[]): File {
  return new File(parts, 'test.log');
}

describe('扫描引擎 - 基本能力', () => {
  it('命中定位：次数、首次行、末次行正确', async () => {
    const content = 'line1 ok\nline2 ERROR a\nline3 ok\nline4 ERROR b\nline5 ok\n';
    const { done, error } = await runScan(makeFile([content]), { pattern: 'ERROR' });
    expect(error).toBeUndefined();
    expect(done).toBeDefined();
    expect(done!.matches).toHaveLength(2);
    expect(done!.firstLine).toBe(2);
    expect(done!.lastLine).toBe(4);
    expect(done!.totalLines).toBe(5);
  });

  it('零命中：firstLine/lastLine 为 -1，matches 空', async () => {
    const { done } = await runScan(makeFile(['hello\nworld\n']), { pattern: 'NOT_EXIST' });
    expect(done!.matches).toHaveLength(0);
    expect(done!.firstLine).toBe(-1);
    expect(done!.lastLine).toBe(-1);
  });

  it('行数统计包含末尾无换行的最后一行', async () => {
    const { done } = await runScan(makeFile(['a\nb\nc']), { pattern: 'zzz' });
    expect(done!.totalLines).toBe(3);
  });

  it('空文件不崩溃', async () => {
    const { done } = await runScan(makeFile(['']), { pattern: 'x' });
    expect(done!.totalLines).toBe(0);
  });
});

describe('扫描引擎 - 正则标志与模式', () => {
  const content = 'ERROR\nerror\nError\n';

  it('默认不区分大小写：3 处命中', async () => {
    const { done } = await runScan(makeFile([content]), { pattern: 'error' });
    expect(done!.matches).toHaveLength(3);
  });

  it('区分大小写：仅 1 处', async () => {
    const { done } = await runScan(makeFile([content]), { pattern: 'ERROR', caseSensitive: true });
    expect(done!.matches).toHaveLength(1);
    expect(done!.firstLine).toBe(1);
  });

  it('literal 模式：特殊字符按字面匹配', async () => {
    const text = 'a.b axb a.b\n';
    const { done } = await runScan(makeFile([text]), { pattern: 'a.b', literal: true });
    expect(done!.matches).toHaveLength(2); // 只匹配 a.b，不匹配 axb
  });

  it('正则模式：点号通配生效', async () => {
    const text = 'a.b axb a.b\n';
    const { done } = await runScan(makeFile([text]), { pattern: 'a.b', literal: false });
    expect(done!.matches).toHaveLength(3);
  });

  it('非法正则返回 error 而非崩溃', async () => {
    const { error } = await runScan(makeFile(['abc\n']), { pattern: '([a-z' });
    expect(error).toBeDefined();
  });
});

describe('扫描引擎 - 分块与跨块边界', () => {
  it('超过 4MB 文件按块扫描并发送进度', async () => {
    // 5MB，末尾放关键词，跨多个 4MB 块
    const head = 'x'.repeat(4 * 1024 * 1024);
    const tail = 'y'.repeat(1024 * 1024 - 8) + 'FOUND\n';
    const { done, progressCount } = await runScan(makeFile([head, tail]), { pattern: 'FOUND' });
    expect(done!.matches).toHaveLength(1);
    expect(progressCount).toBeGreaterThanOrEqual(2); // 至少两块
  });

  it('关键词恰好跨 4MB 块边界不漏匹配', async () => {
    // 构造一个超长行，关键词 'KEYWORD' 横跨第 4MB 边界
    const chunk = 4 * 1024 * 1024;
    const before = 'a'.repeat(chunk - 3); // 边界前 3 个字符
    const line = before + 'KEYWORD' + 'b'.repeat(50);
    const { done } = await runScan(makeFile([line]), { pattern: 'KEYWORD' });
    expect(done!.matches).toHaveLength(1);
    expect(done!.firstLine).toBe(1);
  });

  it('UTF-8 中文跨块边界不乱码、命中正确', async () => {
    const chunk = 4 * 1024 * 1024;
    // 用中文填充使字节位置逼近块边界，中文关键词落在边界附近
    const filler = '日志'.repeat(1000); // 6000 字节
    const head = 'x'.repeat(chunk - filler.length - 6);
    const content = head + filler + '中文关键词ABC' + '\n';
    const { done } = await runScan(makeFile([content]), { pattern: '中文关键词' });
    expect(done!.matches).toHaveLength(1);
  });
});

describe('扫描引擎 - 编码与特殊字节', () => {
  it('GB18030 中文日志正确解码命中', async () => {
    // GBK 字节："错误 ERROR" — 错误 = B4 ED CE F3
    const gbkBytes = new Uint8Array([
      0xb4, 0xed, 0xce, 0xf3, 0x20, 0x45, 0x52, 0x52, 0x4f, 0x52, 0x0a,
    ]);
    const { done } = await runScan(makeFile([gbkBytes]), { pattern: 'ERROR' });
    expect(done!.matches).toHaveLength(1);
  });

  it('NUL 字节不影响匹配（半二进制日志）', async () => {
    const bytes = new Uint8Array([0x45, 0x52, 0x52, 0x4f, 0x52, 0x00, 0x00, 0x0a]); // ERROR\0\0\n
    const { done } = await runScan(makeFile([bytes]), { pattern: 'ERROR' });
    expect(done!.matches).toHaveLength(1);
  });

  it('单行超长（>1MB）不丢失命中', async () => {
    const line = 'z'.repeat(1024 * 1024) + 'ERROR' + 'z'.repeat(100);
    const { done } = await runScan(makeFile([line]), { pattern: 'ERROR' });
    expect(done!.matches).toHaveLength(1);
  });
});

describe('扫描引擎 - 恶意/极端输入保护', () => {
  it('零宽匹配不死循环', async () => {
    const { done } = await runScan(makeFile(['abc\n']), { pattern: '(?=b)' });
    expect(done).toBeDefined();
    expect(done!.matches.length).toBeLessThan(10);
  });

  it('命中超 20 万截断并标记 truncated', async () => {
    const text = 'a'.repeat(210000); // 21 万处命中，超过 20 万上限
    const { done } = await runScan(makeFile([text]), { pattern: 'a' });
    expect(done!.truncated).toBe(true);
    expect(done!.matches.length).toBeLessThanOrEqual(200001);
  }, 30000);

  it('ReDoS 类正则在合理长度下正常截断（灾难性回溯用独立超时脚本验证，见报告）', async () => {
    // 说明：worker 的 400ms 行预算只能中断「多次 exec 累加超时」与「命中数超限」，
    // 无法中断「单次 exec 内的指数级回溯」（如 (a+)+$ + 长 a 串 + 不匹配尾字符）。
    // 该场景依赖主线程 30s watchdog terminate worker；为避免拖死测试进程，
    // 此处仅验证中低强度回溯不会崩溃，灾难性场景由 verify-redos 子进程脚本单独测。
    const { done } = await runScan(makeFile(['aaaaaaaaaa!\n']), { pattern: '(a+)+$' });
    expect(done).toBeDefined();
    expect(done!.matches).toHaveLength(0);
  }, 30000);
});
