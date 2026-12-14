import { useEffect, useRef, useState } from 'preact/hooks';
import {
  BOOKING_API_URL,
  BookingError,
  MAX_ITEMS,
  cancelBooking,
  checkAvailability,
  checkSession,
  confirmBooking,
  deleteAccount,
  payBooking,
  prepareBooking,
  itemsError,
  parseWatchLink,
  signIn,
  signOut,
  toMinutes,
  toPaymentImage,
  type Auth,
  type Availability as AvailabilityResult,
  type BookingForm,
  type BookingItem,
  type BookingRequest,
  type Confirmed,
  type Paid,
  type Prepared,
} from '../lib/booking';
import { formatVnd } from '../lib/money';
import { COURT_OWNER_BANK, courtTransferNote } from '../lib/courtPay';
import { loadBookingFlow, loadBookingSettings, loadDraft, loadRoster, loadSelf, saveBookingFlow, saveBookingSettings, saveDraft } from '../lib/storage';
import { addCourtFee } from '../lib/draft';
import { formatDate } from '../lib/text';
import { findBank } from '../lib/vietqr';
import { ShotViewer } from './ShotViewer';
import { BankTransfer } from './BankTransfer';
import { Availability } from './Availability';
import { Watches } from './Watches';

type Phase = 'idle' | 'preparing' | 'prepared' | 'confirming' | 'done' | 'paying' | 'paid';

const p2 = (n: number) => String(n).padStart(2, '0');

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/** Các mốc giờ cách nhau 30 phút trong [from, to] (phút từ 00:00), dạng HH:MM. */
function slots(from: number, to: number): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m += 30) out.push(`${p2(Math.floor(m / 60))}:${p2(m % 60)}`);
  return out;
}

const START_SLOTS = slots(300, 1410);
const END_SLOTS = slots(330, 1440);
const COURTS = Array.from({ length: 10 }, (_, i) => i + 1);

const DONE_MESSAGE: Record<Confirmed['status'], string> = {
  submitted: 'Đã gửi đơn đặt sân. Làm theo hướng dẫn thanh toán trong ảnh.',
  rejected: 'Alobo từ chối đơn. Xem ảnh để biết lý do.',
  unknown: 'Chưa chắc đơn đã được tạo. Kiểm tra lại trên datlich.alobo.vn bằng số điện thoại đã nhập.',
};

export function Booking({ baseUrl }: { baseUrl: string }) {
  const [settings, setSettings] = useState(loadBookingSettings);
  // Khôi phục tiến trình dở dang (vd. quay lại từ app ngân hàng làm trang tải lại).
  const [restored] = useState(loadBookingFlow);
  // Mở từ thông báo theo dõi sân (?dat-san&dat=&tu=&den=): điền sẵn khung giờ đó, trừ khi đang dở một lượt đặt.
  const [link] = useState(() => (restored ? null : parseWatchLink(location.search, today())));
  const [mode, setMode] = useState<'command' | 'form'>(restored?.mode ?? (link ? 'form' : 'command'));
  const [command, setCommand] = useState(restored?.command ?? '');
  const [form, setForm] = useState<BookingForm>(
    restored?.form ??
      (link
        ? { date: link.date, items: [{ start: link.start, end: link.end, court: null }] }
        : { date: today(), items: [{ start: '18:00', end: '20:00', court: null }] }),
  );
  const [phase, setPhase] = useState<Phase>(restored?.phase ?? 'idle');
  const [error, setError] = useState<BookingError | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(restored?.prepared ?? null);
  const [done, setDone] = useState<Confirmed | null>(restored?.done ?? null);
  const [file, setFile] = useState<File | null>(null);
  const [paid, setPaid] = useState<Paid | null>(restored?.paid ?? null);
  const [now, setNow] = useState(Date.now());
  const [password, setPassword] = useState(''); // không lưu vào localStorage
  const [showCode, setShowCode] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [loginError, setLoginError] = useState<BookingError | null>(null);
  const [feeAdded, setFeeAdded] = useState(restored?.feeAdded ?? false);
  const [checking, setChecking] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResult | null>(null);
  const prepareButton = useRef<HTMLButtonElement>(null);
  const [self] = useState(() => {
    const id = loadSelf();
    return id === null ? null : (loadRoster().find((m) => m.id === id) ?? null);
  });

  const { session, who } = settings;
  // Chế độ khách không gửi mã thiết bị dù máy này đã đăng nhập Alobo trước đó.
  const auth: Auth = who === 'account' ? settings : { code: settings.code, session: '' };
  useEffect(() => saveBookingSettings(settings), [settings]);

  // Lưu tiến trình ở các pha ổn định; pha đang chạy quy về pha trước, idle thì xoá.
  useEffect(() => {
    const stable = phase === 'confirming' ? 'prepared' : phase === 'paying' ? 'done' : phase;
    if (!prepared || (stable !== 'prepared' && stable !== 'done' && stable !== 'paid')) {
      if (phase === 'idle') saveBookingFlow(null);
      return;
    }
    saveBookingFlow({ phase: stable, prepared, done, paid, feeAdded, mode, command, form, savedAt: Date.now() });
  }, [phase, prepared, done, paid, feeAdded]);

  // Đếm ngược thời gian giữ chỗ khi đang chờ ảnh chuyển khoản.
  useEffect(() => {
    if (phase !== 'done' && phase !== 'paying') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // Mã thiết bị đã lưu có thể đã bị thu hồi (xoá tài khoản, đổi mật khẩu Alobo...): hỏi máy chủ khi mở màn.
  useEffect(() => {
    if (who !== 'account' || !session) return;
    checkSession(settings).catch((e) => {
      if (e instanceof BookingError && (e.status === 401 || e.status === 403)) dropLogin(e.status);
    });
  }, []);

  const busy = phase === 'preparing' || phase === 'confirming' || phase === 'paying';
  const hasCode = settings.code.trim() !== '';
  const identified = who === 'guest' ? settings.name.trim() !== '' && settings.phone.trim() !== '' : session !== '';
  const timeError = mode === 'form' ? itemsError(form.items) : null;
  // Availability và theo dõi sân trống chỉ xem khung giờ của sân đầu.
  const first = form.items[0];
  const ready = hasCode && identified && !timeError && (mode === 'form' || command.trim() !== '');
  // Xem sân trống chỉ đọc nên không cần tên/SĐT hay đăng nhập, chỉ cần mã truy cập.
  const canCheck = hasCode && !busy && !checking && !timeError && (mode === 'form' ? form.date !== '' : command.trim() !== '');
  // Kết quả của ngày khác (người dùng đã đổi ngày) thì ẩn; đổi giờ cùng ngày thì lọc lại tại chỗ.
  const shownAvailability = availability && mode === 'form' && availability.date === form.date ? availability : null;
  // Chỉ theo dõi được khi đã xem sân trống của đúng ngày đang chọn và khung giờ hợp lệ.
  const watchCandidate =
    shownAvailability && !timeError && toMinutes(first.end) > toMinutes(first.start)
      ? { date: form.date, start: first.start, end: first.end }
      : null;

  // Tự xem sân trống khi mở từ thông báo, rồi bỏ tham số khỏi URL để tải lại trang không lặp lại.
  useEffect(() => {
    if (!link) return;
    history.replaceState(null, '', `${location.pathname}?dat-san`);
    if (canCheck) void check();
  }, []);

  const toError = (e: unknown) => (e instanceof BookingError ? e : new BookingError('Lỗi không xác định'));

  /** Bỏ đăng nhập hiện tại; 403 nghĩa là mã truy cập sai (quản trị viên đã đổi) nên xoá luôn để nhập lại. */
  function dropLogin(status?: number) {
    setSettings((s) => ({ ...s, session: '', code: status === 403 ? '' : s.code }));
  }

  /** Lỗi 401/403 giữa chừng nghĩa là mã thiết bị hoặc mã truy cập không còn hiệu lực: quay về màn đăng nhập. */
  function failure(e: unknown): BookingError {
    const err = toError(e);
    if (err.status === 401 || err.status === 403) {
      dropLogin(err.status);
      setLoginError(err);
    }
    return err;
  }

  async function login() {
    setLoginError(null);
    setSigningIn(true);
    try {
      const r = await signIn(settings.code.trim(), settings.phone, password);
      setSettings({ ...settings, phone: r.phone, session: r.session });
      setPassword('');
    } catch (e) {
      setLoginError(toError(e));
    } finally {
      setSigningIn(false);
    }
  }

  async function logout(forget: boolean) {
    try {
      await (forget ? deleteAccount(settings) : signOut(settings));
    } catch (e) {
      setLoginError(toError(e));
    }
    dropLogin();
    setPrepared(null);
    setPhase('idle');
  }

  async function prepare() {
    const req: BookingRequest = mode === 'command' ? { command: command.trim() } : form;
    setError(null);
    setPhase('preparing');
    try {
      setPrepared(await prepareBooking(auth, req, who === 'guest' ? { name: settings.name.trim(), phone: settings.phone } : undefined));
      setPhase('prepared');
    } catch (e) {
      setError(failure(e));
      setPhase('idle');
    }
  }

  /** Chỉ đọc bảng lịch Alobo. Gõ câu lệnh thì máy chủ hiểu ngày + khung giờ, ta chuyển sang "Chọn tay" và điền sẵn form. */
  async function check() {
    setError(null);
    setChecking(true);
    try {
      const r = await checkAvailability(auth, mode === 'command' ? { command: command.trim() } : { date: form.date });
      setAvailability(r);
      if (r.query) {
        setForm({ date: r.query.date, items: r.query.items });
        setMode('form');
      }
    } catch (e) {
      setError(failure(e));
    } finally {
      setChecking(false);
    }
  }

  function setItem(i: number, patch: Partial<BookingItem>) {
    setForm((f) => ({ ...f, items: f.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }));
  }

  /**
   * Điền sẵn form theo sân trống được chọn rồi đưa người dùng tới nút chuẩn bị; không tự đặt.
   * Chọn thêm sân thứ hai, thứ ba… thì thêm hàng: sân đã có trong form thì chỉ đổi giờ, hàng nào chưa chọn sân thì điền vào đó.
   */
  function pickCourt(court: number, start: string, end: string) {
    if (!availability) return;
    const entry: BookingItem = { start, end, court };
    const items = mode === 'form' && availability.date === form.date ? form.items : [];
    const at = items.findIndex((it) => it.court === court);
    const empty = items.findIndex((it) => it.court === null);
    let next: BookingItem[];
    if (at >= 0) next = items.map((it, j) => (j === at ? entry : it));
    else if (empty >= 0) next = items.map((it, j) => (j === empty ? entry : it));
    else if (items.length < MAX_ITEMS) next = [...items, entry];
    else next = [...items.slice(0, -1), entry];
    setMode('form');
    setForm({ date: availability.date, items: next });
    setTimeout(() => prepareButton.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  async function confirm() {
    if (!prepared) return;
    setError(null);
    setPhase('confirming');
    try {
      setDone(await confirmBooking(auth, prepared.id));
      setPhase('done');
    } catch (e) {
      setError(failure(e));
      setPrepared(null); // phiên phía server đã đóng
      setPhase('idle');
    }
  }

  function cancel() {
    if (prepared) void cancelBooking(auth, prepared.id);
    setPrepared(null);
    setPhase('idle');
  }

  async function pay() {
    if (!prepared || !file) return;
    setError(null);
    setPhase('paying');
    try {
      const image = await toPaymentImage(file);
      setPaid(await payBooking(auth, prepared.id, image));
      setPhase('paid');
    } catch (e) {
      setError(failure(e));
      setPhase('done'); // máy chủ giữ phiên đến hết thời gian giữ chỗ nên còn thử lại được
    }
  }

  /** Thêm khoản "Tiền sân" vào bảng chia tiền đã lưu; người ứng là "Bản thân" nếu đã tích. */
  function addFee() {
    if (!prepared) return;
    const amount = done?.payment?.amount ?? prepared.summary.total;
    saveDraft(addCourtFee(loadDraft(), { amount, date: prepared.summary.date, payerId: self?.id ?? '' }));
    setFeeAdded(true);
  }

  /** Thoát màn kết quả: đóng phiên còn mở ở máy chủ (đơn chưa chuyển khoản sẽ tự nhả chỗ khi hết hạn giữ chỗ). */
  function reset() {
    if (prepared) void cancelBooking(auth, prepared.id);
    setPrepared(null);
    setDone(null);
    setPaid(null);
    setFile(null);
    setPhase('idle');
    setFeeAdded(false);
  }

  const s = prepared?.summary;
  const expires = prepared ? new Date(prepared.expiresAt) : null;
  const secondsLeft = done?.expiresAt ? Math.max(0, Math.round((done.expiresAt - now) / 1000)) : 0;
  const feeAmount = done?.payment?.amount ?? s?.total ?? 0;
  const feeAction = feeAdded ? (
    <a class="btn primary" href={baseUrl}>Mở bảng chia tiền</a>
  ) : (
    <button type="button" class="primary" onClick={addFee}>Thêm “Tiền sân” {formatVnd(feeAmount)} vào bảng chia tiền</button>
  );
  const feeHint = (
    <p class="hint" role="status">
      {feeAdded
        ? `Đã thêm “Tiền sân” ${formatVnd(feeAmount)} vào bảng chia tiền ngày ${s ? formatDate(s.date) : ''}.`
        : self
          ? `Người ứng: ${self.name}.`
          : 'Chưa tích “Bản thân” ở mục Thành viên nên khoản này chưa có người ứng.'}
    </p>
  );

  return (
    <main>
      <h1>🗓 Đặt sân Quốc Học – Từ Sơn</h1>
      <a href={baseUrl}>← Chia tiền</a>

      {!BOOKING_API_URL ? (
        <p class="error">Chưa cấu hình máy chủ đặt sân (VITE_BOOKING_API_URL).</p>
      ) : (
        <section>
          <h2>Người đặt</h2>
          <label class="field">
            <span>Mã truy cập</span>
            <div class="reveal">
              <input
                type={showCode ? 'text' : 'password'}
                autocomplete="off"
                autocapitalize="off"
                spellcheck={false}
                value={settings.code}
                onInput={(e) => setSettings({ ...settings, code: (e.target as HTMLInputElement).value })}
              />
              <button type="button" aria-pressed={showCode} aria-label={showCode ? 'Ẩn mã truy cập' : 'Hiện mã truy cập'} onClick={() => setShowCode((v) => !v)}>
                {showCode ? 'Ẩn' : 'Hiện'}
              </button>
            </div>
          </label>
          <div class="segmented">
            <button type="button" class={who === 'guest' ? 'primary' : ''} disabled={busy} onClick={() => setSettings({ ...settings, who: 'guest' })}>
              Không cần tài khoản
            </button>
            <button type="button" class={who === 'account' ? 'primary' : ''} disabled={busy} onClick={() => setSettings({ ...settings, who: 'account' })}>
              Đăng nhập Alobo
            </button>
          </div>
          {who === 'guest' ? (
            <>
              <label class="field">
                <span>Tên</span>
                <input type="text" value={settings.name} onInput={(e) => setSettings({ ...settings, name: (e.target as HTMLInputElement).value })} />
              </label>
              <label class="field">
                <span>Số điện thoại</span>
                <input type="tel" value={settings.phone} onInput={(e) => setSettings({ ...settings, phone: (e.target as HTMLInputElement).value })} />
              </label>
              <p class="hint">Số điện thoại đã có tài khoản Alobo thì Alobo từ chối đặt không đăng nhập; khi đó hãy chọn "Đăng nhập Alobo".</p>
            </>
          ) : !session ? (
            <>
              <p class="hint">
                Dùng số điện thoại và mật khẩu tài khoản Alobo của bạn. Mật khẩu chỉ gửi tới máy chủ đặt sân và lưu mã hoá ở đó để tự đăng nhập
                lại, không lưu trên máy này.
              </p>
              <label class="field">
                <span>Số điện thoại</span>
                <input type="tel" value={settings.phone} onInput={(e) => setSettings({ ...settings, phone: (e.target as HTMLInputElement).value })} />
              </label>
              <label class="field">
                <span>Mật khẩu Alobo</span>
                <input type="password" autocomplete="off" value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} />
              </label>
              <button type="button" class="primary" disabled={signingIn || !hasCode || password === '' || settings.phone.trim() === ''} onClick={login}>
                Đăng nhập
              </button>
              {signingIn && <p class="hint">Agent đang đăng nhập Alobo, mất khoảng 30 giây…</p>}
            </>
          ) : (
            <>
              <p class="hint">Đã đăng nhập Alobo bằng số {settings.phone}. Tên và số điện thoại của đơn lấy từ tài khoản này.</p>
              <div class="row-actions wrap">
                <button type="button" class="neutral" disabled={busy} onClick={() => logout(false)}>
                  Đăng xuất
                </button>
                <button type="button" class="neutral" disabled={busy} onClick={() => logout(true)}>
                  Xoá mật khẩu đã lưu
                </button>
              </div>
            </>
          )}
          {loginError && (
            <>
              <p class="error">{loginError.message}</p>
              {loginError.screenshot && <ShotViewer src={loginError.screenshot} alt="Màn hình Alobo lúc đăng nhập lỗi" />}
            </>
          )}
        </section>
      )}

      {BOOKING_API_URL && (who === 'guest' || session) && (
        <>
      <section>
        <h2>Yêu cầu</h2>
        <div class="segmented">
          <button type="button" class={mode === 'command' ? 'primary' : ''} onClick={() => setMode('command')}>
            Gõ câu lệnh
          </button>
          <button type="button" class={mode === 'form' ? 'primary' : ''} onClick={() => setMode('form')}>
            Chọn tay
          </button>
        </div>
        {mode === 'command' ? (
          <label class="field">
            <textarea
              maxLength={200}
              value={command}
              placeholder="VD: mai 18h-20h, sân nào cũng được. Nhiều sân: chủ nhật sân 4 6-8h và sân 5 6h30-8h"
              onInput={(e) => setCommand((e.target as HTMLTextAreaElement).value)}
            />
          </label>
        ) : (
          <>
            <label class="field">
              <span>Ngày</span>
              <input
                type="date"
                value={form.date}
                min={today()}
                onInput={(e) => setForm({ ...form, date: (e.target as HTMLInputElement).value })}
              />
            </label>
            {form.items.map((it, i) => (
              <div class="card" key={i}>
                {form.items.length > 1 && (
                  <div class="row-actions">
                    <strong>Sân {i + 1}</strong>
                    <button type="button" class="neutral" aria-label={`Xoá sân ${i + 1}`} onClick={() => setForm({ ...form, items: form.items.filter((_, j) => j !== i) })}>
                      Xoá
                    </button>
                  </div>
                )}
                <div class="grid2">
                  <label class="field">
                    <span>Bắt đầu</span>
                    <select value={it.start} onChange={(e) => setItem(i, { start: (e.target as HTMLSelectElement).value })}>
                      {START_SLOTS.map((t) => (
                        <option value={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <label class="field">
                    <span>Kết thúc</span>
                    <select value={it.end} onChange={(e) => setItem(i, { end: (e.target as HTMLSelectElement).value })}>
                      {END_SLOTS.map((t) => (
                        <option value={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label class="field">
                  <span>Sân</span>
                  <select
                    value={it.court === null ? '' : String(it.court)}
                    onChange={(e) => {
                      const v = (e.target as HTMLSelectElement).value;
                      setItem(i, { court: v === '' ? null : Number(v) });
                    }}
                  >
                    <option value="">Sân bất kỳ (ưu tiên 4–9, rồi 3, 2, 1)</option>
                    {COURTS.map((c) => (
                      <option value={String(c)}>C.Lông {c}</option>
                    ))}
                  </select>
                </label>
              </div>
            ))}
            {timeError && <p class="error">{timeError}</p>}
            {form.items.length < MAX_ITEMS && (
              <button
                type="button"
                class="neutral"
                onClick={() => setForm({ ...form, items: [...form.items, { start: first.start, end: first.end, court: null }] })}
              >
                + Thêm sân (đặt chung một đơn)
              </button>
            )}
          </>
        )}
      </section>

      {(phase === 'idle' || phase === 'preparing') && (
        <>
          <div class="stack-actions">
            <button type="button" disabled={!canCheck} onClick={check}>
              Kiểm tra sân trống
            </button>
            <button type="button" class="primary" ref={prepareButton} disabled={busy || checking || !ready} onClick={prepare}>
              Đặt sân
            </button>
          </div>
          {checking && <p class="hint">Agent đang đọc bảng lịch Alobo, mất khoảng 30 giây…</p>}
          {phase === 'preparing' && <p class="hint">Agent đang thao tác trên Alobo, mất khoảng 30 giây…</p>}
        </>
      )}

      {error && (
        <>
          <p class="error">{error.message}</p>
          {error.screenshot && <ShotViewer src={error.screenshot} alt="Màn hình Alobo lúc xảy ra lỗi" />}
        </>
      )}

      {phase === 'idle' && shownAvailability && (
        <Availability
          result={shownAvailability}
          start={first.start}
          end={first.end}
          onPick={pickCourt}
          onPickSlot={(start, end) => setItem(0, { start, end })}
        />
      )}

      {phase === 'idle' && hasCode && <Watches auth={auth} candidate={watchCandidate} />}

      {(phase === 'prepared' || phase === 'confirming') && prepared && s && expires && (
        <div class="card">
          <p>
            Ngày {s.date.split('-').reverse().join('/')} · {formatVnd(s.total)}
          </p>
          <ul>
            {s.lines.map((l) => (
              <li>
                {l.court} · {l.start}–{l.end}
              </li>
            ))}
          </ul>
          {prepared.screenshot && <ShotViewer src={prepared.screenshot} alt="Trang xác nhận trên Alobo" />}
          <p class="hint">
            Kiểm tra tên và số điện thoại trong ảnh. Hết hạn lúc {p2(expires.getHours())}:{p2(expires.getMinutes())}.
          </p>
          <div class="row-actions">
            <button type="button" class="primary" disabled={phase === 'confirming'} onClick={confirm}>
              Xác nhận đặt
            </button>
            <button type="button" class="neutral" disabled={phase === 'confirming'} onClick={cancel}>
              Huỷ
            </button>
          </div>
          {phase === 'confirming' && <p class="hint">Đang gửi đơn lên Alobo…</p>}
        </div>
      )}

      {(phase === 'done' || phase === 'paying') && done && (
        <div class="card">
          {done.payment ? (
            <p>
              Đã tạo đơn {done.payment.orderId ?? ''}. Chuyển khoản {done.payment.amount === null ? '' : formatVnd(done.payment.amount)} theo mã
              QR {done.payment.amount !== null || done.payment.qr ? 'bên dưới' : 'trong ảnh'}, rồi chọn ảnh chuyển khoản và gửi lên.
            </p>
          ) : (
            <p>
              {done.status === 'rejected' && done.texts.some((t) => t.includes('đã có tài khoản'))
                ? 'Số điện thoại này đã có tài khoản Alobo nên không đặt được khi không đăng nhập. Hãy chọn "Đăng nhập Alobo" rồi đặt lại.'
                : DONE_MESSAGE[done.status]}
            </p>
          )}
          {done.payment && done.payment.amount !== null ? (
            <div class="card">
              <p>
                Chuyển <strong>{formatVnd(done.payment.amount)}</strong> cho <strong>{COURT_OWNER_BANK.accountName}</strong>
              </p>
              <p class="muted">
                {findBank(COURT_OWNER_BANK.bin)?.shortName} • {COURT_OWNER_BANK.accountNo} • {COURT_OWNER_BANK.accountName}
              </p>
              <BankTransfer
                bank={COURT_OWNER_BANK}
                amount={done.payment.amount}
                note={courtTransferNote(done.payment.orderId, who === 'guest' ? settings.name : settings.phone)}
                baseUrl={`${baseUrl}?dat-san`}
                qrSrc={done.payment.qr ?? undefined}
              />
            </div>
          ) : (
            done.payment?.qr && <img class="qr" src={done.payment.qr} width="270" alt="Mã QR thanh toán đơn Alobo" />
          )}
          {done.screenshot && <ShotViewer src={done.screenshot} alt="Kết quả trên Alobo" />}
          {done.payment ? (
            <>
              <p class="hint">
                {secondsLeft > 0
                  ? `Alobo còn giữ chỗ ${p2(Math.floor(secondsLeft / 60))}:${p2(secondsLeft % 60)}. Hết giờ mà chưa gửi ảnh thì đơn bị nhả.`
                  : 'Đã hết thời gian giữ chỗ, đơn có thể đã bị nhả.'}
              </p>
              <label class="field">
                <span>Ảnh chuyển khoản (PNG/JPG)</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(e) => setFile((e.target as HTMLInputElement).files?.[0] ?? null)}
                />
              </label>
              <div class="stack-actions">
                <button type="button" class="primary" disabled={!file || phase === 'paying' || secondsLeft <= 0} onClick={pay}>
                  Gửi ảnh thanh toán
                </button>
                <button type="button" class="neutral" disabled={phase === 'paying'} onClick={reset}>
                  Đóng, không gửi ảnh
                </button>
              </div>
              {phase === 'paying' && <p class="hint">Agent đang gửi ảnh lên Alobo…</p>}
            </>
          ) : (
            <>
              <ul>
                {done.texts.map((t) => (
                  <li>{t}</li>
                ))}
              </ul>
              <div class="stack-actions">
                {done.status === 'submitted' && feeAction}
                <button type="button" class="neutral" onClick={reset}>
                  Đặt lượt khác
                </button>
              </div>
              {done.status === 'submitted' && feeHint}
            </>
          )}
        </div>
      )}

      {phase === 'paid' && paid && (
        <div class="card">
          <p>Đã gửi ảnh thanh toán lên Alobo. Xem ảnh để biết Alobo đã nhận chưa.</p>
          {paid.screenshot && <ShotViewer src={paid.screenshot} alt="Kết quả sau khi gửi ảnh thanh toán" />}
          <ul>
            {paid.texts.map((t) => (
              <li>{t}</li>
            ))}
          </ul>
          <div class="stack-actions">
            {feeAction}
            <button type="button" class="neutral" onClick={reset}>
              Đặt lượt khác
            </button>
          </div>
          {feeHint}
        </div>
      )}
        </>
      )}
    </main>
  );
}
