import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { TopupOrder } from '../types';
import { formatDateTimeId, formatIdr } from '../types';
import { fetchOrders } from '../api';

interface HistoryViewProps {
  onSelectOrder: (order: TopupOrder) => void;
}

const STATUS_FILTERS: Array<{ id: 'all' | 'pending' | 'paid' | 'failed'; label: string }> = [
  { id: 'all', label: 'Semua' },
  { id: 'paid', label: 'Lunas' },
  { id: 'pending', label: 'Menunggu' },
  { id: 'failed', label: 'Gagal' },
];

export function HistoryView({ onSelectOrder }: HistoryViewProps) {
  const [orders, setOrders] = useState<TopupOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'paid' | 'failed'>('all');

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchOrders();
      setOrders(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat order.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const filtered = orders.filter((order) => {
    const matchStatus = statusFilter === 'all' || order.status === statusFilter;
    const q = query.trim().toLowerCase();
    const matchQuery = !q || order.order_id.toLowerCase().includes(q) || order.email.toLowerCase().includes(q);
    return matchStatus && matchQuery;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            Riwayat Transaksi Top-Up
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Daftar tagihan pada tabel <span className="font-mono text-ink">topup_orders</span>. Klik baris untuk membuka detail pembayaran atau struk.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOrders()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-line hover:bg-surface-muted rounded-lg transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Muat Ulang
        </button>
      </div>

      {/* Filter & search toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="history-search" className="sr-only">Cari Order ID atau email</label>
          <input
            id="history-search"
            type="search"
            placeholder="Cari Order ID atau email…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full h-10 pl-9 pr-3 text-sm bg-surface border border-line rounded-lg focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-surface-muted rounded-lg self-start sm:self-auto" role="tablist" aria-label="Filter status">
          {STATUS_FILTERS.map((item) => {
            const active = statusFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(item.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-white text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Data Table */}
      <div className="bg-surface border border-line rounded-xl overflow-hidden">
        {error ? (
          <div className="p-8 text-center text-sm text-danger">{error}</div>
        ) : loading ? (
          <div className="p-8 text-center text-sm text-ink-muted">Memuat riwayat transaksi…</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-ink">Belum ada transaksi yang sesuai</p>
            <p className="text-xs text-ink-muted">Buat tagihan top-up baru di halaman Top-Up untuk melihat riwayat pembayaran di sini.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-muted/60 text-xs font-semibold text-ink-muted">
                  <th className="py-3 px-4">Order ID</th>
                  <th className="py-3 px-4">Email Akun</th>
                  <th className="py-3 px-4 text-right">Nominal</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Dibuat</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-sm">
                {filtered.map((order) => (
                  <tr
                    key={order.order_id}
                    className="hover:bg-surface-muted/40 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono text-xs text-ink whitespace-nowrap">
                      {order.order_id}
                    </td>
                    <td className="py-3 px-4 text-ink max-w-[220px] truncate">
                      {order.email}
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-ink text-right tabular-nums whitespace-nowrap">
                      {formatIdr(order.amount_idr)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-xs font-medium">
                      <span
                        className={
                          order.status === 'paid'
                            ? 'text-success'
                            : order.status === 'pending'
                              ? 'text-warning'
                              : 'text-danger'
                        }
                      >
                        {order.status === 'paid' ? 'Lunas' : order.status === 'pending' ? 'Menunggu' : order.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap">
                      {formatDateTimeId(order.created_at)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectOrder(order)}
                        className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                      >
                        {order.status === 'pending' ? 'Bayar / QR' : 'Lihat Struk'}
                      </button>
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
