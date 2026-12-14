import { HttpError } from '../errors.js';
import type { BookingIntent } from '../intent.js';

/** Một sân trên trang tóm tắt, đã gộp các dòng theo khung giá thành một khoảng liền. */
export interface SummaryLine {
  court: string; // "C.Lông 4"
  start: string;
  end: string;
}

export interface Summary {
  date: string; // YYYY-MM-DD
  /** Theo thứ tự sân xuất hiện trên trang. */
  lines: SummaryLine[];
  total: number;
}

const fail = () => new HttpError('Không đọc được tóm tắt từ Alobo', 502);
const DATE_RE = /^Ngày: (\d{2})\/(\d{2})\/(\d{4})$/;
// Alobo dùng NBSP trước "₫" nên khớp bằng \s, không dùng dấu cách thường. Giờ sáng không có số 0 đầu ("6h00").
const LINE_RE = /^- (.+): (\d{1,2})h(\d{2}) - (\d{1,2})h(\d{2}) \| ([\d.]+)\s₫$/;

const hhmm = (h: string, m: string) => `${h.padStart(2, '0')}:${m}`;

export function parseSummary(texts: string[]): Summary {
  let date: string | null = null;
  for (const t of texts) {
    const m = DATE_RE.exec(t);
    if (m) {
      date = `${m[3]}-${m[2]}-${m[1]}`;
      break;
    }
  }
  const lines = texts
    .map((t) => LINE_RE.exec(t))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({
      court: m[1],
      start: hhmm(m[2], m[3]),
      end: Number(m[4]) === 0 && m[5] === '00' ? '24:00' : hhmm(m[4], m[5]),
      price: Number(m[6].replace(/\./g, '')),
    }));
  // Khách có dòng "Số tiền cần thanh toán"; trang của tài khoản đã đăng nhập không có nên cộng giá các dòng.
  const totalM = /Số tiền cần thanh toán\s+([\d.]+)\s₫/.exec(texts.join('\n'));
  if (!date || lines.length === 0) throw fail();

  // Alobo tách mỗi sân thành nhiều dòng theo khung giá: các dòng của cùng một sân phải nối liền nhau.
  // Các sân có thể xen kẽ nhau nên gom theo tên sân (giữ thứ tự xuất hiện đầu tiên).
  const byCourt = new Map<string, SummaryLine>();
  for (const l of lines) {
    const cur = byCourt.get(l.court);
    if (!cur) byCourt.set(l.court, { court: l.court, start: l.start, end: l.end });
    else if (l.start === cur.end) cur.end = l.end;
    else throw fail();
  }
  return {
    date,
    lines: [...byCourt.values()],
    total: totalM ? Number(totalM[1].replace(/\./g, '')) : lines.reduce((sum, l) => sum + l.price, 0),
  };
}

const dmy = (d: string) => d.split('-').reverse().join('/');

const range = (l: { start: string; end: string }) => `${l.start}–${l.end}`;

/**
 * Mô tả điểm lệch đầu tiên so với yêu cầu, `null` nếu khớp. `expected[i]` là sân (nhãn "C.Lông N") đã chọn cho `intent.items[i]`.
 * Alobo phải hiện đúng các sân đó, mỗi sân đúng khung giờ, không thừa sân nào.
 */
export function diffSummary(s: Summary, intent: BookingIntent, expected: string[]): string | null {
  if (s.date !== intent.date) return `ngày (${dmy(s.date)})`;
  for (let i = 0; i < intent.items.length; i++) {
    const want = intent.items[i];
    const got = s.lines.find((l) => l.court === expected[i]);
    if (!got) return `thiếu ${expected[i]}`;
    if (got.start !== want.start || got.end !== want.end) return `giờ ${got.court} (${range(got)}, yêu cầu ${range(want)})`;
  }
  const extra = s.lines.find((l) => !expected.includes(l.court));
  if (extra) return `thừa ${extra.court}`;
  return null;
}
