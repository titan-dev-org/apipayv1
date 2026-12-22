import type {
  AuditSnapshot,
  SandboxWebhookResponse,
  ServiceMeta,
  TopupOrder,
  VerifiedUser,
} from './types';

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string; message?: string };
    return data.error || data.message || fallback;
  } catch {
    return fallback;
  }
}

export async function fetchServiceMeta(): Promise<ServiceMeta> {
  const res = await fetch('/api/meta', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, 'Gagal memuat konfigurasi layanan.'));
  return (await res.json()) as ServiceMeta;
}

export async function fetchCsrfToken(): Promise<string> {
  const res = await fetch('/api/csrf', { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, 'Gagal menginisialisasi sesi keamanan.'));
  const data = (await res.json()) as { csrf_token: string };
  return data.csrf_token;
}

export async function validateAccountEmail(email: string): Promise<VerifiedUser> {
  const res = await fetch('/api/users/validate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Email tidak ditemukan atau tidak valid.'));
  }
  return (await res.json()) as VerifiedUser;
}

export async function createPaymentOrder(params: {
  email: string;
  packageId: string;
  csrfToken: string;
  idempotencyKey: string;
}): Promise<{ order: TopupOrder; idempotent_replay: boolean; quota_preview: number }> {
  const res = await fetch('/api/payments/create', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
      'Idempotency-Key': params.idempotencyKey,
    },
    // Client hanya mengirim email dan package_id — nominal ditentukan server
    body: JSON.stringify({
      email: params.email,
      package_id: params.packageId,
    }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Gagal membuat tagihan pembayaran.'));
  }
  return (await res.json()) as { order: TopupOrder; idempotent_replay: boolean; quota_preview: number };
}

export async function fetchOrderStatus(orderId: string): Promise<{ order: TopupOrder; user: VerifiedUser | null }> {
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Order tidak ditemukan.'));
  }
  return (await res.json()) as { order: TopupOrder; user: VerifiedUser | null };
}

export async function fetchOrders(emailFilter?: string): Promise<TopupOrder[]> {
  const query = emailFilter?.trim() ? `?email=${encodeURIComponent(emailFilter.trim())}` : '';
  const res = await fetch(`/api/orders${query}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, 'Gagal memuat riwayat transaksi.'));
  const data = (await res.json()) as { orders: TopupOrder[] };
  return data.orders;
}

export async function fetchAuditSnapshot(): Promise<AuditSnapshot> {
  const res = await fetch('/api/audit', { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, 'Gagal memuat log audit.'));
  return (await res.json()) as AuditSnapshot;
}

export async function triggerSandboxWebhook(params: {
  orderId: string;
  scenario: 'valid' | 'duplicate' | 'invalid_signature' | 'expired_timestamp' | 'amount_mismatch';
  eventId?: string;
}): Promise<SandboxWebhookResponse> {
  const res = await fetch('/api/sandbox/webhook', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      order_id: params.orderId,
      scenario: params.scenario,
      event_id: params.eventId,
    }),
  });
  const data = (await res.json()) as SandboxWebhookResponse;
  if (!data || typeof data !== 'object' || !('webhook_http_status' in data)) {
    throw new Error('Gagal menjalankan simulasi webhook.');
  }
  return data;
}

export function generateClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}
