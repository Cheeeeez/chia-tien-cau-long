import { describe, expect, it } from 'vitest';
import { normalizePhone, validateDate, validateIntent, validateSlot } from './intent.js';

const today = '2026-10-28';
const ok = { date: '2026-10-30', start: '18:00', end: '20:00', court: null };
const item = (start: string, end: string, court: number | null = null) => ({ start, end, court });

describe('validateDate', () => {
  it('chấp nhận hôm nay và ngày sau', () => {
    expect(validateDate(today, today)).toBe(today);
    expect(validateDate('2026-12-01', today)).toBe('2026-12-01');
  });
  it.each([['ngày quá khứ', '2026-10-27'], ['ngày không có thật', '2026-02-30'], ['sai định dạng', '30/10/2026'], ['không phải chuỗi', 20261030]])(
    'từ chối %s',
    (_, v) => {
      expect(() => validateDate(v, today)).toThrow();
    },
  );
});

describe('validateIntent', () => {
  it('chấp nhận hợp lệ, kể cả 24:00', () => {
    expect(validateIntent(ok, today)).toEqual({ date: ok.date, items: [item('18:00', '20:00')] });
    expect(validateIntent({ ...ok, start: '23:30', end: '24:00', court: 10 }, today).items[0].end).toBe('24:00');
  });
  it.each([
    ['đúng ca 18:00-20:00', '18:00', '20:00'],
    ['trùm cả ca', '17:00', '21:00'],
    ['sát trước ca', '17:00', '18:00'],
    ['sát sau ca', '20:00', '21:30'],
  ])('chấp nhận %s', (_, start, end) => {
    expect(validateIntent({ ...ok, start, end }, today).items[0]).toMatchObject({ start, end });
  });
  it.each([
    ['ngày quá khứ', { date: '2026-10-27' }],
    ['ngày không có thật', { date: '2026-02-30' }],
    ['phút lẻ', { start: '19:15' }],
    ['start ≥ end', { start: '21:00' }],
    ['trước 05:00', { start: '04:30' }],
    ['sân 11', { court: 11 }],
    ['cắt ngang ca: 17:00-19:00', { start: '17:00', end: '19:00' }],
    ['cắt ngang ca: 19:00-21:00', { start: '19:00', end: '21:00' }],
    ['nằm trong ca: 18:30-19:30', { start: '18:30', end: '19:30' }],
    ['nửa ca: 18:00-19:00', { start: '18:00', end: '19:00' }],
  ])('từ chối %s', (_, patch) => {
    expect(() => validateIntent({ ...ok, ...patch }, today)).toThrow();
  });
});

describe('validateIntent nhiều sân', () => {
  const date = '2026-11-22';
  it('đặt 2 sân với khung giờ khác nhau', () => {
    const items = [item('06:00', '08:00', 4), item('06:30', '08:00', 5)];
    expect(validateIntent({ date, items }, today)).toEqual({ date, items });
  });
  it('nhiều mục sân bất kỳ thì được', () => {
    expect(validateIntent({ date, items: [item('18:00', '20:00'), item('18:00', '20:00')] }, today).items).toHaveLength(2);
  });
  it.each([
    ['không có mục nào', []],
    ['quá 4 mục', [1, 2, 3, 4, 5].map((c) => item('06:00', '07:00', c))],
    ['trùng sân', [item('06:00', '07:00', 4), item('08:00', '09:00', 4)]],
    ['một mục cắt ngang ca', [item('06:00', '07:00', 4), item('19:00', '21:00', 5)]],
    ['một mục sân 11', [item('06:00', '07:00', 4), item('06:00', '07:00', 11)]],
    ['mục không phải object', [null]],
  ])('từ chối %s', (_, items) => {
    expect(() => validateIntent({ date, items }, today)).toThrow();
  });
});

describe('validateSlot', () => {
  it('trả lại khung hợp lệ', () => expect(validateSlot('06:30', '08:00')).toEqual({ start: '06:30', end: '08:00' }));
  it('từ chối khung cắt ngang ca', () => expect(() => validateSlot('19:00', '21:00')).toThrow());
});

describe('normalizePhone', () => {
  it.each(['+84 912 345 678', '0912345678', '84912345678'])('%s', (p) => {
    expect(normalizePhone(p)).toBe('912345678');
  });
  it('từ chối số sai', () => expect(() => normalizePhone('012345')).toThrow());
});
