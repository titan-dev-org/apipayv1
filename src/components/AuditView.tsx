import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { AuditSnapshot, SandboxWebhookResponse, ServiceMeta } from '../types';
import { formatDateTimeId, formatIdr } from '../types';
import { fetchAuditSnapshot, triggerSandboxWebhook } from '../api';

interface AuditViewProps {
  meta: ServiceMeta;
}

type AuditSubTab = 'webhooks' | 'admin_api' | 'topup_log' | 'processed';

export function AuditView({ meta }: AuditViewProps) {
  const [snapshot, setSnapshot] = useState<AuditSnapshot | null>(null);
  const [subTab, setSubTab] = useState<AuditSubTab>('webhooks');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Sandbox webhook verifier state
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [scenario, setScenario] = useState<'valid' | 'duplicate' | 'invalid_signature' | 'expired_timestamp' | 'amount_mismatch'>('invalid_signature');
  const [testResult, setTestResult] = useState<SandboxWebhookResponse | null>(null);
  const [testing, setTesting] = useState(false);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAuditSnapshot();
      setSnapshot(data);
      if (!selectedOrderId && data.topup_orders.length > 0) {
        setSelectedOrderId(data.topup_orders[0].order_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat audit log.');
    } finally {
      setLoading(false);
    }
  }, [selectedOrderId]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  async function handleRunScenario() {
    if (!selectedOrderId) return;
    setTesting(true);
    try {
      const res = await triggerSandboxWebhook({ orderId: selectedOrderId, scenario });
      setTestResult(res);
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menjalankan pengujian webhook.');
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            Audit Keamanan &amp; Webhook Log
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Seluruh header <span className="font-mono text-ink">Authorization</span> dan <span className="font-mono text-ink">X-Internal-Token</span> disensor otomatis menjadi <span className="font-mono text-ink">Bearer ***</span> sebelum dicatat.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAudit()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-line hover:bg-surface-muted rounded-lg transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Segarkan Log
        </button>
      </div>

      {/* Mode Summary strip (clean unboxed metadata) */}
      {snapshot && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted border-b border-line pb-4">
          <span>Penyimpanan: <strong className="font-mono text-ink">{snapshot.store_mode}</strong></span>
          <span aria-hidden="true">·</span>
          <span>New API: <strong className="font-mono text-ink">{snapshot.newapi_mode}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Kasera: <strong className="font-mono text-ink">{snapshot.kasera_mode}</strong></span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">Event diproses: <strong className="font-mono text-ink">{snapshot.processed_webhooks.length}</strong></span>
        </div>
      )}

      {/* Interactive Webhook Verifier (sandbox mode only) */}
      {meta.sandbox_mode && snapshot && snapshot.topup_orders.length > 0 && (
        <section className="bg-surface border border-line rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">Penguji Keamanan Webhook (Sandbox)</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label htmlFor="audit-order-select" className="block text-xs text-ink-muted mb-1">
                Order Referensi
              </label>
              <select
                id="audit-order-select"
                value={selectedOrderId}
                onChange={(e) => setSelectedOrderId(e.target.value)}
                className="w-full h-10 px-3 text-xs font-mono bg-white border border-line-strong rounded-lg focus:outline-none focus:border-accent"
              >
                {snapshot.topup_orders.map((o) => (
                  <option key={o.order_id} value={o.order_id}>
                    {o.order_id} ({formatIdr(o.amount_idr)} · {o.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-5">
              <label htmlFor="audit-scenario-select" className="block text-xs text-ink-muted mb-1">
                Skenario Uji Webhook
              </label>
              <select
                id="audit-scenario-select"
                value={scenario}
                onChange={(e) => setScenario(e.target.value as typeof scenario)}
                className="w-full h-10 px-3 text-xs bg-white border border-line-strong rounded-lg focus:outline-none focus:border-accent"
              >
                <option value="invalid_signature">Signature HMAC salah (ditolak HTTP 400)</option>
                <option value="expired_timestamp">Timestamp lewat 300 detik (ditolak HTTP 400)</option>
                <option value="amount_mismatch">Nominal payload dimanipulasi (ditolak HTTP 400)</option>
                <option value="duplicate">Replay event_id duplikat (HTTP 200 idempoten)</option>
                <option value="valid">Webhook payment.paid valid (diproses HTTP 200)</option>
              </select>
            </div>

            <div className="md:col-span-3">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleRunScenario()}
                className="w-full h-10 px-4 text-xs font-semibold text-white bg-accent hover:bg-accent-hover disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
              >
                {testing ? 'Menguji…' : 'Kirim Webhook Uji'}
              </button>
            </div>
          </div>

          {testResult && (
            <div className="bg-surface-muted rounded-lg px-4 py-3 text-xs font-mono space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={testResult.webhook_http_status === 200 ? 'text-success font-semibold' : 'text-danger font-semibold'}>
                  HTTP {testResult.webhook_http_status}
                </span>
                <span aria-hidden="true">·</span>
                <span>status={testResult.result.status}</span>
                <span aria-hidden="true">·</span>
                <span className="text-ink-muted">sent={formatIdr(testResult.sent_amount)} / db={formatIdr(testResult.stored_amount)}</span>
              </div>
              <p className="font-sans text-ink-muted">{testResult.result.message}</p>
            </div>
          )}
        </section>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-surface-muted rounded-lg w-fit" role="tablist" aria-label="Kategori log audit">
        {([
          { id: 'webhooks', label: 'Audit Webhook' },
          { id: 'admin_api', label: 'API Admin New API' },
          { id: 'topup_log', label: 'topup_log' },
          { id: 'processed', label: 'processed_webhooks' },
        ] as Array<{ id: AuditSubTab; label: string }>).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active ? 'bg-white text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && (
        <p className="text-sm text-danger">{error}</p>
      )}

      {/* Audit Tables */}
      <div className="bg-surface border border-line rounded-xl overflow-hidden">
        {loading && !snapshot ? (
          <div className="p-8 text-center text-sm text-ink-muted">Memuat catatan audit…</div>
        ) : subTab === 'webhooks' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-muted/60 text-xs font-semibold text-ink-muted">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Event / Order</th>
                  <th className="py-3 px-4">Signature</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {(snapshot?.webhook_audits ?? []).map((item) => (
                  <tr key={item.id} className="align-top">
                    <td className="py-3 px-4 font-mono text-ink-muted tabular-nums whitespace-nowrap">
                      {formatDateTimeId(item.timestamp)}
                    </td>
                    <td className="py-3 px-4 font-mono text-ink whitespace-nowrap">
                      <div>{item.event_id ?? '—'}</div>
                      <div className="text-ink-muted">{item.order_id ?? item.ip_address}</div>
                    </td>
                    <td className={`py-3 px-4 font-semibold whitespace-nowrap ${item.signature_valid ? 'text-success' : 'text-danger'}`}>
                      {item.signature_valid ? 'Valid' : 'Tidak valid'}
                    </td>
                    <td className="py-3 px-4 font-mono text-ink whitespace-nowrap">
                      {item.process_status}
                    </td>
                    <td className="py-3 px-4 text-ink-muted min-w-[240px]">
                      {item.detail}
                    </td>
                  </tr>
                ))}
                {(snapshot?.webhook_audits.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-ink-muted">Belum ada webhook yang diterima.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : subTab === 'admin_api' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-muted/60 text-xs font-semibold text-ink-muted">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Request Internal</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Header (Disensor)</th>
                  <th className="py-3 px-4">Ringkasan Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {(snapshot?.admin_api_logs ?? []).map((item) => (
                  <tr key={item.id} className="align-top">
                    <td className="py-3 px-4 font-mono text-ink-muted tabular-nums whitespace-nowrap">
                      {formatDateTimeId(item.timestamp)}
                    </td>
                    <td className="py-3 px-4 font-mono text-ink whitespace-nowrap">
                      <span className="font-semibold">{item.method}</span> {item.endpoint}
                    </td>
                    <td className={`py-3 px-4 font-mono font-semibold tabular-nums whitespace-nowrap ${item.status_code < 400 ? 'text-success' : 'text-danger'}`}>
                      {item.status_code} · {item.duration_ms}ms
                    </td>
                    <td className="py-3 px-4 font-mono text-ink-muted whitespace-nowrap">
                      Authorization: {item.headers_sanitized.Authorization ?? '***'}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-ink-muted max-w-[300px] break-all">
                      {JSON.stringify(item.request_summary)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : subTab === 'topup_log' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-muted/60 text-xs font-semibold text-ink-muted">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-4">Order ID</th>
                  <th className="py-3 px-4 text-right">Nominal</th>
                  <th className="py-3 px-4">Event ID</th>
                  <th className="py-3 px-4">Status · IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {(snapshot?.topup_log ?? []).map((row) => (
                  <tr key={row.id}>
                    <td className="py-3 px-4 font-mono text-ink-muted tabular-nums whitespace-nowrap">
                      {formatDateTimeId(row.created_at)}
                    </td>
                    <td className="py-3 px-4 text-ink whitespace-nowrap">{row.email}</td>
                    <td className="py-3 px-4 font-mono text-ink whitespace-nowrap">{row.order_id}</td>
                    <td className="py-3 px-4 font-mono font-semibold text-right tabular-nums whitespace-nowrap">
                      {formatIdr(row.amount_idr)}
                    </td>
                    <td className="py-3 px-4 font-mono text-ink-muted whitespace-nowrap">{row.event_id ?? '—'}</td>
                    <td className="py-3 px-4 font-mono text-ink whitespace-nowrap">
                      {row.status} · {row.ip_address ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-muted/60 text-xs font-semibold text-ink-muted">
                  <th className="py-3 px-4">event_id (UNIQUE)</th>
                  <th className="py-3 px-4">Diproses Pada</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {(snapshot?.processed_webhooks ?? []).map((row) => (
                  <tr key={row.event_id}>
                    <td className="py-3 px-4 font-mono text-ink">{row.event_id}</td>
                    <td className="py-3 px-4 font-mono text-ink-muted tabular-nums">
                      {formatDateTimeId(row.processed_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
