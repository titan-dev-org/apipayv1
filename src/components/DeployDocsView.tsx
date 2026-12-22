import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface SnippetItem {
  id: string;
  title: string;
  filename: string;
  description: string;
  code: string;
}

const SNIPPETS: SnippetItem[] = [
  {
    id: 'schema',
    title: '01. Skema Database Terpisah (PostgreSQL)',
    filename: 'deploy/schema.sql',
    description: 'Jalankan di database khusus pembayaran. Service pembayaran tidak memiliki akses atau kredensial ke database New API.',
    code: `CREATE TABLE IF NOT EXISTS topup_orders (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  amount_idr INTEGER NOT NULL CHECK (amount_idr >= 10000),
  order_id VARCHAR(100) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE,
  kasera_payreq_id VARCHAR(100),
  qr_string TEXT,
  checkout_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS topup_log (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  amount_idr INTEGER NOT NULL,
  order_id VARCHAR(100) NOT NULL,
  event_id VARCHAR(100) UNIQUE,
  status VARCHAR(20),
  ip_address VARCHAR(45),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processed_webhooks (
  event_id VARCHAR(100) PRIMARY KEY,
  processed_at TIMESTAMP NOT NULL DEFAULT NOW()
);`,
  },
  {
    id: 'caddy',
    title: '02. Isolasi Port & Reverse Proxy (Caddyfile)',
    filename: 'deploy/Caddyfile',
    description: 'Blokir akses publik ke /api/user/* dan pastikan New API hanya listen pada 127.0.0.1:3000. Subdomain pay.openpath.web.id diarahkan ke port 3001.',
    code: `api.openpath.web.id {
    @blocked_admin path /api/user /api/user/*
    handle @blocked_admin {
        respond "Forbidden" 403
    }
    reverse_proxy 127.0.0.1:3000
}

pay.openpath.web.id {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Referrer-Policy "no-referrer"
        -Server
    }
    reverse_proxy 127.0.0.1:3001 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}`,
  },
  {
    id: 'env',
    title: '03. Environment Variable Produksi (/etc/openpath-pay/env)',
    filename: '.env.example',
    description: 'Simpan Token Admin New API dan Kasera key hanya di file env server dengan permission chmod 600. Rotasi Token Admin setiap 30 hari.',
    code: `PORT=3001
NODE_ENV=production
SECURITY_STRICT_FRAMING=true

PAYMENT_DATABASE_URL=
NEWAPI_BASE_URL=http://127.0.0.1:3000
NEWAPI_ADMIN_TOKEN=

QUOTA_RATE_PER_IDR=50
PAID_GROUP_THRESHOLD_IDR=30000

KASERA_API_BASE=https://pay.kasera.id
KASERA_API_KEY=
KASERA_WEBHOOK_SECRET=
KASERA_WEBHOOK_IPS=

SESSION_SECRET=`,
  },
  {
    id: 'systemd',
    title: '04. Unit systemd (port 3001)',
    filename: 'deploy/openpath-pay.service',
    description: 'Jalankan layanan terisolasi sebagai user non-root dengan ProtectSystem=strict dan EnvironmentFile khusus.',
    code: `[Unit]
Description=OpenPath Pay (Kasera Pay Top-Up Service)
After=network.target postgresql.service

[Service]
Type=simple
User=openpath-pay
Group=openpath-pay
WorkingDirectory=/opt/openpath-pay
EnvironmentFile=/etc/openpath-pay/env
ExecStart=/usr/bin/node /opt/openpath-pay/node_modules/.bin/tsx /opt/openpath-pay/server.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target`,
  },
];

export function DeployDocsView() {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function handleCopy(item: SnippetItem) {
    try {
      await navigator.clipboard.writeText(item.code);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="max-w-2xl">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
          Konfigurasi Deployment VPS
        </h1>
        <p className="mt-1.5 text-sm text-ink-muted leading-relaxed">
          Berkas siap salin untuk menjalankan <span className="font-mono text-ink">pay.openpath.web.id</span> di port 3001 pada VPS yang sama dengan New API (localhost 3000) dengan isolasi database penuh.
        </p>
      </div>

      {/* Checklist ringkas */}
      <section className="bg-surface border border-line rounded-xl p-6 space-y-3">
        <h2 className="text-sm font-semibold text-ink">Daftar Periksa Keamanan Produksi</h2>
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 text-xs text-ink-muted list-disc list-inside leading-relaxed">
          <li>Firewall / Security Group menutup port 3000 dan 3001 dari akses publik.</li>
          <li>Caddy memblokir <span className="font-mono text-ink">/api/user/*</span> dari internet.</li>
          <li>Endpoint webhook <span className="font-mono text-ink">https://pay.openpath.web.id/webhook/kasera</span> memakai HTTPS tanpa CSRF.</li>
          <li>Rotasi <span className="font-mono text-ink">NEWAPI_ADMIN_TOKEN</span> dijadwalkan setiap 30 hari.</li>
          <li>File <span className="font-mono text-ink">/etc/openpath-pay/env</span> dibatasi dengan <span className="font-mono text-ink">chmod 600</span>.</li>
          <li>Isi <span className="font-mono text-ink">KASERA_WEBHOOK_IPS</span> untuk whitelist IP resmi Kasera Pay.</li>
        </ul>
      </section>

      <div className="space-y-5">
        {SNIPPETS.map((item) => (
          <article key={item.id} className="bg-surface border border-line rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-line flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-ink">{item.title}</h3>
                <p className="mt-1 text-xs text-ink-muted max-w-2xl">{item.description}</p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy(item)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface-muted hover:bg-line/70 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedId === item.id ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === item.id ? 'Disalin' : `Salin ${item.filename}`}
              </button>
            </div>
            <pre className="p-5 bg-[#0F172A] text-[#E2E8F0] font-mono text-xs leading-relaxed overflow-x-auto">
              <code>{item.code}</code>
            </pre>
          </article>
        ))}
      </div>
    </div>
  );
}
