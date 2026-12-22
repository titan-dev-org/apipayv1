import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import type { SandboxWebhookResponse, TopupOrder } from '../types';
import { formatDateTimeId, formatIdr } from '../types';
import { triggerSandboxWebhook } from '../api';

interface QrCodeCardProps {
  order: TopupOrder;
  sandboxMode: boolean;
  onRefreshStatus: () => Promise<void>;
  isRefreshing: boolean;
  onBackToForm: () => void;
}

export function QrCodeCard({
  order,
  sandboxMode,
  onRefreshStatus,
  isRefreshing,
  onBackToForm,
}: QrCodeCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'qr' | 'order' | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(900);
  const [simResult, setSimResult] = useState<SandboxWebhookResponse | null>(null);
  const [simLoading, setSimLoading] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!order.qr_string) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(order.qr_string, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 260,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });

    return () => {
      cancelled = true;
    };
  }, [order.qr_string]);

  useEffect(() => {
    if (order.status !== 'pending') return;
    const createdMs = new Date(order.created_at).getTime();
    const expiryMs = createdMs + 15 * 60 * 1000;

    const updateTimer = () => {
      const remaining = Math.max(0, Math.floor((expiryMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };
    updateTimer();
    const timer = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(timer);
  }, [order.created_at, order.status]);

  const minutes = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  async function handleCopy(text: string, field: 'qr' | 'order') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      setCopiedField(null);
    }
  }

  async function handleSimulate(scenario: 'valid' | 'duplicate' | 'invalid_signature' | 'amount_mismatch') {
    setSimError(null);
    setSimLoading(scenario);
    try {
      const res = await triggerSandboxWebhook({ orderId: order.order_id, scenario });
      setSimResult(res);
      if (scenario === 'valid') {
        await onRefreshStatus();
      }
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Gagal menjalankan simulasi webhook.');
    } finally {
      setSimLoading(null);
    }
  }

  return (
    <div className="bg-surface border border-line rounded-xl p-6 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-line">
        <div>
          <p className="text-xs font-medium text-ink-muted">Menunggu Pembayaran QRIS</p>
          <h2 className="mt-1 text-2xl font-bold text-ink tabular-nums">
            {formatIdr(order.amount_idr)}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted font-mono tabular-nums">
            <span>{order.order_id}</span>
            <span aria-hidden="true">·</span>
            <span>{order.email}</span>
          </div>
        </div>
        <div className="text-right">
          <p className="text-xs text-ink-muted">Batas waktu</p>
          <p className={`mt-1 font-mono text-lg font-semibold tabular-nums ${secondsLeft < 120 ? 'text-danger' : 'text-ink'}`}>
            {minutes}:{seconds}
          </p>
        </div>
      </div>

      {/* QR Code Area */}
      <div className="flex flex-col sm:flex-row items-center gap-6">
        <div className="w-[220px] h-[220px] shrink-0 bg-white border border-line rounded-lg flex items-center justify-center p-2">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`Kode QRIS pembayaran ${order.order_id}`}
              className="w-full h-full object-contain"
              referrerPolicy="no-referrer"
            />
          ) : (
            <p className="text-xs text-ink-muted text-center px-3">Menyiapkan kode QRIS…</p>
          )}
        </div>

        <div className="flex-1 w-full space-y-4">
          <ol className="space-y-2 text-sm text-ink-muted list-decimal list-inside">
            <li>Buka aplikasi bank atau e-wallet yang mendukung QRIS.</li>
            <li>Pindai kode QR di samping atau salin kode string QRIS.</li>
            <li>Pastikan nominal tepat <strong className="text-ink font-semibold tabular-nums">{formatIdr(order.amount_idr)}</strong> atas nama OpenPath Pay.</li>
            <li>Saldo kuota masuk otomatis setelah webhook Kasera terverifikasi.</li>
          </ol>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleCopy(order.order_id, 'order')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedField === 'order' ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedField === 'order' ? 'Order ID disalin' : 'Salin Order ID'}
            </button>

            {order.qr_string && (
              <button
                type="button"
                onClick={() => void handleCopy(order.qr_string!, 'qr')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedField === 'qr' ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedField === 'qr' ? 'QR String disalin' : 'Salin QR String'}
              </button>
            )}

            {order.checkout_url && (
              <a
                href={order.checkout_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-accent bg-accent-soft hover:bg-line/60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Halaman Kasera
              </a>
            )}
          </div>
        </div>
      </div>

      {/* String details */}
      {order.qr_string && (
        <div className="pt-4 border-t border-line">
          <p className="text-xs font-medium text-ink-muted mb-1.5">Payload QRIS (Kasera Pay)</p>
          <p className="font-mono text-[11px] leading-relaxed text-ink-muted bg-surface-muted px-3 py-2 rounded-lg break-all select-all">
            {order.qr_string}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span>PayReq ID: <span className="font-mono text-ink">{order.kasera_payreq_id ?? '—'}</span></span>
            <span aria-hidden="true">·</span>
            <span>Dibuat: <span className="font-mono tabular-nums">{formatDateTimeId(order.created_at)}</span></span>
          </div>
        </div>
      )}

      {/* Primary action controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line">
        <button
          type="button"
          onClick={onBackToForm}
          className="px-4 py-2 text-sm font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          Ubah Paket
        </button>

        <button
          type="button"
          onClick={() => void onRefreshStatus()}
          disabled={isRefreshing}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-accent hover:bg-accent-hover disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          {isRefreshing ? 'Memeriksa…' : 'Cek Status Pembayaran'}
        </button>
      </div>

      {/* Sandbox webhook simulator (only when running in sandbox preview mode) */}
      {sandboxMode && (
        <div className="pt-5 border-t border-dashed border-line-strong space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink">
            <ShieldCheck className="w-4 h-4 text-accent" />
            <span>Simulasi Webhook Kasera Sandbox (Hanya Preview)</span>
          </div>
          <p className="text-xs text-ink-muted leading-relaxed">
            Kirim payload bertanda tangan <span className="font-mono text-ink">Kasera-Signature-V1</span> ke handler <span className="font-mono text-ink">/webhook/kasera</span> untuk menguji verifikasi HMAC, idempotensi, dan pengecekan nominal server-side.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={simLoading !== null}
              onClick={() => void handleSimulate('valid')}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-success hover:opacity-90 disabled:opacity-50 rounded-lg transition-opacity cursor-pointer"
            >
              {simLoading === 'valid' ? 'Mengirim…' : 'Simulasikan Lunas (payment.paid)'}
            </button>
            <button
              type="button"
              disabled={simLoading !== null}
              onClick={() => void handleSimulate('invalid_signature')}
              className="px-3.5 py-2 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              Uji Signature Salah
            </button>
            <button
              type="button"
              disabled={simLoading !== null}
              onClick={() => void handleSimulate('amount_mismatch')}
              className="px-3.5 py-2 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              Uji Nominal Tidak Cocok
            </button>
          </div>

          {simError && (
            <p className="text-xs text-danger font-medium">{simError}</p>
          )}
          {simResult && (
            <div className="bg-surface-muted rounded-lg px-3.5 py-2.5 text-xs space-y-1">
              <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                <span className={simResult.webhook_http_status === 200 ? 'text-success font-semibold' : 'text-danger font-semibold'}>
                  HTTP {simResult.webhook_http_status}
                </span>
                <span aria-hidden="true">·</span>
                <span>{simResult.result.status}</span>
                <span aria-hidden="true">·</span>
                <span className="text-ink-muted">{simResult.event_id}</span>
              </div>
              <p className="text-ink-muted">{simResult.result.message}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
