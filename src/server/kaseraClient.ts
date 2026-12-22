import crypto from 'node:crypto';
import { isSafeHttpUrl, redactSensitive } from './security';

export interface KaseraTransactionResult {
  id: string;
  qr_string: string | null;
  checkout_url: string | null;
}

export interface KaseraClient {
  readonly mode: 'live' | 'sandbox';
  createTransaction(params: {
    amountIdr: number;
    description: string;
    externalId: string;
    orderId: string;
    idempotencyKey: string;
  }): Promise<KaseraTransactionResult>;
}

function buildSandboxQrisPayload(orderId: string, amountIdr: number): string {
  const cleanOrder = orderId.replace(/[^A-Z0-9]/gi, '').slice(0, 18);
  const amountStr = String(amountIdr);
  const body = `00020101021226620015ID.KASERA.SANDBOX01189360099900000000010215${cleanOrder}530336054${String(amountStr.length).padStart(2, '0')}${amountStr}5802ID5912OPENPATH PAY6007JAKARTA6304`;
  const crc = crypto.createHash('sha256').update(body).digest('hex').slice(0, 4).toUpperCase();
  return `${body}${crc}`;
}

export class HttpKaseraClient implements KaseraClient {
  public readonly mode = 'live' as const;
  private readonly apiBase: string;
  private readonly apiKey: string;

  constructor(apiBase: string, apiKey: string) {
    this.apiBase = apiBase.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  async createTransaction(params: {
    amountIdr: number;
    description: string;
    externalId: string;
    orderId: string;
    idempotencyKey: string;
  }): Promise<KaseraTransactionResult> {
    const endpoint = `${this.apiBase}/v1/transactions`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Idempotency-Key': params.idempotencyKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        amount: params.amountIdr,
        description: params.description,
        external_id: params.externalId,
        order_id: params.orderId,
      }),
      signal: AbortSignal.timeout(12_000),
    });

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const safeMsg = redactSensitive(String(data.message ?? data.error ?? 'Gagal membuat transaksi Kasera Pay.'));
      throw new Error(typeof safeMsg === 'string' ? safeMsg : 'Gagal membuat transaksi Kasera Pay.');
    }

    const nested = (data.data && typeof data.data === 'object' ? data.data : data) as Record<string, unknown>;
    const rawCheckout = typeof nested.checkout_url === 'string' ? nested.checkout_url : null;

    return {
      id: String(nested.id ?? `kpr_${crypto.randomBytes(6).toString('hex')}`),
      qr_string: typeof nested.qr_string === 'string' ? nested.qr_string : null,
      checkout_url: rawCheckout && isSafeHttpUrl(rawCheckout) ? rawCheckout : null,
    };
  }
}

export class SandboxKaseraClient implements KaseraClient {
  public readonly mode = 'sandbox' as const;

  async createTransaction(params: {
    amountIdr: number;
    description: string;
    externalId: string;
    orderId: string;
    idempotencyKey: string;
  }): Promise<KaseraTransactionResult> {
    const deterministicHash = crypto
      .createHash('sha256')
      .update(`${params.idempotencyKey}:${params.orderId}`)
      .digest('hex')
      .slice(0, 10);

    return {
      id: `kpr_sbx_${deterministicHash}`,
      qr_string: buildSandboxQrisPayload(params.orderId, params.amountIdr),
      checkout_url: null,
    };
  }
}
