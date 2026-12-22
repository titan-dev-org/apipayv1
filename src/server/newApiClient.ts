import type { NewApiUserRecord, PaymentStore } from './types';
import { isLoopbackUrl, normalizeEmail, redactSensitive } from './security';

export interface NewApiClient {
  readonly mode: 'live-loopback' | 'sandbox';
  findUserByEmail(email: string): Promise<NewApiUserRecord | null>;
  addQuotaAndMaybeUpgradeGroup(params: {
    user: NewApiUserRecord;
    quotaDelta: number;
    nextGroup: string;
  }): Promise<NewApiUserRecord>;
}

export class HttpNewApiClient implements NewApiClient {
  public readonly mode = 'live-loopback' as const;
  private readonly baseUrl: string;
  private readonly adminToken: string;
  private readonly store: PaymentStore;

  constructor(baseUrl: string, adminToken: string, store: PaymentStore) {
    if (!isLoopbackUrl(baseUrl)) {
      throw new Error('NEWAPI_BASE_URL wajib mengarah ke loopback lokal (127.0.0.1 atau localhost).');
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.adminToken = adminToken;
    this.store = store;
  }

  async findUserByEmail(email: string): Promise<NewApiUserRecord | null> {
    const normalized = normalizeEmail(email);
    const endpoint = `${this.baseUrl}/api/user/search?keyword=${encodeURIComponent(normalized)}`;
    const start = Date.now();

    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.adminToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });

      const durationMs = Date.now() - start;
      const body = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        data?: Array<Record<string, unknown>> | { items?: Array<Record<string, unknown>> };
      };

      const rawList = Array.isArray(body.data)
        ? body.data
        : Array.isArray(body.data?.items)
          ? body.data.items
          : [];

      const matched = rawList.find(
        (u) => typeof u.email === 'string' && normalizeEmail(u.email) === normalized
      );

      this.store.appendAdminApiLog({
        method: 'GET',
        endpoint: `${this.baseUrl}/api/user/search`,
        status_code: response.status,
        duration_ms: durationMs,
        request_summary: { keyword: normalized },
        response_summary: redactSensitive({
          success: Boolean(body.success),
          matched: Boolean(matched),
          result_count: rawList.length,
        }) as Record<string, unknown>,
        headers_sanitized: {
          Authorization: 'Bearer ***',
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error('Gagal memeriksa akun di layanan OpenPath.');
      }

      if (!matched) return null;

      return {
        id: Number(matched.id),
        username: String(matched.username ?? normalized.split('@')[0]),
        email: normalized,
        quota: Number(matched.quota ?? 0),
        group: String(matched.group ?? 'default'),
      };
    } catch (error) {
      const durationMs = Date.now() - start;
      this.store.appendAdminApiLog({
        method: 'GET',
        endpoint: `${this.baseUrl}/api/user/search`,
        status_code: 502,
        duration_ms: durationMs,
        request_summary: { keyword: normalized },
        response_summary: {
          error: redactSensitive(error instanceof Error ? error.message : 'Upstream error'),
        },
        headers_sanitized: {
          Authorization: 'Bearer ***',
          Accept: 'application/json',
        },
      });
      throw new Error('Layanan verifikasi akun OpenPath sedang tidak dapat dijangkau.');
    }
  }

  async addQuotaAndMaybeUpgradeGroup(params: {
    user: NewApiUserRecord;
    quotaDelta: number;
    nextGroup: string;
  }): Promise<NewApiUserRecord> {
    const endpoint = `${this.baseUrl}/api/user/`;
    const nextQuota = params.user.quota + params.quotaDelta;
    const payload = {
      id: params.user.id,
      quota: nextQuota,
      group: params.nextGroup,
    };
    const start = Date.now();

    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.adminToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });

      const durationMs = Date.now() - start;
      const body = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string };

      this.store.appendAdminApiLog({
        method: 'PUT',
        endpoint,
        status_code: response.status,
        duration_ms: durationMs,
        request_summary: {
          user_id: params.user.id,
          email: params.user.email,
          quota_delta: params.quotaDelta,
          next_group: params.nextGroup,
        },
        response_summary: redactSensitive({
          success: Boolean(body.success),
        }) as Record<string, unknown>,
        headers_sanitized: {
          Authorization: 'Bearer ***',
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok || body.success === false) {
        throw new Error('Gagal memperbarui saldo pengguna OpenPath.');
      }

      return {
        ...params.user,
        quota: nextQuota,
        group: params.nextGroup,
      };
    } catch (error) {
      const durationMs = Date.now() - start;
      this.store.appendAdminApiLog({
        method: 'PUT',
        endpoint,
        status_code: 502,
        duration_ms: durationMs,
        request_summary: {
          user_id: params.user.id,
          email: params.user.email,
          quota_delta: params.quotaDelta,
        },
        response_summary: {
          error: redactSensitive(error instanceof Error ? error.message : 'Upstream error'),
        },
        headers_sanitized: {
          Authorization: 'Bearer ***',
          'Content-Type': 'application/json',
        },
      });
      throw new Error('Gagal menghubungi API Admin OpenPath untuk menambah kuota.');
    }
  }
}

export class SandboxNewApiClient implements NewApiClient {
  public readonly mode = 'sandbox' as const;
  private readonly store: PaymentStore;
  private readonly users = new Map<string, NewApiUserRecord>();

  constructor(store: PaymentStore) {
    this.store = store;
    const seeds: NewApiUserRecord[] = [
      { id: 101, username: 'budi_dev', email: 'budi@openpath.web.id', quota: 250_000, group: 'default' },
      { id: 102, username: 'siti_ai', email: 'siti@openpath.web.id', quota: 1_150_000, group: 'default' },
      { id: 103, username: 'andi_prod', email: 'andi@openpath.web.id', quota: 3_400_000, group: 'paid' },
      { id: 104, username: 'dina_lab', email: 'dina@openpath.web.id', quota: 120_000, group: 'default' },
    ];
    for (const u of seeds) {
      this.users.set(u.email, u);
    }
  }

  async findUserByEmail(email: string): Promise<NewApiUserRecord | null> {
    const normalized = normalizeEmail(email);
    const found = this.users.get(normalized) ?? null;

    this.store.appendAdminApiLog({
      method: 'GET',
      endpoint: 'http://127.0.0.1:3000/api/user/search',
      status_code: 200,
      duration_ms: 6,
      request_summary: { keyword: normalized, mode: 'sandbox-loopback' },
      response_summary: {
        success: true,
        matched: Boolean(found),
        group: found?.group ?? null,
      },
      headers_sanitized: {
        Authorization: 'Bearer ***',
        Accept: 'application/json',
      },
    });

    return found ? { ...found } : null;
  }

  async addQuotaAndMaybeUpgradeGroup(params: {
    user: NewApiUserRecord;
    quotaDelta: number;
    nextGroup: string;
  }): Promise<NewApiUserRecord> {
    const existing = this.users.get(params.user.email);
    if (!existing) {
      throw new Error('Akun pengguna tidak ditemukan di OpenPath.');
    }

    const updated: NewApiUserRecord = {
      ...existing,
      quota: existing.quota + params.quotaDelta,
      group: params.nextGroup,
    };
    this.users.set(existing.email, updated);

    this.store.appendAdminApiLog({
      method: 'PUT',
      endpoint: 'http://127.0.0.1:3000/api/user/',
      status_code: 200,
      duration_ms: 9,
      request_summary: {
        user_id: existing.id,
        email: existing.email,
        quota_delta: params.quotaDelta,
        previous_group: existing.group,
        next_group: params.nextGroup,
      },
      response_summary: {
        success: true,
        quota_after: updated.quota,
        group_after: updated.group,
      },
      headers_sanitized: {
        Authorization: 'Bearer ***',
        'Content-Type': 'application/json',
      },
    });

    return { ...updated };
  }
}
