import { settle } from './split';
import type { Bill, BillExpense, BillPerson, Debt, Draft, Member } from './types';

const BAD = 'Link chia tiền không hợp lệ';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error(BAD);
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function encodeBill(bill: Bill): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(bill)));
}

const isStr = (x: unknown, min: number, max: number): x is string =>
  typeof x === 'string' && x.length >= min && x.length <= max;
const isInt = (x: unknown, min: number, max: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;

function assertBill(x: unknown): asserts x is Bill {
  const fail = (): never => {
    throw new Error(BAD);
  };
  if (typeof x !== 'object' || x === null) return fail();
  const o = x as Record<string, unknown>;
  if (o.v !== 1) fail();
  if (typeof o.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.d)) fail();
  if (!Array.isArray(o.p) || o.p.length < 1 || o.p.length > 60) fail();
  if (!Array.isArray(o.e) || o.e.length < 1 || o.e.length > 20) fail();
  let sumW = 0;
  for (const p of o.p as unknown[]) {
    if (typeof p !== 'object' || p === null) return fail();
    const q = p as Record<string, unknown>;
    if (!isStr(q.n, 1, 40) || q.n !== q.n.trim()) fail();
    if (typeof q.w !== 'number' || !Number.isFinite(q.w) || q.w < 0 || q.w > 10) fail();
    if (!Number.isInteger((q.w as number) * 2)) fail();
    sumW += q.w as number;
    if (q.g !== undefined && (q.g !== 1 || q.w !== 0)) fail();
    if (q.b !== undefined) {
      const b = q.b;
      if (!Array.isArray(b) || b.length !== 3) return fail();
      if (typeof b[0] !== 'string' || !/^\d{6}$/.test(b[0])) fail();
      if (typeof b[1] !== 'string' || !/^[A-Za-z0-9]{1,19}$/.test(b[1])) fail();
      if (!isStr(b[2], 0, 50)) fail();
    }
  }
  if (!(sumW > 0)) fail();
  const last = (o.p as unknown[]).length - 1;
  for (const e of o.e as unknown[]) {
    if (typeof e !== 'object' || e === null) return fail();
    const q = e as Record<string, unknown>;
    if (!isStr(q.l, 1, 40)) fail();
    if (typeof q.q !== 'number' || !Number.isFinite(q.q) || q.q <= 0 || q.q > 1000) fail();
    if (!isInt(q.u, 1, 100_000_000)) fail();
    if (!isInt(q.by, 0, last)) fail();
    if (q.eq !== undefined && q.eq !== 1) fail();
    if (q.s !== undefined) {
      if (!Array.isArray(q.s) || q.s.length < 1) return fail();
      let prev = -1;
      let w = 0;
      for (const i of q.s as unknown[]) {
        if (!isInt(i, prev + 1, last)) fail();
        prev = i as number;
        w += (o.p as BillPerson[])[prev].w;
      }
      if (!(w > 0)) fail();
    }
  }
  if (o.a !== undefined) {
    if (!Array.isArray(o.a) || o.a.length > 60) fail();
    for (const c of o.a as unknown[]) {
      if (!Array.isArray(c) || c.length !== 4) return fail();
      if (!isInt(c[0], 0, last) || !isInt(c[1], 0, last) || c[0] === c[1]) fail();
      if (!isInt(c[2], 1, 100_000_000)) fail();
      if (typeof c[3] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c[3])) fail();
    }
  }
  if (o.k !== undefined) {
    if (!Array.isArray(o.k) || o.k.length > 60) fail();
    for (const c of o.k as unknown[]) {
      if (!Array.isArray(c) || c.length !== 2) return fail();
      if (!isInt(c[0], 0, last) || !isInt(c[1], 0, last) || c[0] === c[1]) fail();
    }
  }
}

export function decodeBill(s: string): Bill {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(s)));
  } catch {
    throw new Error(BAD);
  }
  assertBill(parsed);
  return parsed;
}

export const billUrl = (base: string, bill: Bill): string => `${base}?b=${encodeBill(bill)}`;

export const deferKey = (fromId: string, toId: string): string => `${fromId}>${toId}`;

/** Member id theo thứ tự `bill.p`: người được tick (theo roster), rồi người ứng khoản chi hợp lệ chưa có trong danh sách. */
export function participantIds(roster: Member[], draft: Draft): string[] {
  const byId = new Map(roster.map((m) => [m.id, m]));
  const payerIds = new Set(
    draft.expenses.filter((x) => x.qty > 0 && x.unitPrice > 0 && byId.has(x.payerId)).map((x) => x.payerId),
  );
  const ids: string[] = roster.filter((m) => draft.weights[m.id] !== undefined).map((m) => m.id);
  for (const m of roster) if (payerIds.has(m.id) && !ids.includes(m.id)) ids.push(m.id);
  return ids;
}

/** Các khoản nợ mà cả hai người đều có trong bill. */
export function appliedDebts(roster: Member[], draft: Draft, debts: Debt[]): Debt[] {
  const ids = new Set(participantIds(roster, draft));
  return debts.filter((d) => d.from !== d.to && ids.has(d.from) && ids.has(d.to));
}

export function draftToBill(roster: Member[], draft: Draft, debts: Debt[]): Bill {
  const byId = new Map(roster.map((m) => [m.id, m]));
  const valid = draft.expenses.filter((x) => x.qty > 0 && x.unitPrice > 0 && byId.has(x.payerId));
  const payerIds = new Set(valid.map((x) => x.payerId));
  const ids = participantIds(roster, draft);
  const applied = appliedDebts(roster, draft, debts);
  const receivers = new Set(applied.map((d) => d.to));

  const p: BillPerson[] = ids.map((id) => {
    const m = byId.get(id)!;
    const person: BillPerson = { n: m.name.trim().slice(0, 40), w: draft.weights[id] ?? 0 };
    if (draft.weights[id] === 0) person.g = 1;
    if ((payerIds.has(id) || receivers.has(id)) && m.bank) {
      person.b = [m.bank.bin, m.bank.accountNo, m.bank.accountName];
    }
    return person;
  });

  const players = ids.filter((id) => (draft.weights[id] ?? 0) > 0);
  const e = valid.map((x) => {
    const exp: BillExpense = {
      l: x.label.trim().slice(0, 40) || 'Khoản khác',
      q: x.qty,
      u: x.unitPrice,
      by: ids.indexOf(x.payerId),
    };
    if (x.even) exp.eq = 1;
    if (x.sharers) {
      const chosen = new Set(x.sharers.filter((id) => players.includes(id)));
      if (chosen.size < players.length) exp.s = ids.flatMap((id, i) => (chosen.has(id) ? [i] : []));
    }
    return exp;
  });
  const bill: Bill = { v: 1, d: draft.date, p, e };
  if (applied.length > 0) {
    bill.a = applied.map((d) => [ids.indexOf(d.from), ids.indexOf(d.to), d.amount, d.date]);
  }
  // findHub cần bill.e[0].
  if (draft.defer.length > 0 && e.length > 0) {
    const k = settle(bill)
      .transfers.filter((t) => draft.defer.includes(deferKey(ids[t.from], ids[t.to])))
      .map((t): [number, number] => [t.from, t.to]);
    if (k.length > 0) bill.k = k;
  }
  return bill;
}

export function validateDraft(roster: Member[], draft: Draft, debts: Debt[]): string[] {
  const errors: string[] = [];
  const priced = draft.expenses.filter((x) => x.qty > 0 && x.unitPrice > 0);
  if (priced.length === 0) errors.push('Chưa có khoản chi nào');
  for (const x of priced) {
    if (!x.payerId || !roster.some((m) => m.id === x.payerId)) {
      errors.push(`Khoản "${x.label.trim() || 'Khoản khác'}" chưa chọn người trả`);
    }
  }
  if (!roster.some((m) => draft.weights[m.id] !== undefined)) errors.push('Chưa chọn người đi');
  else if (!roster.some((m) => (draft.weights[m.id] ?? 0) > 0)) errors.push('Cần ít nhất một người có suất lớn hơn 0');
  else {
    const players = new Set(roster.filter((m) => (draft.weights[m.id] ?? 0) > 0).map((m) => m.id));
    for (const x of priced) {
      if (x.sharers && !x.sharers.some((id) => players.has(id))) {
        errors.push(`Khoản "${x.label.trim() || 'Khoản khác'}" chưa chọn người chia`);
      }
    }
  }
  if (errors.length > 0) return errors;

  const bill = draftToBill(roster, draft, debts);
  const s = settle(bill);
  const missing = new Set<number>();
  for (const t of s.transfers) if (!bill.p[t.to].b) missing.add(t.to);
  for (const i of [...missing].sort((x, y) => x - y)) {
    errors.push(`${bill.p[i].n} cần nhận tiền nhưng chưa có thông tin ngân hàng`);
  }
  return errors;
}
