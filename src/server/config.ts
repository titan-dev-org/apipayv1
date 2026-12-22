import crypto from 'node:crypto';
import type { TopupPackage } from './types';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const QUOTA_RATE_PER_IDR = parsePositiveInt(process.env.QUOTA_RATE_PER_IDR, 50);
export const PAID_GROUP_THRESHOLD_IDR = parsePositiveInt(process.env.PAID_GROUP_THRESHOLD_IDR, 30_000);
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const ORDER_EXPIRY_MINUTES = 15;

export const SERVER_PACKAGES: readonly TopupPackage[] = Object.freeze([
  {
    id: 'pkg_10k',
    label: 'Rp10.000',
    amount_idr: 10_000,
    quota_points: 10_000 * QUOTA_RATE_PER_IDR,
    description: 'Uji coba ringan API OpenPath',
    upgrades_to_paid: false,
  },
  {
    id: 'pkg_25k',
    label: 'Rp25.000',
    amount_idr: 25_000,
    quota_points: 25_000 * QUOTA_RATE_PER_IDR,
    description: 'Cocok untuk eksperimen & prototipe',
    upgrades_to_paid: false,
  },
  {
    id: 'pkg_30k',
    label: 'Rp30.000',
    amount_idr: 30_000,
    quota_points: 30_000 * QUOTA_RATE_PER_IDR,
    description: 'Memenuhi batas upgrade grup paid',
    upgrades_to_paid: true,
    recommended: true,
  },
  {
    id: 'pkg_50k',
    label: 'Rp50.000',
    amount_idr: 50_000,
    quota_points: 50_000 * QUOTA_RATE_PER_IDR,
    description: 'Pilihan populer developer harian',
    upgrades_to_paid: true,
  },
  {
    id: 'pkg_100k',
    label: 'Rp100.000',
    amount_idr: 100_000,
    quota_points: 100_000 * QUOTA_RATE_PER_IDR,
    description: 'Kapasitas stabil untuk aplikasi aktif',
    upgrades_to_paid: true,
  },
  {
    id: 'pkg_250k',
    label: 'Rp250.000',
    amount_idr: 250_000,
    quota_points: 250_000 * QUOTA_RATE_PER_IDR,
    description: 'Kebutuhan tim & beban produksi',
    upgrades_to_paid: true,
  },
]);

export interface RuntimeConfig {
  port: number;
  nodeEnv: string;
  paymentDatabaseUrl: string;
  newApiBaseUrl: string;
  newApiAdminToken: string;
  kaseraApiBase: string;
  kaseraApiKey: string;
  kaseraWebhookSecret: string;
  kaseraWebhookIps: string;
  sessionSecret: string;
  strictFraming: boolean;
  sandboxMode: boolean;
  quotaRatePerIdr: number;
  paidGroupThresholdIdr: number;
}

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_SANDBOX_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const newApiAdminToken = (env.NEWAPI_ADMIN_TOKEN ?? '').trim();
  const kaseraApiKey = (env.KASERA_API_KEY ?? '').trim();
  const configuredWebhookSecret = (env.KASERA_WEBHOOK_SECRET ?? '').trim();
  const paymentDatabaseUrl = (env.PAYMENT_DATABASE_URL ?? '').trim();
  const nodeEnv = (env.NODE_ENV ?? 'development').trim();

  const sandboxMode = !newApiAdminToken || !kaseraApiKey;

  return {
    port: parsePositiveInt(env.PORT, 3000),
    nodeEnv,
    paymentDatabaseUrl,
    newApiBaseUrl: (env.NEWAPI_BASE_URL ?? 'http://127.0.0.1:3000').trim().replace(/\/+$/, ''),
    newApiAdminToken,
    kaseraApiBase: (env.KASERA_API_BASE ?? 'https://pay.kasera.id').trim().replace(/\/+$/, ''),
    kaseraApiKey,
    kaseraWebhookSecret: configuredWebhookSecret || EPHEMERAL_SANDBOX_WEBHOOK_SECRET,
    kaseraWebhookIps: (env.KASERA_WEBHOOK_IPS ?? '').trim(),
    sessionSecret: (env.SESSION_SECRET ?? '').trim() || EPHEMERAL_SESSION_SECRET,
    strictFraming: env.SECURITY_STRICT_FRAMING === 'true' || (nodeEnv === 'production' && env.ALLOW_IFRAME_PREVIEW !== 'true'),
    sandboxMode,
    quotaRatePerIdr: parsePositiveInt(env.QUOTA_RATE_PER_IDR, QUOTA_RATE_PER_IDR),
    paidGroupThresholdIdr: parsePositiveInt(env.PAID_GROUP_THRESHOLD_IDR, PAID_GROUP_THRESHOLD_IDR),
  };
}
