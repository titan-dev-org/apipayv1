import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, Lock, RefreshCw, Search, ShieldCheck, UserCheck } from 'lucide-react';
import type { ServiceMeta, TopupOrder, VerifiedUser } from '../types';
import { formatDateTimeId, formatIdr, formatNumber } from '../types';
import {
  createPaymentOrder,
  fetchOrderStatus,
  generateClientIdempotencyKey,
  triggerSandboxWebhook,
  validateAccountEmail,
} from '../api';
import { QrCodeCard } from './QrCodeCard';

interface TopUpFlowProps {
  meta: ServiceMeta;
  csrfToken: string;
  activeOrder: TopupOrder | null;
  onOrderChange: (order: TopupOrder | null) => void;
  onRefreshCsrf: () => Promise<string>;
  onNavigateAudit: () => void;
}

export function TopUpFlow({
  meta,
  csrfToken,
  activeOrder,
  onOrderChange,
  onRefreshCsrf,
  onNavigateAudit,
}: TopUpFlowProps) {
  const [emailInput, setEmailInput] = useState('');
  const [verifiedUser, setVerifiedUser] = useState<VerifiedUser | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<string>('pkg_30k');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateClientIdempotencyKey());
  const [validating, setValidating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshingOrder, setRefreshingOrder] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);
  const [duplicateTestMsg, setDuplicateTestMsg] = useState<string | null>(null);

  const selectedPackage = meta.packages.find((p) => p.id === selectedPackageId) ?? meta.packages[0];

  // Sync live order & user summary whenever activeOrder mounts or changes email
  useEffect(() => {
    if (!activeOrder) return;
    if (verifiedUser && verifiedUser.email === activeOrder.email) return;
    let cancelled = false;
    fetchOrderStatus(activeOrder.order_id)
      .then((res) => {
        if (cancelled) return;
        onOrderChange(res.order);
        if (res.user) setVerifiedUser(res.user);
      })
      .catch(() => {
        // Biarkan UI menampilkan order yang ada bila sinkronisasi sementara gagal
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrder, verifiedUser, onOrderChange]);

  // Auto-poll status while order is pending
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetchOrderStatus(activeOrder.order_id);
        onOrderChange(res.order);
        if (res.user) setVerifiedUser(res.user);
      } catch {
        // Diam saat polling gagal sementara
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activeOrder, onOrderChange]);

  async function runEmailValidation(rawEmail: string) {
    setEmailError(null);
    setSubmitError(null);
    const trimmed = rawEmail.trim();
    if (!trimmed) {
      setEmailError('Masukkan email akun OpenPath terlebih dahulu.');
      return;
    }
    setValidating(true);
    try {
      const user = await validateAccountEmail(trimmed);
      setVerifiedUser(user);
      setIdempotencyKey(generateClientIdempotencyKey());
    } catch (err) {
      setVerifiedUser(null);
      setEmailError(err instanceof Error ? err.message : 'Gagal memvalidasi email akun.');
    } finally {
      setValidating(false);
    }
  }

  async function handleValidateSubmit(e: FormEvent) {
    e.preventDefault();
    await runEmailValidation(emailInput);
  }

  async function handleCreatePayment() {
    if (!verifiedUser || !selectedPackage) {
      setSubmitError('Verifikasi email akun OpenPath dan pilih paket terlebih dahulu.');
      return;
    }
    setSubmitError(null);
    setReplayNotice(null);
    setDuplicateTestMsg(null);
    setCreating(true);
    try {
      let token = csrfToken;
      if (!token) {
        token = await onRefreshCsrf();
      }
      let result;
      try {
        result = await createPaymentOrder({
          email: verifiedUser.email,
          packageId: selectedPackage.id,
          csrfToken: token,
          idempotencyKey,
        });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        if (msg.toLowerCase().includes('csrf')) {
          token = await onRefreshCsrf();
          result = await createPaymentOrder({
            email: verifiedUser.email,
            packageId: selectedPackage.id,
            csrfToken: token,
            idempotencyKey,
          });
        } else {
          throw firstErr;
        }
      }

      if (result.idempotent_replay) {
        setReplayNotice('Permintaan duplikat terdeteksi — tagihan yang sama dikembalikan tanpa membuat tagihan baru.');
      }
      onOrderChange(result.order);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Gagal membuat pembayaran QRIS.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRefreshOrderStatus() {
    if (!activeOrder) return;
    setRefreshingOrder(true);
    try {
      const res = await fetchOrderStatus(activeOrder.order_id);
      onOrderChange(res.order);
      if (res.user) setVerifiedUser(res.user);
    } catch {
      // Abaikan kegagalan sementara
    } finally {
      setRefreshingOrder(false);
    }
  }

  async function handleReplayWebhookTest() {
    if (!activeOrder) return;
    try {
      const res = await triggerSandboxWebhook({ orderId: activeOrder.order_id, scenario: 'duplicate' });
      setDuplicateTestMsg(`HTTP ${res.webhook_http_status} · ${res.result.status} — ${res.result.message}`);
    } catch (err) {
      setDuplicateTestMsg(err instanceof Error ? err.message : 'Gagal menguji replay webhook.');
    }
  }

  function handleStartNewTopup() {
    onOrderChange(null);
    setReplayNotice(null);
    setDuplicateTestMsg(null);
    setSubmitError(null);
    setIdempotencyKey(generateClientIdempotencyKey());
  }

  // Projected cumulative total & group status for the right-hand summary panel
  const basePaid = verifiedUser?.total_paid_idr ?? 0;
  const projectedPaid = activeOrder?.status === 'paid'
    ? basePaid
    : basePaid + (selectedPackage?.amount_idr ?? 0);
  const willUpgrade = Boolean(
    verifiedUser &&
    verifiedUser.group === 'default' &&
    projectedPaid >= meta.paid_group_threshold_idr
  );
  const progressRatio = Math.min(100, Math.round((projectedPaid / meta.paid_group_threshold_idr) * 100));

  return (
    <div className="space-y-6">
      {/* Intro Heading — crisp typographic presence */}
      <div className="max-w-3xl">
        <h1 className="text-3xl sm:text-[2.15rem] font-bold tracking-tight text-ink text-balance">
          Top-up saldo OpenPath via QRIS
        </h1>
        <p className="mt-2 text-sm sm:text-[15px] text-ink-muted leading-relaxed">
          Verifikasi akun OpenPath Anda, pilih paket minimal <span className="font-mono tabular-nums text-ink">{formatIdr(meta.min_amount_idr)}</span>, lalu bayar melalui Kasera Pay. Nominal dihitung di server dan kuota masuk otomatis setelah webhook terverifikasi.
        </p>
        {meta.sandbox_mode && (
          <p className="mt-1.5 text-xs text-warning font-medium">
            Mode sandbox preview aktif · Transaksi dan API New API berjalan terisolasi untuk pengujian alur penuh.
          </p>
        )}
      </div>

      {/* Main 2-column checkout grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Primary Interactive Checkout */}
        <div className="lg:col-span-8 space-y-6">
          {activeOrder && activeOrder.status === 'paid' ? (
            /* Receipt View */
            <div className="bg-surface border border-line rounded-xl p-6 sm:p-8 space-y-6">
              <div className="flex items-start gap-4 pb-5 border-b border-line">
                <div className="w-11 h-11 rounded-lg bg-success-soft text-success flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-xs font-medium text-success">Pembayaran Lunas &amp; Terverifikasi</p>
                  <h2 className="mt-0.5 text-2xl font-bold text-ink tabular-nums">
                    {formatIdr(activeOrder.amount_idr)}
                  </h2>
                  <p className="mt-1 text-sm text-ink-muted">
                    Saldo kuota sebesar <strong className="font-mono tabular-nums text-ink">+{formatNumber(activeOrder.amount_idr * meta.quota_rate_per_idr)}</strong> poin telah ditambahkan ke akun <span className="font-mono text-ink">{activeOrder.email}</span>.
                  </p>
                </div>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-xs text-ink-muted">Order ID</dt>
                  <dd className="mt-0.5 font-mono text-ink tabular-nums">{activeOrder.order_id}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Waktu Pelunasan</dt>
                  <dd className="mt-0.5 font-mono text-ink tabular-nums">
                    {activeOrder.paid_at ? formatDateTimeId(activeOrder.paid_at) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Total Kuota Saat Ini</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-ink tabular-nums">
                    {verifiedUser ? `${formatNumber(verifiedUser.quota)} poin` : 'Tersinkron ke OpenPath'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Grup Akun OpenPath</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-success">
                    {verifiedUser ? verifiedUser.group : '—'}
                  </dd>
                </div>
              </dl>

              {meta.sandbox_mode && (
                <div className="pt-4 border-t border-dashed border-line-strong space-y-2">
                  <p className="text-xs text-ink-muted">
                    Uji proteksi idempotensi: kirim ulang <span className="font-mono text-ink">event_id</span> yang sama untuk memastikan kuota tidak bertambah dua kali.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleReplayWebhookTest()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 rounded-lg transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Uji Replay Webhook Duplikat
                  </button>
                  {duplicateTestMsg && (
                    <p className="font-mono text-xs text-accent">{duplicateTestMsg}</p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line">
                <button
                  type="button"
                  onClick={onNavigateAudit}
                  className="text-sm font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
                >
                  Lihat Log Webhook &amp; Audit
                </button>
                <button
                  type="button"
                  onClick={handleStartNewTopup}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-accent hover:bg-accent-hover rounded-lg transition-colors cursor-pointer"
                >
                  Top-Up Lagi
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : activeOrder ? (
            /* Active QR Payment View */
            <div className="space-y-3">
              {replayNotice && (
                <p className="text-xs text-accent font-medium px-1">{replayNotice}</p>
              )}
              <QrCodeCard
                order={activeOrder}
                sandboxMode={meta.sandbox_mode}
                onRefreshStatus={handleRefreshOrderStatus}
                isRefreshing={refreshingOrder}
                onBackToForm={handleStartNewTopup}
              />
            </div>
          ) : (
            /* Step 1 & Step 2 Form */
            <div className="bg-surface border border-line rounded-xl divide-y divide-line">
              {/* Step 1: Email Verification */}
              <section className="p-5 sm:p-6 space-y-3.5">
                <div className="flex items-baseline justify-between gap-4">
                  <h2 className="text-base sm:text-lg font-semibold text-ink">
                    01. Verifikasi Email Akun OpenPath
                  </h2>
                  <span className="text-xs text-ink-muted tabular-nums whitespace-nowrap">Batas 10 cek/menit</span>
                </div>

                <form onSubmit={handleValidateSubmit} className="flex flex-col sm:flex-row gap-3">
                  <div className="flex-1">
                    <label htmlFor="openpath-email" className="sr-only">
                      Email akun OpenPath
                    </label>
                    <input
                      id="openpath-email"
                      type="email"
                      autoComplete="email"
                      placeholder="nama@domain.com"
                      value={emailInput}
                      onChange={(e) => {
                        setEmailInput(e.target.value);
                        if (emailError) setEmailError(null);
                      }}
                      className="w-full h-11 px-3.5 text-sm text-ink bg-white border border-line-strong rounded-lg focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/15 transition-colors"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={validating}
                    className="h-11 px-5 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-accent hover:bg-accent-hover disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Search className="w-4 h-4" />
                    {validating ? 'Memeriksa…' : 'Cek Akun'}
                  </button>
                </form>

                {emailError && (
                  <p role="alert" className="text-xs font-medium text-danger">
                    {emailError}
                  </p>
                )}

                {meta.sandbox_mode && meta.sandbox_demo_emails.length > 0 && !verifiedUser && (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                    <span>Demo:</span>
                    {meta.sandbox_demo_emails.map((sampleEmail) => (
                      <button
                        key={sampleEmail}
                        type="button"
                        onClick={() => {
                          setEmailInput(sampleEmail);
                          void runEmailValidation(sampleEmail);
                        }}
                        className="font-mono text-[11.5px] text-accent hover:underline cursor-pointer"
                      >
                        {sampleEmail}
                      </button>
                    ))}
                  </div>
                )}

                {verifiedUser && (
                  <div className="bg-surface-muted rounded-lg px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <UserCheck className="w-4 h-4 text-success mt-0.5 shrink-0" />
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {verifiedUser.username}
                          <span className="font-normal text-ink-muted"> · </span>
                          <span className="font-mono text-xs font-normal text-ink-muted">{verifiedUser.email}</span>
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted tabular-nums">
                          <span>Grup: <strong className="font-mono text-ink">{verifiedUser.group}</strong></span>
                          <span aria-hidden="true">·</span>
                          <span>Kuota: <strong className="font-mono text-ink">{formatNumber(verifiedUser.quota)}</strong> poin</span>
                          <span aria-hidden="true">·</span>
                          <span>Riwayat lunas: <strong className="font-mono text-ink">{formatIdr(verifiedUser.total_paid_idr)}</strong></span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setVerifiedUser(null);
                        setEmailInput('');
                      }}
                      className="text-xs font-medium text-ink-muted hover:text-ink underline underline-offset-4 self-start sm:self-center cursor-pointer"
                    >
                      Ganti Akun
                    </button>
                  </div>
                )}
              </section>

              {/* Step 2: Server-Authoritative Package Selection */}
              <section className="p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base sm:text-lg font-semibold text-ink">
                    02. Pilih Paket Saldo
                  </h2>
                  <span className="text-xs text-ink-muted tabular-nums">
                    Kurs tetap: Rp1 = {formatNumber(meta.quota_rate_per_idr)} poin kuota
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5" role="radiogroup" aria-label="Daftar paket top-up">
                  {meta.packages.map((pkg) => {
                    const selected = pkg.id === selectedPackageId;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          setSelectedPackageId(pkg.id);
                          setIdempotencyKey(generateClientIdempotencyKey());
                          setSubmitError(null);
                        }}
                        className={`text-left p-4 rounded-lg border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                          selected
                            ? 'border-accent bg-accent-soft/60'
                            : 'border-line bg-white hover:border-line-strong'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-display text-lg font-bold text-ink tabular-nums">
                            {pkg.label}
                          </span>
                          {pkg.recommended && (
                            <span className="text-[11px] font-semibold text-accent">
                              Disarankan
                            </span>
                          )}
                        </div>
                        <p className="mt-1 font-mono text-xs text-ink tabular-nums">
                          +{formatNumber(pkg.quota_points)} poin
                        </p>
                        <p className="mt-2 text-xs text-ink-muted leading-snug">
                          {pkg.description}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {submitError && (
                  <p role="alert" className="text-xs font-medium text-danger">
                    {submitError}
                  </p>
                )}

                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <p className="text-xs text-ink-muted">
                    Client hanya mengirim <span className="font-mono text-ink">package_id</span>; nominal diverifikasi ulang di server.
                  </p>
                  <button
                    type="button"
                    disabled={!verifiedUser || creating}
                    onClick={() => void handleCreatePayment()}
                    className="h-11 px-6 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-accent hover:bg-accent-hover disabled:bg-line-strong disabled:text-white/90 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {creating ? 'Membuat Tagihan…' : 'Buat Pembayaran QRIS'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </section>
            </div>
          )}
        </div>

        {/* Right: Order Summary & Trust Guarantees */}
        <aside className="lg:col-span-4 space-y-5">
          <div className="bg-surface border border-line rounded-xl p-6 space-y-5">
            <h3 className="text-sm font-semibold text-ink">Ringkasan Pembayaran</h3>

            <dl className="space-y-3 text-sm pb-4 border-b border-line">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Akun tujuan</dt>
                <dd className="font-mono text-xs text-ink truncate max-w-[180px]">
                  {activeOrder?.email ?? verifiedUser?.email ?? 'Belum dipilih'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Nominal top-up</dt>
                <dd className="font-mono font-semibold text-ink tabular-nums">
                  {formatIdr(activeOrder?.amount_idr ?? selectedPackage?.amount_idr ?? 0)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Tambahan kuota</dt>
                <dd className="font-mono text-ink tabular-nums">
                  +{formatNumber((activeOrder?.amount_idr ?? selectedPackage?.amount_idr ?? 0) * meta.quota_rate_per_idr)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Metode</dt>
                <dd className="text-ink font-medium">QRIS · Kasera Pay</dd>
              </div>
            </dl>

            {/* Upgrade threshold tracker */}
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-ink-muted">Status grup akun</span>
                <span className="font-mono font-semibold text-ink">
                  {!verifiedUser
                    ? '—'
                    : verifiedUser.group === 'paid'
                      ? 'paid'
                      : willUpgrade
                        ? 'default → paid'
                        : 'default'}
                </span>
              </div>
              <div className="h-1.5 w-full bg-surface-muted rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    !verifiedUser
                      ? 'bg-line-strong'
                      : verifiedUser.group === 'paid' || willUpgrade
                        ? 'bg-success'
                        : 'bg-accent'
                  }`}
                  style={{ width: `${!verifiedUser ? 0 : verifiedUser.group === 'paid' ? 100 : progressRatio}%` }}
                />
              </div>
              <p className="text-xs text-ink-muted leading-relaxed">
                {!verifiedUser
                  ? `Akumulasi top-up minimal ${formatIdr(meta.paid_group_threshold_idr)} menaikkan grup default ke paid.`
                  : verifiedUser.group === 'paid'
                    ? 'Akun sudah berada di grup paid.'
                    : willUpgrade
                      ? `Total top-up mencapai ${formatIdr(meta.paid_group_threshold_idr)} — grup otomatis naik ke paid setelah lunas.`
                      : `Akumulasi top-up minimal ${formatIdr(meta.paid_group_threshold_idr)} menaikkan grup default ke paid.`}
              </p>
            </div>

            {/* Security invariants */}
            <div className="pt-4 border-t border-line space-y-2.5 text-xs text-ink-muted">
              <div className="flex items-start gap-2">
                <Lock className="w-3.5 h-3.5 text-ink mt-0.5 shrink-0" />
                <span>Token Admin New API tersimpan di environment server dan tidak pernah dikirim ke browser.</span>
              </div>
              <div className="flex items-start gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-ink mt-0.5 shrink-0" />
                <span>Webhook diverifikasi dengan <span className="font-mono text-ink">Kasera-Signature-V1</span> HMAC-SHA256 (toleransi 300 detik) dan idempoten.</span>
              </div>
            </div>
          </div>

          <div className="px-1 text-xs text-ink-muted space-y-1">
            <p className="font-mono truncate">Idempotency-Key: {idempotencyKey.slice(0, 18)}…</p>
            <p>Batas pembuatan tagihan: 5 permintaan/menit per IP.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
