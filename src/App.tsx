import { useCallback, useEffect, useState } from 'react';
import type { NavTab, ServiceMeta, TopupOrder } from './types';
import { fetchCsrfToken, fetchServiceMeta } from './api';
import { TopBar } from './components/TopBar';
import { TopUpFlow } from './components/TopUpFlow';
import { HistoryView } from './components/HistoryView';
import { AuditView } from './components/AuditView';
import { DeployDocsView } from './components/DeployDocsView';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('topup');
  const [meta, setMeta] = useState<ServiceMeta | null>(null);
  const [csrfToken, setCsrfToken] = useState<string>('');
  const [activeOrder, setActiveOrder] = useState<TopupOrder | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const refreshCsrf = useCallback(async (): Promise<string> => {
    const token = await fetchCsrfToken();
    setCsrfToken(token);
    return token;
  }, []);

  useEffect(() => {
    let mounted = true;
    Promise.all([fetchServiceMeta(), fetchCsrfToken()])
      .then(([loadedMeta, token]) => {
        if (!mounted) return;
        setMeta(loadedMeta);
        setCsrfToken(token);
      })
      .catch((err) => {
        if (!mounted) return;
        setBootError(err instanceof Error ? err.message : 'Gagal memuat layanan OpenPath Pay.');
      });
    return () => {
      mounted = false;
    };
  }, []);

  function handleQuickCheck() {
    if (activeTab === 'history') {
      setActiveOrder(null);
      setActiveTab('topup');
    } else {
      setActiveTab('history');
    }
  }

  function handleSelectOrderFromHistory(order: TopupOrder) {
    setActiveOrder(order);
    setActiveTab('topup');
  }

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onQuickCheck={handleQuickCheck}
      />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-7">
        {bootError ? (
          <div className="bg-surface border border-line rounded-xl p-8 max-w-lg mx-auto text-center space-y-3">
            <h1 className="text-lg font-semibold text-ink">Layanan Belum Siap</h1>
            <p className="text-sm text-danger">{bootError}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-semibold text-white bg-accent hover:bg-accent-hover rounded-lg cursor-pointer"
            >
              Muat Ulang
            </button>
          </div>
        ) : !meta ? (
          <div className="py-20 text-center text-sm text-ink-muted">
            Menyiapkan layanan pembayaran OpenPath Pay…
          </div>
        ) : activeTab === 'topup' ? (
          <TopUpFlow
            meta={meta}
            csrfToken={csrfToken}
            activeOrder={activeOrder}
            onOrderChange={setActiveOrder}
            onRefreshCsrf={refreshCsrf}
            onNavigateAudit={() => setActiveTab('audit')}
          />
        ) : activeTab === 'history' ? (
          <HistoryView onSelectOrder={handleSelectOrderFromHistory} />
        ) : activeTab === 'audit' ? (
          <AuditView meta={meta} />
        ) : (
          <DeployDocsView />
        )}
      </main>

      <footer className="border-t border-line bg-surface mt-auto">
        <div className="max-w-6xl mx-auto px-4 sm:px-8 py-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-ink-muted">
          <p>
            OpenPath Pay · <span className="font-mono">pay.openpath.web.id</span>
          </p>
          <p>
            Pembayaran diproses melalui Kasera Pay · Isolasi API loopback &amp; verifikasi HMAC-SHA256
          </p>
        </div>
      </footer>
    </div>
  );
}
