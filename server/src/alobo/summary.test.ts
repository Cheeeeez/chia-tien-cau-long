import { describe, expect, it } from 'vitest';
import { diffSummary, parseSummary } from './summary.js';

const texts = [
  'Ngày: 30/10/2026',
  'Đăng nhập để có thể sử dụng ưu đãi\nSố tiền cần thanh toán\n80.000\u00a0₫',
  '- C.Lông 10: 22h00 - 23h00 | 80.000\u00a0₫',
];

describe('parseSummary', () => {
  it('đọc tóm tắt thật', () => {
    expect(parseSummary(texts)).toEqual({ date: '2026-10-30', lines: [{ court: 'C.Lông 10', start: '22:00', end: '23:00' }], total: 80000 });
  });
  it('00h00 là 24:00', () => {
    const t = [texts[0], texts[1], '- C.Lông 1: 23h00 - 00h00 | 40.000\u00a0₫'];
    expect(parseSummary(t).lines[0].end).toBe('24:00');
  });
  it('giờ sáng không có số 0 đầu', () => {
    const t = [texts[0], texts[1], '- C.Lông 1: 6h00 - 8h00 | 160.000\u00a0₫'];
    expect(parseSummary(t).lines[0]).toMatchObject({ court: 'C.Lông 1', start: '06:00', end: '08:00' });
  });
  it('trang tài khoản không có dòng "Số tiền cần thanh toán": cộng giá các dòng', () => {
    const t = [
      'Ngày: 29/10/2026',
      '- C.Lông 1: 6h00 - 7h00 | 40.000\u00a0₫',
      '- C.Lông 1: 7h00 - 8h00 | 50.000\u00a0₫',
    ];
    expect(parseSummary(t)).toMatchObject({ lines: [{ start: '06:00', end: '08:00' }], total: 90000 });
  });
  it('thiếu dòng sân thì lỗi', () => {
    expect(() => parseSummary(texts.slice(0, 2))).toThrow();
  });
  it('gộp các dòng theo khung giá thành một khoảng liền', () => {
    const t = [
      texts[0],
      'Số tiền cần thanh toán\n440.000\u00a0₫',
      '- C.Lông 2: 19h00 - 22h00 | 360.000\u00a0₫',
      '- C.Lông 2: 22h00 - 23h00 | 80.000\u00a0₫',
    ];
    expect(parseSummary(t)).toEqual({ date: '2026-10-30', lines: [{ court: 'C.Lông 2', start: '19:00', end: '23:00' }], total: 440000 });
  });
  it('hai sân: mỗi sân một khoảng riêng, kể cả khi các dòng xen kẽ nhau', () => {
    const t = [
      'Ngày: 22/11/2026',
      '- C.Lông 4: 6h00 - 7h00 | 40.000\u00a0₫',
      '- C.Lông 5: 6h30 - 7h00 | 20.000\u00a0₫',
      '- C.Lông 4: 7h00 - 8h00 | 50.000\u00a0₫',
      '- C.Lông 5: 7h00 - 8h00 | 50.000\u00a0₫',
    ];
    expect(parseSummary(t)).toEqual({
      date: '2026-11-22',
      lines: [
        { court: 'C.Lông 4', start: '06:00', end: '08:00' },
        { court: 'C.Lông 5', start: '06:30', end: '08:00' },
      ],
      total: 160000,
    });
  });
  it('các dòng của cùng một sân không liền nhau thì lỗi', () => {
    expect(() => parseSummary([...texts, '- C.Lông 10: 23h30 - 00h00 | 40.000\u00a0₫'])).toThrow();
  });
});

describe('diffSummary', () => {
  const s = parseSummary(texts);
  const intent = { date: '2026-10-30', items: [{ start: '22:00', end: '23:00', court: 10 }] };
  it('khớp', () => expect(diffSummary(s, intent, ['C.Lông 10'])).toBeNull());
  it('lệch sân', () => expect(diffSummary(s, intent, ['C.Lông 3'])).toContain('thiếu'));
  it('lệch giờ', () => expect(diffSummary(s, { ...intent, items: [{ ...intent.items[0], end: '23:30' }] }, ['C.Lông 10'])).toContain('giờ'));

  const two = parseSummary([
    'Ngày: 22/11/2026',
    '- C.Lông 4: 6h00 - 8h00 | 90.000\u00a0₫',
    '- C.Lông 5: 6h30 - 8h00 | 70.000\u00a0₫',
  ]);
  const want = {
    date: '2026-11-22',
    items: [
      { start: '06:00', end: '08:00', court: 4 },
      { start: '06:30', end: '08:00', court: 5 },
    ],
  };
  it('khớp hai sân', () => expect(diffSummary(two, want, ['C.Lông 4', 'C.Lông 5'])).toBeNull());
  it('Alobo chỉ hiện một trong hai sân', () => {
    expect(diffSummary({ ...two, lines: [two.lines[0]] }, want, ['C.Lông 4', 'C.Lông 5'])).toContain('thiếu C.Lông 5');
  });
  it('Alobo hiện thừa sân', () => {
    expect(diffSummary(two, { ...want, items: [want.items[0]] }, ['C.Lông 4'])).toContain('thừa C.Lông 5');
  });
  it('một sân lệch giờ', () => {
    expect(diffSummary(two, { ...want, items: [want.items[0], { ...want.items[1], start: '06:00' }] }, ['C.Lông 4', 'C.Lông 5'])).toContain('C.Lông 5');
  });
});
