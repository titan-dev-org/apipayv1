import crypto from 'node:crypto';
import type {
  AdminApiLogEntry,
  PaymentStore,
  ProcessedWebhookEntry,
  PublicNewApiUserSummary,
  TopupLogEntry,
  TopupOrder,
  WebhookAuditEntry,
} from './types';
import type { RuntimeConfig } from './config';
import type { NewApiClient } from './newApiClient';
import type { KaseraClient } from './kaseraClient';
import {
  calculateQuotaFromIdr,
  generateOrderId,
  isValidEmail,
  isValidIdempotencyKey,
  matchesAllowedWebhookIp,
  normalizeEmail,
  redactString,
  shouldUpgradeGroup,
  signKaseraWebhook,
  validatePackageSelection,
  verifyKaseraSignature,
} from './security';

export interface ServiceResult<T> {
  status: number;
  body: T;
  headers?: Record<string, string>;
}

export class PaymentService {
  private readonly store: PaymentStore;
  private readonly newApi: NewApiClient;
  private readonly kasera: KaseraClient;
  private readonly config: RuntimeConfig;

  constructor(deps: {
    store: PaymentStore;
    newApi: NewApiClient;
    kasera: KaseraClient;
    config: RuntimeConfig;
  }) {
    this.store = deps.store;
    this.newApi = deps.newApi;
    this.kasera = deps.kasera;
    this.config = deps.config;
  }

  async validateEmailAccount(rawEmail: unknown): Promise<ServiceResult<PublicNewApiUserSummary | { error: string }>> {
    if (!isValidEmail(rawEmail)) {
      return { status: 400, body: { error: 'Format email tidak valid.' } };
    }

    const email = normalizeEmail(rawEmail);
    try {
      const user = await this.newApi.findUserByEmail(email);
      if (!user) {
        return {
          status: 404,
          body: { error: 'Email belum terdaftar di OpenPath. Pastikan akun sudah dibuat terlebih dahulu.' },
        };
      }

      const totalPaidIdr = await this.store.getTotalPaidIdrByEmail(email);
      const remaining = Math.max(0, this.config.paidGroupThresholdIdr - totalPaidIdr);

      return {
        status: 200,
        body: {
          found: true,
          username: user.username,
          email: user.email,
          group: user.group,
          quota: user.quota,
          total_paid_idr: totalPaidIdr,
          remaining_for_paid_idr: user.group === 'paid' ? 0 : remaining,
        },
      };
    } catch (error) {
      const msg = redactString(error instanceof Error ? error.message : 'Gagal memeriksa akun.');
      return { status: 502, body: { error: msg } };
    }
  }

  async createTopupOrder(params: {
    payload: unknown;
    idempotencyKeyHeader?: string;
    ipAddress: string;
  }): Promise<ServiceResult<{ order: TopupOrder; idempotent_replay: boolean; quota_preview: number } | { error: string }>> {
    if (!params.payload || typeof params.payload !== 'object') {
      return { status: 400, body: { error: 'Permintaan tidak valid.' } };
    }

    const record = params.payload as Record<string, unknown>;
    if (!isValidEmail(record.email)) {
      return { status: 400, body: { error: 'Format email tidak valid.' } };
    }

    const pkgCheck = validatePackageSelection(record);
    if (!pkgCheck.ok) {
      return { status: 400, body: { error: pkgCheck.error } };
    }

    const email = normalizeEmail(record.email);
    const idempotencyKeyRaw = params.idempotencyKeyHeader ?? (typeof record.idempotency_key === 'string' ? record.idempotency_key : '');
    const idempotencyKey = isValidIdempotencyKey(idempotencyKeyRaw)
      ? idempotencyKeyRaw.trim()
      : crypto.randomUUID();

    // Idempotensi create payment: retry dengan key sama tidak membuat tagihan baru
    const existingOrder = await this.store.findOrderByIdempotencyKey(idempotencyKey);
    if (existingOrder) {
      return {
        status: 200,
        headers: { 'Idempotent-Replay': 'true' },
        body: {
          order: existingOrder,
          idempotent_replay: true,
          quota_preview: calculateQuotaFromIdr(existingOrder.amount_idr, this.config.quotaRatePerIdr),
        },
      };
    }

    try {
      const user = await this.newApi.findUserByEmail(email);
      if (!user) {
        return {
          status: 404,
          body: { error: 'Email akun OpenPath tidak ditemukan.' },
        };
      }

      const orderId = generateOrderId();
      const kaseraResult = await this.kasera.createTransaction({
        amountIdr: pkgCheck.pkg.amount_idr,
        description: 'Top-up OpenPath',
        externalId: email,
        orderId,
        idempotencyKey,
      });

      const order = await this.store.createOrder({
        email,
        amount_idr: pkgCheck.pkg.amount_idr,
        order_id: orderId,
        idempotency_key: idempotencyKey,
        kasera_payreq_id: kaseraResult.id,
        qr_string: kaseraResult.qr_string,
        checkout_url: kaseraResult.checkout_url,
      });

      await this.store.appendTopupLog({
        email,
        amount_idr: order.amount_idr,
        order_id: order.order_id,
        event_id: null,
        status: 'pending',
        ip_address: params.ipAddress,
      });

      return {
        status: 201,
        body: {
          order,
          idempotent_replay: false,
          quota_preview: calculateQuotaFromIdr(order.amount_idr, this.config.quotaRatePerIdr),
        },
      };
    } catch (error) {
      const msg = redactString(error instanceof Error ? error.message : 'Gagal membuat tagihan pembayaran.');
      return { status: 502, body: { error: msg } };
    }
  }

  async processKaseraWebhook(params: {
    rawBody: string | Buffer;
    signatureHeader?: string;
    ipAddress: string;
    nowSeconds?: number;
  }): Promise<ServiceResult<{ received: boolean; status: string; message: string }>> {
    // Opsional whitelist IP Kasera Pay
    if (!matchesAllowedWebhookIp(params.ipAddress, this.config.kaseraWebhookIps)) {
      this.store.appendWebhookAudit({
        event_id: null,
        order_id: null,
        ip_address: params.ipAddress,
        signature_valid: false,
        process_status: 'rejected_ip',
        detail: 'IP pengirim webhook tidak berada dalam daftar izin.',
      });
      return { status: 403, body: { received: false, status: 'rejected_ip', message: 'Akses ditolak.' } };
    }

    const sigResult = verifyKaseraSignature(params.rawBody, params.signatureHeader, this.config.kaseraWebhookSecret, {
      nowSeconds: params.nowSeconds,
      toleranceSeconds: 300,
    });

    if (!sigResult.valid) {
      this.store.appendWebhookAudit({
        event_id: null,
        order_id: null,
        ip_address: params.ipAddress,
        signature_valid: false,
        process_status: 'rejected_signature',
        detail: sigResult.reason ?? 'Signature webhook tidak valid.',
      });
      return { status: 400, body: { received: false, status: 'invalid_signature', message: 'Signature webhook tidak valid.' } };
    }

    let payload: Record<string, unknown>;
    try {
      const text = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : params.rawBody;
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid JSON object');
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      this.store.appendWebhookAudit({
        event_id: null,
        order_id: null,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'rejected_payload',
        detail: 'Body webhook bukan JSON yang valid.',
      });
      return { status: 400, body: { received: false, status: 'invalid_payload', message: 'Payload tidak valid.' } };
    }

    const eventId = typeof payload.event_id === 'string' && payload.event_id.trim()
      ? payload.event_id.trim().slice(0, 100)
      : '';
    const eventType = typeof payload.event === 'string' ? payload.event.trim() : '';

    if (!eventId) {
      this.store.appendWebhookAudit({
        event_id: null,
        order_id: null,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'rejected_payload',
        detail: 'Field event_id tidak ditemukan.',
      });
      return { status: 400, body: { received: false, status: 'missing_event_id', message: 'event_id wajib diisi.' } };
    }

    // Cek idempotensi terlebih dahulu
    if (await this.store.hasProcessedWebhook(eventId)) {
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: typeof payload.order_id === 'string' ? payload.order_id : null,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'duplicate_ignored',
        detail: 'event_id sudah pernah diproses sebelumnya (idempoten, return 200).',
      });
      return { status: 200, body: { received: true, status: 'already_processed', message: 'Event sudah diproses.' } };
    }

    if (eventType && eventType !== 'payment.paid') {
      await this.store.recordProcessedWebhook(eventId);
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: typeof payload.order_id === 'string' ? payload.order_id : null,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'ignored_event',
        detail: `Event ${eventType} diabaikan karena bukan payment.paid.`,
      });
      return { status: 200, body: { received: true, status: 'ignored', message: 'Event diabaikan.' } };
    }

    const orderData = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
    const orderId = typeof orderData.order_id === 'string' ? orderData.order_id.trim() : '';
    const kaseraId = typeof orderData.id === 'string' ? orderData.id.trim() : '';
    const externalId = typeof orderData.external_id === 'string' ? normalizeEmail(orderData.external_id) : '';
    const payloadAmount = Number(orderData.amount);

    const storedOrder = orderId
      ? await this.store.findOrderById(orderId)
      : kaseraId
        ? await this.store.findOrderByKaseraId(kaseraId)
        : null;

    if (!storedOrder) {
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: orderId || kaseraId || null,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'rejected_order_not_found',
        detail: 'Order tidak ditemukan pada tabel topup_orders.',
      });
      return { status: 400, body: { received: false, status: 'order_not_found', message: 'Order tidak ditemukan.' } };
    }

    if (externalId && externalId !== storedOrder.email) {
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: storedOrder.order_id,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'rejected_email_mismatch',
        detail: 'external_id pada payload tidak cocok dengan email pemilik order.',
      });
      return { status: 400, body: { received: false, status: 'email_mismatch', message: 'Identitas order tidak cocok.' } };
    }

    // KRITIS: Jangan percaya amount dari webhook; wajib cocokkan dengan nominal di topup_orders
    if (!Number.isFinite(payloadAmount) || payloadAmount !== storedOrder.amount_idr) {
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: storedOrder.order_id,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'rejected_amount_mismatch',
        detail: `Nominal webhook (${Number.isFinite(payloadAmount) ? payloadAmount : 'invalid'}) tidak cocok dengan topup_orders (${storedOrder.amount_idr}).`,
      });
      return { status: 400, body: { received: false, status: 'amount_mismatch', message: 'Nominal pembayaran tidak cocok.' } };
    }

    // 1. Cari user di New API via Admin API loopback
    let user;
    try {
      user = await this.newApi.findUserByEmail(storedOrder.email);
      if (!user) {
        this.store.appendWebhookAudit({
          event_id: eventId,
          order_id: storedOrder.order_id,
          ip_address: params.ipAddress,
          signature_valid: true,
          process_status: 'error_user_missing',
          detail: 'User tidak ditemukan di New API saat akan menambah kuota.',
        });
        return { status: 502, body: { received: false, status: 'user_not_found', message: 'Gagal memproses akun tujuan.' } };
      }

      // 2. Hitung kuota & evaluasi kenaikan grup default -> paid (>= Rp30.000)
      const quotaDelta = calculateQuotaFromIdr(storedOrder.amount_idr, this.config.quotaRatePerIdr);
      const previousPaidTotal = await this.store.getTotalPaidIdrByEmail(storedOrder.email);
      const projectedTotal = storedOrder.status === 'paid' ? previousPaidTotal : previousPaidTotal + storedOrder.amount_idr;
      const nextGroup = shouldUpgradeGroup(user.group, projectedTotal, this.config.paidGroupThresholdIdr)
        ? 'paid'
        : user.group;

      // 3. Tandai transaksi & event_id secara atomik sebelum/bersamaan update kuota
      const committed = await this.store.markOrderPaidWithWebhook({
        eventId,
        orderId: storedOrder.order_id,
        email: storedOrder.email,
        amountIdr: storedOrder.amount_idr,
        ipAddress: params.ipAddress,
      });

      if (committed.alreadyProcessed) {
        return { status: 200, body: { received: true, status: 'already_processed', message: 'Event sudah diproses.' } };
      }

      const upgradedUser = await this.newApi.addQuotaAndMaybeUpgradeGroup({
        user,
        quotaDelta,
        nextGroup,
      });

      const upgradeNote = nextGroup !== user.group ? ` Grup naik dari ${user.group} ke ${upgradedUser.group}.` : ` Grup tetap ${upgradedUser.group}.`;
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: storedOrder.order_id,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'processed',
        detail: `Pembayaran Rp${storedOrder.amount_idr.toLocaleString('id-ID')} diverifikasi, kuota +${quotaDelta.toLocaleString('id-ID')} ditambahkan.${upgradeNote}`,
      });

      return {
        status: 200,
        body: {
          received: true,
          status: 'processed',
          message: 'Pembayaran berhasil diproses.',
        },
      };
    } catch (error) {
      this.store.appendWebhookAudit({
        event_id: eventId,
        order_id: storedOrder.order_id,
        ip_address: params.ipAddress,
        signature_valid: true,
        process_status: 'error_upstream',
        detail: redactString(error instanceof Error ? error.message : 'Gagal memperbarui kuota di New API.'),
      });
      return { status: 502, body: { received: false, status: 'upstream_error', message: 'Gagal memproses kredit saldo.' } };
    }
  }

  async getOrderStatus(orderId: string): Promise<ServiceResult<{ order: TopupOrder; user: PublicNewApiUserSummary | null } | { error: string }>> {
    const cleanId = orderId.trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanId)) {
      return { status: 400, body: { error: 'ID order tidak valid.' } };
    }

    const order = await this.store.findOrderById(cleanId);
    if (!order) {
      return { status: 404, body: { error: 'Order tidak ditemukan.' } };
    }

    let userSummary: PublicNewApiUserSummary | null = null;
    try {
      const user = await this.newApi.findUserByEmail(order.email);
      if (user) {
        const totalPaid = await this.store.getTotalPaidIdrByEmail(order.email);
        userSummary = {
          found: true,
          username: user.username,
          email: user.email,
          group: user.group,
          quota: user.quota,
          total_paid_idr: totalPaid,
          remaining_for_paid_idr: user.group === 'paid' ? 0 : Math.max(0, this.config.paidGroupThresholdIdr - totalPaid),
        };
      }
    } catch {
      userSummary = null;
    }

    return { status: 200, body: { order, user: userSummary } };
  }

  async listOrders(emailFilter?: string): Promise<TopupOrder[]> {
    return this.store.listOrders(emailFilter, 60);
  }

  async getAuditSnapshot(): Promise<{
    store_mode: 'postgres' | 'sandbox-memory';
    newapi_mode: 'live-loopback' | 'sandbox';
    kasera_mode: 'live' | 'sandbox';
    topup_orders: TopupOrder[];
    topup_log: TopupLogEntry[];
    processed_webhooks: ProcessedWebhookEntry[];
    admin_api_logs: AdminApiLogEntry[];
    webhook_audits: WebhookAuditEntry[];
  }> {
    const [orders, logs, processed] = await Promise.all([
      this.store.listOrders(undefined, 50),
      this.store.listTopupLogs(50),
      this.store.listProcessedWebhooks(50),
    ]);

    return {
      store_mode: this.store.mode,
      newapi_mode: this.newApi.mode,
      kasera_mode: this.kasera.mode,
      topup_orders: orders,
      topup_log: logs,
      processed_webhooks: processed,
      admin_api_logs: this.store.listAdminApiLogs(40),
      webhook_audits: this.store.listWebhookAudits(40),
    };
  }

  async runSandboxWebhookScenario(params: {
    orderId: string;
    scenario: 'valid' | 'duplicate' | 'invalid_signature' | 'expired_timestamp' | 'amount_mismatch';
    customEventId?: string;
    ipAddress: string;
  }): Promise<ServiceResult<unknown>> {
    if (!this.config.sandboxMode) {
      return { status: 404, body: { error: 'Fitur sandbox dinonaktifkan di mode produksi.' } };
    }

    const order = await this.store.findOrderById(params.orderId);
    if (!order) {
      return { status: 404, body: { error: 'Order tidak ditemukan.' } };
    }

    const eventId = params.customEventId?.trim() || `evt_sbx_${order.order_id.replace(/[^A-Z0-9]/g, '')}_paid`;
    const payloadAmount = params.scenario === 'amount_mismatch' ? Math.max(1000, order.amount_idr - 5000) : order.amount_idr;

    const rawBody = JSON.stringify({
      event_id: eventId,
      event: 'payment.paid',
      data: {
        id: order.kasera_payreq_id,
        order_id: order.order_id,
        external_id: order.email,
        amount: payloadAmount,
      },
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const timestamp = params.scenario === 'expired_timestamp' ? nowSec - 420 : nowSec;
    const secret = params.scenario === 'invalid_signature' ? 'wrong_signing_secret_for_test' : this.config.kaseraWebhookSecret;
    const signatureHeader = signKaseraWebhook(rawBody, secret, timestamp);

    const webhookResult = await this.processKaseraWebhook({
      rawBody,
      signatureHeader,
      ipAddress: params.ipAddress,
      nowSeconds: nowSec,
    });

    return {
      status: webhookResult.status,
      body: {
        scenario: params.scenario,
        event_id: eventId,
        sent_amount: payloadAmount,
        stored_amount: order.amount_idr,
        signature_header_preview: `${signatureHeader.slice(0, 28)}…`,
        webhook_http_status: webhookResult.status,
        result: webhookResult.body,
      },
    };
  }
}
