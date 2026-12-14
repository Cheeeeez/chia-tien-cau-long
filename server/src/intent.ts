import { HttpError } from './errors.js';

/** Một sân + một khung giờ trong lượt đặt. */
export interface BookingItem {
  start: string; // HH:MM
  end: string; // HH:MM
  court: number | null;
}

/** Số sân tối đa trong một lượt đặt (một đơn Alobo). */
export const MAX_ITEMS = 4;

export interface BookingIntent {
  date: string; // YYYY-MM-DD
  items: BookingItem[]; // 1–MAX_ITEMS mục, cùng ngày, mỗi sân tối đa một mục
}

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

/** Ngày hiện tại (YYYY-MM-DD) theo giờ Việt Nam. */
export function vnToday(now = new Date()): string {
  return fmt.format(now);
}

const bad = (msg: string) => new HttpError(msg, 400);

function minutes(hhmm: unknown, label: string): number {
  const m = typeof hhmm === 'string' ? /^(\d{2}):(\d{2})$/.exec(hhmm) : null;
  if (!m) throw bad(`Giờ ${label} không hợp lệ`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min !== 0 && min !== 30) throw bad(`Giờ ${label} phải tròn giờ hoặc rưỡi`);
  if (h > 24 || (h === 24 && min !== 0)) throw bad(`Giờ ${label} không hợp lệ`);
  return h * 60 + min;
}

/** Khung giờ Alobo gộp thành một ô duy nhất trên bảng chọn (phút từ 00:00): 18:00–20:00. */
const FIXED_BLOCK = { start: 1080, end: 1200 };

/** Khung [s, e) chạm vào khung gộp thì phải phủ trọn nó, không được cắt ngang. */
function cutsFixedBlock(s: number, e: number): boolean {
  return s < FIXED_BLOCK.end && e > FIXED_BLOCK.start && (s > FIXED_BLOCK.start || e < FIXED_BLOCK.end);
}

/** Ngày YYYY-MM-DD có thật và không trước `today`; trả lại chính chuỗi đó. */
export function validateDate(raw: unknown, today: string): string {
  const dm = typeof raw === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
  if (!dm) throw bad('Ngày không hợp lệ');
  const d = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
  if (d.getUTCFullYear() !== +dm[1] || d.getUTCMonth() !== +dm[2] - 1 || d.getUTCDate() !== +dm[3]) {
    throw bad('Ngày không hợp lệ');
  }
  if ((raw as string) < today) throw bad('Ngày đã qua');
  return raw as string;
}

/** Kiểm một khung giờ [start, end): trong 05:00–24:00, tròn 30 phút, không cắt ngang ca 18:00–20:00. Trả lại đúng hai chuỗi đó. */
export function validateSlot(rawStart: unknown, rawEnd: unknown): { start: string; end: string } {
  const s = minutes(rawStart, 'bắt đầu');
  const e = minutes(rawEnd, 'kết thúc');
  if (s < 300 || s >= e || e > 1440) throw bad('Khung giờ phải nằm trong 05:00–24:00 và giờ bắt đầu trước giờ kết thúc');
  if (cutsFixedBlock(s, e)) {
    throw bad('Khung 18:00–20:00 là một ca cố định, không đặt lẻ một phần được: hãy đặt trọn 18:00–20:00 (hoặc trùm cả khung này)');
  }
  return { start: rawStart as string, end: rawEnd as string };
}

function validateCourt(court: unknown): number | null {
  const c = court ?? null;
  if (c !== null && !(typeof c === 'number' && Number.isInteger(c) && c >= 1 && c <= 10)) throw bad('Sân phải từ 1 đến 10');
  return c;
}

/**
 * Nhận dạng mới `{ date, items: [{ start, end, court }] }` hoặc dạng cũ một sân `{ date, start, end, court }` (thành một mục).
 * Tối đa MAX_ITEMS mục và mỗi sân chỉ xuất hiện một lần (nhiều mục `court: null` thì được).
 */
export function validateIntent(raw: unknown, today: string): BookingIntent {
  if (!raw || typeof raw !== 'object') throw bad('Yêu cầu đặt sân không hợp lệ');
  const r = raw as Record<string, unknown>;

  const date = validateDate(r.date, today);

  const rawItems = Array.isArray(r.items) ? (r.items as unknown[]) : [{ start: r.start, end: r.end, court: r.court }];
  if (rawItems.length < 1) throw bad('Chưa có sân nào để đặt');
  if (rawItems.length > MAX_ITEMS) throw bad(`Mỗi lượt đặt tối đa ${MAX_ITEMS} sân`);

  const items: BookingItem[] = rawItems.map((it) => {
    if (!it || typeof it !== 'object') throw bad('Yêu cầu đặt sân không hợp lệ');
    const o = it as Record<string, unknown>;
    return { ...validateSlot(o.start, o.end), court: validateCourt(o.court) };
  });
  const used = new Set<number>();
  for (const { court } of items) {
    if (court === null) continue;
    if (used.has(court)) throw bad(`Sân ${court} xuất hiện hai lần: mỗi sân chỉ đặt một khung giờ mỗi lượt`);
    used.add(court);
  }
  return { date, items };
}

/** Về dạng 9 chữ số không có số 0 đầu (Alobo tự thêm). */
export function normalizePhone(input: string): string {
  let p = input.replace(/[\s.\-]/g, '');
  if (p.startsWith('+84')) p = p.slice(3);
  else if (p.startsWith('84') && p.length === 11) p = p.slice(2);
  else if (p.startsWith('0')) p = p.slice(1);
  if (!/^[35789]\d{8}$/.test(p)) throw bad('Số điện thoại không hợp lệ');
  return p;
}

export function validateName(input: unknown): string {
  const n = typeof input === 'string' ? input.trim() : '';
  if (n.length < 1 || n.length > 50) throw bad('Tên không hợp lệ');
  return n;
}
