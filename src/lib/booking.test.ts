import { describe, expect, it } from 'vitest';
import { fixedBlockError, itemsError } from './booking';

describe('fixedBlockError', () => {
  it.each([
    ['18:00', '20:00'],
    ['17:00', '21:00'],
    ['17:00', '18:00'],
    ['20:00', '22:00'],
  ])('%s-%s hợp lệ', (s, e) => expect(fixedBlockError(s, e)).toBeNull());

  it.each([
    ['17:00', '19:00'],
    ['19:00', '21:00'],
    ['18:00', '19:00'],
    ['19:00', '20:00'],
    ['18:30', '19:30'],
  ])('%s-%s cắt ngang ca', (s, e) => expect(fixedBlockError(s, e)).not.toBeNull());
});

describe('itemsError', () => {
  const it1 = (start: string, end: string, court: number | null = null) => ({ start, end, court });
  it('hai sân khác nhau, khung giờ khác nhau: hợp lệ', () => {
    expect(itemsError([it1('06:00', '08:00', 4), it1('06:30', '08:00', 5)])).toBeNull();
  });
  it('nhiều hàng "sân bất kỳ" thì hợp lệ', () => {
    expect(itemsError([it1('18:00', '20:00'), it1('18:00', '20:00')])).toBeNull();
  });
  it('trùng sân', () => {
    expect(itemsError([it1('06:00', '07:00', 4), it1('08:00', '09:00', 4)])).toContain('hai lần');
  });
  it('hàng thứ hai cắt ngang ca: báo số hàng', () => {
    expect(itemsError([it1('06:00', '07:00', 4), it1('19:00', '21:00', 5)])).toMatch(/^Sân 2:/);
  });
  it('giờ bắt đầu không trước giờ kết thúc', () => {
    expect(itemsError([it1('08:00', '08:00', 4)])).not.toBeNull();
  });
});
