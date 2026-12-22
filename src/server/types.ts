export type OrderStatus = 'pending' | 'paid' | 'expired' | 'failed';

export interface TopupPackage {
  id: string;
  label: string;
  amount_idr: number;
  quota_points: number;
  description: string;
  upgrades_to_paid: boolean;
  recommended?: boolean;
}

export interface TopupOrder {
  id: number;
  email: string;
  amount_idr: number;
  order_id: string;
  idempotency_key: string;
  kasera_payreq_id: string | null;
  qr_string: string | null;
  checkout_url: string | null;
  status: OrderStatus;
  created_at: string;
  paid_at: string | null;
}

export interface TopupLogEntry {
  id: number;
  email: string;
  amount_idr: number;
  order_id: string;
  event_id: string | null;
  status: string;
  ip_address: string | null;
  created_at: string;
}

export interface ProcessedWebhookEntry {
  event_id: string;
  processed_at: string;
}

export interface AdminApiLogEntry {
  id: string;
  timestamp: string;
  method: 'GET' | 'PUT';
  endpoint: string;
  status_code: number;
  duration_ms: number;
  request_summary: Record<string, unknown>;
  response_summary: Record<string, unknown>;
  headers_sanitized: Record<string, string>;
}

export interface WebhookAuditEntry {
  id: string;
  timestamp: string;
  event_id: string | null;
  order_id: string | null;
  ip_address: string;
  signature_valid: boolean;
  process_status: string;
  detail: string;
}

export interface NewApiUserRecord {
  id: number;
  username: string;
  email: string;
  quota: number;
  group: string;
}

export interface PublicNewApiUserSummary {
  found: boolean;
  username: string;
  email: string;
  group: string;
  quota: number;
  total_paid_idr: number;
  remaining_for_paid_idr: number;
}

export interface CreateOrderInput {
  email: string;
  amount_idr: number;
  order_id: string;
  idempotency_key: string;
  kasera_payreq_id: string | null;
  qr_string: string | null;
  checkout_url: string | null;
}

export interface TopupLogInput {
  email: string;
  amount_idr: number;
  order_id: string;
  event_id?: string | null;
  status: string;
  ip_address: string | null;
}

export interface PaymentStore {
  readonly mode: 'postgres' | 'sandbox-memory';
  findOrderById(orderId: string): Promise<TopupOrder | null>;
  findOrderByKaseraId(kaseraId: string): Promise<TopupOrder | null>;
  findOrderByIdempotencyKey(key: string): Promise<TopupOrder | null>;
  createOrder(input: CreateOrderInput): Promise<TopupOrder>;
  listOrders(emailFilter?: string, limit?: number): Promise<TopupOrder[]>;
  getTotalPaidIdrByEmail(email: string): Promise<number>;
  markOrderPaidWithWebhook(params: {
    eventId: string;
    orderId: string;
    email: string;
    amountIdr: number;
    ipAddress: string | null;
  }): Promise<{ alreadyProcessed: boolean; order: TopupOrder | null }>;
  hasProcessedWebhook(eventId: string): Promise<boolean>;
  recordProcessedWebhook(eventId: string): Promise<boolean>;
  appendTopupLog(input: TopupLogInput): Promise<TopupLogEntry>;
  listTopupLogs(limit?: number): Promise<TopupLogEntry[]>;
  listProcessedWebhooks(limit?: number): Promise<ProcessedWebhookEntry[]>;
  appendAdminApiLog(entry: Omit<AdminApiLogEntry, 'id' | 'timestamp'>): void;
  listAdminApiLogs(limit?: number): AdminApiLogEntry[];
  appendWebhookAudit(entry: Omit<WebhookAuditEntry, 'id' | 'timestamp'>): void;
  listWebhookAudits(limit?: number): WebhookAuditEntry[];
}
