import crypto from 'node:crypto';
import { Pool } from 'pg';
import type {
  AdminApiLogEntry,
  CreateOrderInput,
  OrderStatus,
  PaymentStore,
  ProcessedWebhookEntry,
  TopupLogEntry,
  TopupLogInput,
  TopupOrder,
  WebhookAuditEntry,
} from './types';
import { redactSensitive } from './security';

const MAX_AUDIT_ENTRIES = 120;

class AuditRingStore {
  private readonly adminLogs: AdminApiLogEntry[] = [];
  private readonly webhookAudits: WebhookAuditEntry[] = [];

  appendAdminApiLog(entry: Omit<AdminApiLogEntry, 'id' | 'timestamp'>): void {
    const sanitized = redactSensitive(entry) as Omit<AdminApiLogEntry, 'id' | 'timestamp'>;
    this.adminLogs.unshift({
      id: `adm_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...sanitized,
    });
    if (this.adminLogs.length > MAX_AUDIT_ENTRIES) {
      this.adminLogs.length = MAX_AUDIT_ENTRIES;
    }
  }

  listAdminApiLogs(limit = 40): AdminApiLogEntry[] {
    return this.adminLogs.slice(0, limit);
  }

  appendWebhookAudit(entry: Omit<WebhookAuditEntry, 'id' | 'timestamp'>): void {
    const sanitized = redactSensitive(entry) as Omit<WebhookAuditEntry, 'id' | 'timestamp'>;
    this.webhookAudits.unshift({
      id: `whk_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...sanitized,
    });
    if (this.webhookAudits.length > MAX_AUDIT_ENTRIES) {
      this.webhookAudits.length = MAX_AUDIT_ENTRIES;
    }
  }

  listWebhookAudits(limit = 40): WebhookAuditEntry[] {
    return this.webhookAudits.slice(0, limit);
  }
}

function mapPgOrder(row: Record<string, unknown>): TopupOrder {
  return {
    id: Number(row.id),
    email: String(row.email),
    amount_idr: Number(row.amount_idr),
    order_id: String(row.order_id),
    idempotency_key: row.idempotency_key ? String(row.idempotency_key) : '',
    kasera_payreq_id: row.kasera_payreq_id ? String(row.kasera_payreq_id) : null,
    qr_string: row.qr_string ? String(row.qr_string) : null,
    checkout_url: row.checkout_url ? String(row.checkout_url) : null,
    status: String(row.status) as OrderStatus,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    paid_at: row.paid_at ? (row.paid_at instanceof Date ? row.paid_at.toISOString() : String(row.paid_at)) : null,
  };
}

export class PostgresPaymentStore implements PaymentStore {
  public readonly mode = 'postgres' as const;
  private readonly pool: Pool;
  private readonly audit = new AuditRingStore();

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  }

  async findOrderById(orderId: string): Promise<TopupOrder | null> {
    const res = await this.pool.query(
      'SELECT id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at FROM topup_orders WHERE order_id = $1 LIMIT 1',
      [orderId]
    );
    return res.rows[0] ? mapPgOrder(res.rows[0]) : null;
  }

  async findOrderByKaseraId(kaseraId: string): Promise<TopupOrder | null> {
    const res = await this.pool.query(
      'SELECT id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at FROM topup_orders WHERE kasera_payreq_id = $1 LIMIT 1',
      [kaseraId]
    );
    return res.rows[0] ? mapPgOrder(res.rows[0]) : null;
  }

  async findOrderByIdempotencyKey(key: string): Promise<TopupOrder | null> {
    const res = await this.pool.query(
      'SELECT id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at FROM topup_orders WHERE idempotency_key = $1 LIMIT 1',
      [key]
    );
    return res.rows[0] ? mapPgOrder(res.rows[0]) : null;
  }

  async createOrder(input: CreateOrderInput): Promise<TopupOrder> {
    const res = await this.pool.query(
      `INSERT INTO topup_orders (email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at`,
      [
        input.email,
        input.amount_idr,
        input.order_id,
        input.idempotency_key,
        input.kasera_payreq_id,
        input.qr_string,
        input.checkout_url,
      ]
    );
    return mapPgOrder(res.rows[0]);
  }

  async listOrders(emailFilter?: string, limit = 50): Promise<TopupOrder[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    if (emailFilter && emailFilter.trim()) {
      const res = await this.pool.query(
        'SELECT id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at FROM topup_orders WHERE email = $1 ORDER BY created_at DESC LIMIT $2',
        [emailFilter.trim().toLowerCase(), safeLimit]
      );
      return res.rows.map(mapPgOrder);
    }
    const res = await this.pool.query(
      'SELECT id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at FROM topup_orders ORDER BY created_at DESC LIMIT $1',
      [safeLimit]
    );
    return res.rows.map(mapPgOrder);
  }

  async getTotalPaidIdrByEmail(email: string): Promise<number> {
    const res = await this.pool.query(
      "SELECT COALESCE(SUM(amount_idr), 0) AS total FROM topup_orders WHERE email = $1 AND status = 'paid'",
      [email.trim().toLowerCase()]
    );
    return Number(res.rows[0]?.total ?? 0);
  }

  async hasProcessedWebhook(eventId: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM processed_webhooks WHERE event_id = $1 LIMIT 1', [eventId]);
    return res.rowCount !== null && res.rowCount > 0;
  }

  async recordProcessedWebhook(eventId: string): Promise<boolean> {
    const res = await this.pool.query(
      'INSERT INTO processed_webhooks (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
      [eventId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async markOrderPaidWithWebhook(params: {
    eventId: string;
    orderId: string;
    email: string;
    amountIdr: number;
    ipAddress: string | null;
  }): Promise<{ alreadyProcessed: boolean; order: TopupOrder | null }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const insertedEvent = await client.query(
        'INSERT INTO processed_webhooks (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
        [params.eventId]
      );
      if ((insertedEvent.rowCount ?? 0) === 0) {
        await client.query('ROLLBACK');
        const existing = await this.findOrderById(params.orderId);
        return { alreadyProcessed: true, order: existing };
      }

      const updated = await client.query(
        `UPDATE topup_orders
         SET status = 'paid', paid_at = NOW()
         WHERE order_id = $1
         RETURNING id, email, amount_idr, order_id, idempotency_key, kasera_payreq_id, qr_string, checkout_url, status, created_at, paid_at`,
        [params.orderId]
      );

      await client.query(
        `INSERT INTO topup_log (email, amount_idr, order_id, event_id, status, ip_address)
         VALUES ($1, $2, $3, $4, 'paid', $5)
         ON CONFLICT (event_id) DO NOTHING`,
        [params.email, params.amountIdr, params.orderId, params.eventId, params.ipAddress]
      );

      await client.query('COMMIT');
      return { alreadyProcessed: false, order: updated.rows[0] ? mapPgOrder(updated.rows[0]) : null };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async appendTopupLog(input: TopupLogInput): Promise<TopupLogEntry> {
    const res = await this.pool.query(
      `INSERT INTO topup_log (email, amount_idr, order_id, event_id, status, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (event_id) DO UPDATE SET status = EXCLUDED.status
       RETURNING id, email, amount_idr, order_id, event_id, status, ip_address, created_at`,
      [input.email, input.amount_idr, input.order_id, input.event_id ?? null, input.status, input.ip_address]
    );
    const row = res.rows[0];
    return {
      id: Number(row.id),
      email: String(row.email),
      amount_idr: Number(row.amount_idr),
      order_id: String(row.order_id),
      event_id: row.event_id ? String(row.event_id) : null,
      status: String(row.status),
      ip_address: row.ip_address ? String(row.ip_address) : null,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  async listTopupLogs(limit = 50): Promise<TopupLogEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      'SELECT id, email, amount_idr, order_id, event_id, status, ip_address, created_at FROM topup_log ORDER BY created_at DESC LIMIT $1',
      [safeLimit]
    );
    return res.rows.map((row) => ({
      id: Number(row.id),
      email: String(row.email),
      amount_idr: Number(row.amount_idr),
      order_id: String(row.order_id),
      event_id: row.event_id ? String(row.event_id) : null,
      status: String(row.status),
      ip_address: row.ip_address ? String(row.ip_address) : null,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));
  }

  async listProcessedWebhooks(limit = 50): Promise<ProcessedWebhookEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      'SELECT event_id, processed_at FROM processed_webhooks ORDER BY processed_at DESC LIMIT $1',
      [safeLimit]
    );
    return res.rows.map((row) => ({
      event_id: String(row.event_id),
      processed_at: row.processed_at instanceof Date ? row.processed_at.toISOString() : String(row.processed_at),
    }));
  }

  appendAdminApiLog(entry: Omit<AdminApiLogEntry, 'id' | 'timestamp'>): void {
    this.audit.appendAdminApiLog(entry);
  }

  listAdminApiLogs(limit = 40): AdminApiLogEntry[] {
    return this.audit.listAdminApiLogs(limit);
  }

  appendWebhookAudit(entry: Omit<WebhookAuditEntry, 'id' | 'timestamp'>): void {
    this.audit.appendWebhookAudit(entry);
  }

  listWebhookAudits(limit = 40): WebhookAuditEntry[] {
    return this.audit.listWebhookAudits(limit);
  }
}

export class MemoryPaymentStore implements PaymentStore {
  public readonly mode = 'sandbox-memory' as const;
  private nextOrderId = 1;
  private nextLogId = 1;
  private readonly orders: TopupOrder[] = [];
  private readonly logs: TopupLogEntry[] = [];
  private readonly processedWebhooks = new Map<string, string>();
  private readonly audit = new AuditRingStore();

  constructor(seedDemoData = false) {
    if (seedDemoData) {
      const now = Date.now();
      const t1 = new Date(now - 3600 * 1000 * 18).toISOString();
      const t2 = new Date(now - 3600 * 1000 * 5).toISOString();
      const t3 = new Date(now - 3600 * 1000 * 2).toISOString();

      this.orders.push(
        {
          id: this.nextOrderId++,
          email: 'andi@openpath.web.id',
          amount_idr: 50_000,
          order_id: 'OP-20261221-A4F89C',
          idempotency_key: 'idem_seed_andi_0001',
          kasera_payreq_id: 'kpr_sbx_91a82f01',
          qr_string: '00020101021226620015ID.KASERA.SANDBOX01189360099900000000010215OP20261221A4F89C53033605405500005802ID5912OPENPATH PAY6007JAKARTA6304B12F',
          checkout_url: null,
          status: 'paid',
          created_at: t1,
          paid_at: t1,
        },
        {
          id: this.nextOrderId++,
          email: 'siti@openpath.web.id',
          amount_idr: 20_000,
          order_id: 'OP-20261221-C2E11B',
          idempotency_key: 'idem_seed_siti_0002',
          kasera_payreq_id: 'kpr_sbx_54c77d19',
          qr_string: '00020101021226620015ID.KASERA.SANDBOX01189360099900000000010215OP20261221C2E11B53033605405200005802ID5912OPENPATH PAY6007JAKARTA6304D92A',
          checkout_url: null,
          status: 'paid',
          created_at: t2,
          paid_at: t2,
        }
      );

      this.processedWebhooks.set('evt_kasera_seed_001', t1);
      this.processedWebhooks.set('evt_kasera_seed_002', t2);

      this.logs.push(
        {
          id: this.nextLogId++,
          email: 'siti@openpath.web.id',
          amount_idr: 20_000,
          order_id: 'OP-20261221-C2E11B',
          event_id: 'evt_kasera_seed_002',
          status: 'paid',
          ip_address: '103.18.210.44',
          created_at: t2,
        },
        {
          id: this.nextLogId++,
          email: 'andi@openpath.web.id',
          amount_idr: 50_000,
          order_id: 'OP-20261221-A4F89C',
          event_id: 'evt_kasera_seed_001',
          status: 'paid',
          ip_address: '103.18.210.44',
          created_at: t1,
        }
      );

      this.audit.appendWebhookAudit({
        event_id: 'evt_kasera_seed_002',
        order_id: 'OP-20261221-C2E11B',
        ip_address: '103.18.210.44',
        signature_valid: true,
        process_status: 'processed',
        detail: 'Pembayaran Rp20.000 diverifikasi, kuota +1.000.000 ditambahkan (grup tetap default).',
      });

      this.audit.appendAdminApiLog({
        method: 'PUT',
        endpoint: 'http://127.0.0.1:3000/api/user/',
        status_code: 200,
        duration_ms: 14,
        request_summary: { email: 'siti@openpath.web.id', quota_delta: 1_000_000, group: 'default' },
        response_summary: { success: true },
        headers_sanitized: { Authorization: 'Bearer ***', 'Content-Type': 'application/json' },
      });

      this.audit.appendWebhookAudit({
        event_id: 'evt_kasera_seed_001',
        order_id: 'OP-20261221-A4F89C',
        ip_address: '103.18.210.44',
        signature_valid: true,
        process_status: 'processed',
        detail: `Pembayaran Rp50.000 diverifikasi, kuota +2.500.000 ditambahkan, grup naik ke paid (${t3.slice(0, 10)}).`,
      });
    }
  }

  async findOrderById(orderId: string): Promise<TopupOrder | null> {
    const match = this.orders.find((o) => o.order_id === orderId);
    return match ? { ...match } : null;
  }

  async findOrderByKaseraId(kaseraId: string): Promise<TopupOrder | null> {
    const match = this.orders.find((o) => o.kasera_payreq_id === kaseraId);
    return match ? { ...match } : null;
  }

  async findOrderByIdempotencyKey(key: string): Promise<TopupOrder | null> {
    const match = this.orders.find((o) => o.idempotency_key === key);
    return match ? { ...match } : null;
  }

  async createOrder(input: CreateOrderInput): Promise<TopupOrder> {
    const order: TopupOrder = {
      id: this.nextOrderId++,
      email: input.email,
      amount_idr: input.amount_idr,
      order_id: input.order_id,
      idempotency_key: input.idempotency_key,
      kasera_payreq_id: input.kasera_payreq_id,
      qr_string: input.qr_string,
      checkout_url: input.checkout_url,
      status: 'pending',
      created_at: new Date().toISOString(),
      paid_at: null,
    };
    this.orders.unshift(order);
    return { ...order };
  }

  async listOrders(emailFilter?: string, limit = 50): Promise<TopupOrder[]> {
    const filtered = emailFilter && emailFilter.trim()
      ? this.orders.filter((o) => o.email === emailFilter.trim().toLowerCase())
      : this.orders;
    return filtered.slice(0, limit).map((o) => ({ ...o }));
  }

  async getTotalPaidIdrByEmail(email: string): Promise<number> {
    const target = email.trim().toLowerCase();
    return this.orders
      .filter((o) => o.email === target && o.status === 'paid')
      .reduce((acc, o) => acc + o.amount_idr, 0);
  }

  async hasProcessedWebhook(eventId: string): Promise<boolean> {
    return this.processedWebhooks.has(eventId);
  }

  async recordProcessedWebhook(eventId: string): Promise<boolean> {
    if (this.processedWebhooks.has(eventId)) return false;
    this.processedWebhooks.set(eventId, new Date().toISOString());
    return true;
  }

  async markOrderPaidWithWebhook(params: {
    eventId: string;
    orderId: string;
    email: string;
    amountIdr: number;
    ipAddress: string | null;
  }): Promise<{ alreadyProcessed: boolean; order: TopupOrder | null }> {
    if (this.processedWebhooks.has(params.eventId)) {
      const existing = await this.findOrderById(params.orderId);
      return { alreadyProcessed: true, order: existing };
    }

    const nowIso = new Date().toISOString();
    this.processedWebhooks.set(params.eventId, nowIso);

    const target = this.orders.find((o) => o.order_id === params.orderId);
    if (target) {
      target.status = 'paid';
      target.paid_at = nowIso;
    }

    await this.appendTopupLog({
      email: params.email,
      amount_idr: params.amountIdr,
      order_id: params.orderId,
      event_id: params.eventId,
      status: 'paid',
      ip_address: params.ipAddress,
    });

    return { alreadyProcessed: false, order: target ? { ...target } : null };
  }

  async appendTopupLog(input: TopupLogInput): Promise<TopupLogEntry> {
    if (input.event_id) {
      const existing = this.logs.find((l) => l.event_id === input.event_id);
      if (existing) {
        existing.status = input.status;
        return { ...existing };
      }
    }
    const entry: TopupLogEntry = {
      id: this.nextLogId++,
      email: input.email,
      amount_idr: input.amount_idr,
      order_id: input.order_id,
      event_id: input.event_id ?? null,
      status: input.status,
      ip_address: input.ip_address,
      created_at: new Date().toISOString(),
    };
    this.logs.unshift(entry);
    return { ...entry };
  }

  async listTopupLogs(limit = 50): Promise<TopupLogEntry[]> {
    return this.logs.slice(0, limit).map((l) => ({ ...l }));
  }

  async listProcessedWebhooks(limit = 50): Promise<ProcessedWebhookEntry[]> {
    const entries = Array.from(this.processedWebhooks.entries()).map(([event_id, processed_at]) => ({
      event_id,
      processed_at,
    }));
    entries.sort((a, b) => b.processed_at.localeCompare(a.processed_at));
    return entries.slice(0, limit);
  }

  appendAdminApiLog(entry: Omit<AdminApiLogEntry, 'id' | 'timestamp'>): void {
    this.audit.appendAdminApiLog(entry);
  }

  listAdminApiLogs(limit = 40): AdminApiLogEntry[] {
    return this.audit.listAdminApiLogs(limit);
  }

  appendWebhookAudit(entry: Omit<WebhookAuditEntry, 'id' | 'timestamp'>): void {
    this.audit.appendWebhookAudit(entry);
  }

  listWebhookAudits(limit = 40): WebhookAuditEntry[] {
    return this.audit.listWebhookAudits(limit);
  }
}
