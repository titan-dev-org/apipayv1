import crypto from 'node:crypto';
import type { TopupPackage } from './types';
import {
  PAID_GROUP_THRESHOLD_IDR,
  QUOTA_RATE_PER_IDR,
  SERVER_PACKAGES,
  WEBHOOK_TOLERANCE_SECONDS,
} from './config';

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;

const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'x-internal-token',
  'x-api-key',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

export function redactString(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/\bkp_(?:test|live)_[A-Za-z0-9_-]+/g, 'kp_***')
    .replace(/\bwhsec_[A-Za-z0-9_-]+/g, 'whsec_***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi, '$1***$3');
}

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') return redactString(value);
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1));

  const output: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const lowerKey = key.toLowerCase();
    if (
      SENSITIVE_HEADER_KEYS.has(lowerKey) ||
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('password') ||
      lowerKey === 'api_key' ||
      lowerKey === 'apikey'
    ) {
      output[key] = typeof val === 'string' && /^bearer\s+/i.test(val) ? 'Bearer ***' : '***';
    } else {
      output[key] = redactSensitive(val, depth + 1);
    }
  }
  return output;
}

export function isValidEmail(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  if (trimmed.includes('..')) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidIdempotencyKey(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return IDEMPOTENCY_KEY_REGEX.test(raw.trim());
}

export function isLoopbackUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function findServerPackageById(packageId: string, catalog: readonly TopupPackage[] = SERVER_PACKAGES): TopupPackage | null {
  return catalog.find((pkg) => pkg.id === packageId) ?? null;
}

export function validatePackageSelection(
  payload: unknown,
  catalog: readonly TopupPackage[] = SERVER_PACKAGES
): { ok: true; pkg: TopupPackage } | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Payload permintaan tidak valid.' };
  }

  const record = payload as Record<string, unknown>;
  const packageId = typeof record.package_id === 'string' ? record.package_id.trim() : '';

  if (!packageId) {
    return { ok: false, error: 'ID paket wajib dipilih.' };
  }

  const matched = findServerPackageById(packageId, catalog);
  if (!matched) {
    return { ok: false, error: 'Paket top-up tidak ditemukan atau tidak valid.' };
  }

  if (matched.amount_idr < 10_000) {
    return { ok: false, error: 'Nominal minimal top-up adalah Rp10.000.' };
  }

  // Tolak manipulasi harga dari client jika mengirim field amount yang tidak cocok
  if (record.amount !== undefined && record.amount !== null) {
    const clientAmount = Number(record.amount);
    if (!Number.isFinite(clientAmount) || clientAmount !== matched.amount_idr) {
      return { ok: false, error: 'Nominal ditentukan oleh server berdasarkan ID paket dan tidak dapat diubah.' };
    }
  }
  if (record.amount_idr !== undefined && record.amount_idr !== null) {
    const clientAmountIdr = Number(record.amount_idr);
    if (!Number.isFinite(clientAmountIdr) || clientAmountIdr !== matched.amount_idr) {
      return { ok: false, error: 'Nominal ditentukan oleh server berdasarkan ID paket dan tidak dapat diubah.' };
    }
  }

  return { ok: true, pkg: matched };
}

export function calculateQuotaFromIdr(amountIdr: number, ratePerIdr: number = QUOTA_RATE_PER_IDR): number {
  if (!Number.isFinite(amountIdr) || amountIdr <= 0) return 0;
  return Math.floor(amountIdr * ratePerIdr);
}

export function shouldUpgradeGroup(
  currentGroup: string,
  totalPaidIdr: number,
  thresholdIdr: number = PAID_GROUP_THRESHOLD_IDR
): boolean {
  return currentGroup.trim().toLowerCase() === 'default' && totalPaidIdr >= thresholdIdr;
}

export function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  const cleanExpected = expectedHex.trim().toLowerCase();
  const cleanActual = actualHex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(cleanExpected) || !/^[0-9a-f]+$/.test(cleanActual)) return false;
  if (cleanExpected.length !== cleanActual.length) return false;
  try {
    const bufA = Buffer.from(cleanExpected, 'hex');
    const bufB = Buffer.from(cleanActual, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function parseKaseraSignatureHeader(headerValue: string): { timestamp: number; signatures: string[] } | null {
  if (!headerValue || typeof headerValue !== 'string') return null;

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of headerValue.split(',')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();

    if (key === 't') {
      if (!/^\d{9,13}$/.test(val)) return null;
      timestamp = Number.parseInt(val, 10);
    } else if (key === 'v1' && val.length > 0) {
      signatures.push(val);
    }
  }

  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

export function signKaseraWebhook(rawBody: string | Buffer, secret: string, timestamp?: number): string {
  const ts = timestamp ?? Math.floor(Date.now() / 1000);
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const digest = crypto.createHmac('sha256', secret).update(`${ts}.${bodyStr}`).digest('hex');
  return `t=${ts},v1=${digest}`;
}

export function verifyKaseraSignature(
  rawBody: string | Buffer,
  headerValue: string | undefined,
  secret: string,
  options?: { nowSeconds?: number; toleranceSeconds?: number }
): { valid: boolean; reason?: string; timestamp?: number } {
  if (!secret) {
    return { valid: false, reason: 'Webhook secret belum dikonfigurasi.' };
  }
  if (!headerValue) {
    return { valid: false, reason: 'Header Kasera-Signature-V1 tidak ditemukan.' };
  }

  const parsed = parseKaseraSignatureHeader(headerValue);
  if (!parsed) {
    return { valid: false, reason: 'Format header Kasera-Signature-V1 tidak valid.' };
  }

  const now = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options?.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;

  if (Math.abs(now - parsed.timestamp) > tolerance) {
    return { valid: false, reason: `Timestamp webhook melewati batas toleransi ${tolerance} detik.`, timestamp: parsed.timestamp };
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const expected = crypto.createHmac('sha256', secret).update(`${parsed.timestamp}.${bodyStr}`).digest('hex');

  // Bandingkan semua entri v1 dengan timingSafeEqual (ekuivalen hash_equals)
  let matched = false;
  for (const sig of parsed.signatures) {
    if (timingSafeHexEqual(expected, sig)) {
      matched = true;
    }
  }

  if (!matched) {
    return { valid: false, reason: 'Signature HMAC-SHA256 tidak cocok.', timestamp: parsed.timestamp };
  }

  return { valid: true, timestamp: parsed.timestamp };
}

export function createCsrfToken(sessionNonce: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`csrf:${sessionNonce}`).digest('hex');
}

export function verifyCsrfToken(token: string | undefined, sessionNonce: string | undefined, secret: string): boolean {
  if (!token || !sessionNonce || !secret) return false;
  const expected = createCsrfToken(sessionNonce, secret);
  return timingSafeHexEqual(expected, token);
}

export function extractClientIp(headers: Record<string, string | string[] | undefined>, remoteAddress?: string): string {
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 45);
  }
  const forwarded = headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof rawForwarded === 'string' && rawForwarded.trim()) {
    const first = rawForwarded.split(',')[0]?.trim();
    if (first) return first.slice(0, 45);
  }
  return (remoteAddress ?? '127.0.0.1').replace(/^::ffff:/, '').slice(0, 45);
}

export function matchesAllowedWebhookIp(ip: string, allowlistRaw: string): boolean {
  const normalizedIp = ip.replace(/^::ffff:/, '').trim();
  if (!allowlistRaw.trim()) return true;
  const allowed = allowlistRaw
    .split(',')
    .map((entry) => entry.trim().replace(/^::ffff:/, ''))
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(normalizedIp);
}

export class InMemoryRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  check(key: string, nowMs: number = Date.now()): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const cutoff = nowMs - this.windowMs;
    const prev = this.hits.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      this.hits.set(key, active);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    active.push(nowMs);
    this.hits.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }
}

export function generateOrderId(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `OP-${y}${m}${d}-${rand}`;
}

export function formatIdr(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}
