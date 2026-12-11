import { describe, it, expect } from 'vitest';
import { formatBytes, formatNumber, detectEncoding } from '../src/fileService';
import { matchLine } from '../src/highlight';
import { DEFAULT_SETTINGS } from '../src/types';

describe('formatBytes', () => {
  it('按单位正确换算', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(499004187)).toBe('475.9 MB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1.00 GB');
  });

  it('边界值不出现 NaN/Infinity', () => {
    for (const n of [0, 1, 1023, 1024, 1048575, 1048576, Number.MAX_SAFE_INTEGER]) {
      const s = formatBytes(n);
      expect(s).not.toMatch(/NaN|Infinity/);
    }
  });
});

describe('formatNumber', () => {
  it('千分位格式化', () => {
    expect(formatNumber(8)).toBe('8');
    expect(formatNumber(1047235)).toBe('1,047,235');
    expect(formatNumber(0)).toBe('0');
  });
});

describe('matchLine - 正则逐行匹配', () => {
  it('单个命中返回正确区间', () => {
    const m = matchLine('user 2130956409950498818 done', /2130956409950498818/g);
    expect(m).toHaveLength(1);
    expect(m[0].start).toBe(5);
    expect(m[0].end).toBe(24);
  });

  it('一行多处命中全部返回', () => {
    const m = matchLine('aXbXcXd', /X/g);
    expect(m).toHaveLength(3);
    expect(m.map((x) => x.start)).toEqual([1, 3, 5]);
  });

  it('中文与正则混合', () => {
    const m = matchLine('订单order123创建失败', /order\d+/g);
    expect(m).toHaveLength(1);
    expect('订单order123创建失败'.slice(m[0].start, m[0].end)).toBe('order123');
  });

  it('零宽匹配不死循环（空串正则）', () => {
    const m = matchLine('abc', /./g);
    expect(m).toHaveLength(3);
    const empty = matchLine('abc', /(?=b)/g);
    expect(empty.length).toBeGreaterThan(0);
    expect(empty.length).toBeLessThan(10);
  });

  it('无命中返回空数组', () => {
    expect(matchLine('hello world', /xyz/g)).toEqual([]);
  });

  it('大小写与多行标志生效由正则自身决定', () => {
    expect(matchLine('ERROR error ERROR', /error/gi)).toHaveLength(3);
    expect(matchLine('ERROR error ERROR', /error/g)).toHaveLength(1);
  });

  it('命中数超过 200 时截断，保护 DOM', () => {
    const text = 'x'.repeat(1000);
    const m = matchLine(text, /x/g);
    expect(m.length).toBeLessThanOrEqual(201);
  });
});

describe('detectEncoding - 编码探测', () => {
  it('ASCII / UTF-8 中文识别为 utf-8', async () => {
    const ascii = new File([new Uint8Array([65, 66, 67])], 'a.log');
    expect(await detectEncoding(ascii)).toBe('utf-8');
    const utf8cn = new File([new TextEncoder().encode('中文日志 ERROR')], 'b.log');
    expect(await detectEncoding(utf8cn)).toBe('utf-8');
  });

  it('GB18030 字节识别为 gb18030', async () => {
    // "中文" 的 GBK 字节：D6 D0 CE C4，非合法 UTF-8
    const gbk = new File([new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])], 'c.log');
    expect(await detectEncoding(gbk)).toBe('gb18030');
  });

  it('NUL 字节不影响编码判定', async () => {
    const withNul = new File([new Uint8Array([65, 0, 66, 0, 67])], 'd.log');
    expect(await detectEncoding(withNul)).toBe('utf-8');
  });
});

describe('DEFAULT_SETTINGS', () => {
  it('默认参数符合方案约定', () => {
    expect(DEFAULT_SETTINGS.thresholdMB).toBe(50);
    expect(DEFAULT_SETTINGS.tailLines).toBe(10);
    expect(DEFAULT_SETTINGS.literal).toBe(false);
  });
});
