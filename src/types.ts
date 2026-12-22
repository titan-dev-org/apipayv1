export type NavTab = 'topup' | 'history' | 'audit' | 'deploy';

export interface TopupPackage {
  id: string;
  label: string;
  amount_idr: number;
  quota_points: number;
  description: string;
  upgrades_to_paid: boolean;
  recommended?: boolean;
}

export interface ServiceMeta {
  service_name: string;
  domain: string;
  sandbox_mode: boolean;
  store_mode: 'postgres' | 'sandbox-memory';
  newapi_mode: 'live-loopback' | 'sandbox';
  kasera_mode: 'live' | 'sandbox';
  quota_rate_per_idr: number;
  paid_group_threshold_idr: number;
  min_amount_idr: number;
  packages: TopupPackage[];
  sandbox_demo_emails: string[];
}

export interface VerifiedUser {
  found: boolean;
  username: string;
  email: string;
  group: string;
  quota: number;
  total_paid_idr: number;
  remaining_for_paid_idr: number;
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
  status: 'pending' | 'paid' | 'expired' | 'failed';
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

export interface AuditSnapshot {
  store_mode: 'postgres' | 'sandbox-memory';
  newapi_mode: 'live-loopback' | 'sandbox';
  kasera_mode: 'live' | 'sandbox';
  topup_orders: TopupOrder[];
  topup_log: TopupLogEntry[];
  processed_webhooks: ProcessedWebhookEntry[];
  admin_api_logs: AdminApiLogEntry[];
  webhook_audits: WebhookAuditEntry[];
}

export interface SandboxWebhookResponse {
  scenario: string;
  event_id: string;
  sent_amount: number;
  stored_amount: number;
  signature_header_preview: string;
  webhook_http_status: number;
  result: { received: boolean; status: string; message: string };
}

export function formatIdr(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

export function formatNumber(value: number): string {
  return Math.round(value).toLocaleString('id-ID');
}

export function formatDateTimeId(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}
