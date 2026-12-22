import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { SERVER_PACKAGES, loadRuntimeConfig } from './src/server/config';
import {
  InMemoryRateLimiter,
  createCsrfToken,
  extractClientIp,
  redactString,
  verifyCsrfToken,
} from './src/server/security';
import { MemoryPaymentStore, PostgresPaymentStore } from './src/server/store';
import { HttpNewApiClient, SandboxNewApiClient } from './src/server/newApiClient';
import { HttpKaseraClient, SandboxKaseraClient } from './src/server/kaseraClient';
import { PaymentService } from './src/server/paymentService';

const config = loadRuntimeConfig();

const store = config.paymentDatabaseUrl
  ? new PostgresPaymentStore(config.paymentDatabaseUrl)
  : new MemoryPaymentStore(true);

const newApi = config.newApiAdminToken
  ? new HttpNewApiClient(config.newApiBaseUrl, config.newApiAdminToken, store)
  : new SandboxNewApiClient(store);

const kasera = config.kaseraApiKey
  ? new HttpKaseraClient(config.kaseraApiBase, config.kaseraApiKey)
  : new SandboxKaseraClient();

const paymentService = new PaymentService({ store, newApi, kasera, config });

// Rate limiters sesuai aturan keamanan
const emailValidateLimiter = new InMemoryRateLimiter(10, 60_000); // maks 10 req/menit per IP
const createPaymentLimiter = new InMemoryRateLimiter(5, 60_000); // maks 5 req/menit per IP
const generalApiLimiter = new InMemoryRateLimiter(120, 60_000);

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(value);
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

function setCsrfCookie(req: Request, res: Response, nonce: string): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `op_csrf_nonce=${encodeURIComponent(nonce)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=7200',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function applySecurityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (config.strictFraming) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
  } else {
    // Mode preview iframe: tetap membatasi script/connect ke domain sendiri + dev fonts
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'self'; form-action 'self'"
    );
  }

  next();
}

function enforceOriginCheck(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    const originHost = new URL(origin).host;
    const forwardedHost = typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : undefined;
    const expectedHost = forwardedHost || req.headers.host;
    if (expectedHost && originHost !== expectedHost) {
      res.status(403).json({ error: 'Origin permintaan tidak diizinkan.' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Header Origin tidak valid.' });
    return;
  }
  next();
}

function requireCsrf(req: Request, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req.headers.cookie);
  const nonce = cookies.op_csrf_nonce;
  const headerToken = typeof req.headers['x-csrf-token'] === 'string'
    ? req.headers['x-csrf-token']
    : undefined;

  if (!verifyCsrfToken(headerToken, nonce, config.sessionSecret)) {
    res.status(403).json({ error: 'Token keamanan CSRF tidak valid atau sudah kedaluwarsa. Muat ulang halaman lalu coba kembali.' });
    return;
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(applySecurityHeaders);

  // Endpoint webhook Kasera Pay — WAJIB memakai raw body untuk HMAC-SHA256 & TANPA CSRF
  app.post(
    '/webhook/kasera',
    express.raw({ type: 'application/json', limit: '256kb' }),
    async (req: Request, res: Response) => {
      const ip = extractClientIp(req.headers, req.socket.remoteAddress);
      const signatureHeader = typeof req.headers['kasera-signature-v1'] === 'string'
        ? req.headers['kasera-signature-v1']
        : undefined;
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('', 'utf8');

      const result = await paymentService.processKaseraWebhook({
        rawBody,
        signatureHeader,
        ipAddress: ip,
      });
      res.status(result.status).json(result.body);
    }
  );

  // Parser JSON untuk seluruh endpoint API
  app.use('/api', express.json({ limit: '64kb' }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const ip = extractClientIp(req.headers, req.socket.remoteAddress);
    const limit = generalApiLimiter.check(`gen:${ip}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi sebentar lagi.' });
      return;
    }
    next();
  });

  // Info konfigurasi publik (NON-SENSITIF — tidak pernah mengirim token/secret/kredensial!)
  app.get('/api/meta', (_req: Request, res: Response) => {
    res.json({
      service_name: 'OpenPath Pay',
      domain: 'pay.openpath.web.id',
      sandbox_mode: config.sandboxMode,
      store_mode: store.mode,
      newapi_mode: newApi.mode,
      kasera_mode: kasera.mode,
      quota_rate_per_idr: config.quotaRatePerIdr,
      paid_group_threshold_idr: config.paidGroupThresholdIdr,
      min_amount_idr: 10_000,
      packages: SERVER_PACKAGES,
      sandbox_demo_emails: config.sandboxMode
        ? ['budi@openpath.web.id', 'siti@openpath.web.id', 'andi@openpath.web.id', 'dina@openpath.web.id']
        : [],
    });
  });

  // Penerbitan CSRF token untuk form pembayaran
  app.get('/api/csrf', (req: Request, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const nonce = cookies.op_csrf_nonce && /^[a-f0-9]{32}$/.test(cookies.op_csrf_nonce)
      ? cookies.op_csrf_nonce
      : crypto.randomBytes(16).toString('hex');

    setCsrfCookie(req, res, nonce);
    const csrfToken = createCsrfToken(nonce, config.sessionSecret);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ csrf_token: csrfToken });
  });

  // Validasi email (rate limit: 10 req/menit per IP)
  const handleValidateEmail = async (req: Request, res: Response) => {
    const ip = extractClientIp(req.headers, req.socket.remoteAddress);
    const limit = emailValidateLimiter.check(`email:${ip}`);
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));

    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        error: `Terlalu banyak percobaan validasi email. Tunggu ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }

    const email = req.method === 'GET' ? req.query.email : (req.body as Record<string, unknown> | undefined)?.email;
    const result = await paymentService.validateEmailAccount(email);
    res.status(result.status).json(result.body);
  };

  app.post('/api/users/validate', enforceOriginCheck, handleValidateEmail);
  app.get('/api/users/validate', handleValidateEmail);

  // Buat transaksi top-up (CSRF + Origin + Rate limit 5 req/menit per IP + Idempotency-Key + server-side price)
  app.post('/api/payments/create', enforceOriginCheck, requireCsrf, async (req: Request, res: Response) => {
    const ip = extractClientIp(req.headers, req.socket.remoteAddress);
    const limit = createPaymentLimiter.check(`pay:${ip}`);
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));

    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        error: `Batas pembuatan tagihan tercapai (maksimal 5/menit). Tunggu ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }

    const idemHeader = typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key']
      : undefined;

    const result = await paymentService.createTopupOrder({
      payload: req.body,
      idempotencyKeyHeader: idemHeader,
      ipAddress: ip,
    });

    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) {
        res.setHeader(k, v);
      }
    }
    res.status(result.status).json(result.body);
  });

  // Cek status order
  app.get('/api/orders/:orderId', async (req: Request, res: Response) => {
    const result = await paymentService.getOrderStatus(String(req.params.orderId ?? ''));
    res.status(result.status).json(result.body);
  });

  // Daftar riwayat order
  app.get('/api/orders', async (req: Request, res: Response) => {
    const emailFilter = typeof req.query.email === 'string' ? req.query.email : undefined;
    const orders = await paymentService.listOrders(emailFilter);
    res.json({ orders });
  });

  // Snapshot log audit & webhook (bebas token/secret)
  app.get('/api/audit', async (_req: Request, res: Response) => {
    const snapshot = await paymentService.getAuditSnapshot();
    res.json(snapshot);
  });

  // Simulator webhook bertanda tangan — HANYA aktif di mode sandbox/preview!
  app.post('/api/sandbox/webhook', enforceOriginCheck, async (req: Request, res: Response) => {
    if (!config.sandboxMode) {
      res.status(404).json({ error: 'Endpoint tidak tersedia.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const orderId = typeof body.order_id === 'string' ? body.order_id.trim() : '';
    const rawScenario = typeof body.scenario === 'string' ? body.scenario : 'valid';
    const validScenarios = ['valid', 'duplicate', 'invalid_signature', 'expired_timestamp', 'amount_mismatch'] as const;
    const scenario = validScenarios.includes(rawScenario as (typeof validScenarios)[number])
      ? (rawScenario as (typeof validScenarios)[number])
      : 'valid';
    const customEventId = typeof body.event_id === 'string' ? body.event_id : undefined;

    const ip = extractClientIp(req.headers, req.socket.remoteAddress);
    const result = await paymentService.runSandboxWebhookScenario({
      orderId,
      scenario,
      customEventId,
      ipAddress: ip,
    });
    const wrapperStatus = result.status === 404 ? 404 : 200;
    res.status(wrapperStatus).json(result.body);
  });

  // Error handler generik — tidak pernah membocorkan token atau stack trace ke client
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[OpenPath Pay Error]', redactString(err.message));
    if (res.headersSent) return;
    res.status(500).json({ error: 'Terjadi kesalahan internal pada layanan pembayaran.' });
  });

  if (config.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`[OpenPath Pay] Server berjalan di http://0.0.0.0:${config.port} (store=${store.mode}, newapi=${newApi.mode}, kasera=${kasera.mode})`);
  });
}

startServer().catch((err) => {
  console.error('[OpenPath Pay Boot Error]', redactString(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
