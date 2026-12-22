import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  InMemoryRateLimiter,
  calculateQuotaFromIdr,
  createCsrfToken,
  isLoopbackUrl,
  isValidEmail,
  matchesAllowedWebhookIp,
  redactSensitive,
  redactString,
  shouldUpgradeGroup,
  signKaseraWebhook,
  validatePackageSelection,
  verifyCsrfToken,
  verifyKaseraSignature,
} from './security';

test('redactString masks bearer tokens, Kasera keys, secrets, and DB passwords', () => {
  const raw = 'Error calling Authorization: Bearer eyJhbGciOi.secretToken kp_test_abc123 whsec_xyz987 postgres://admin:superpass@db:5432/pay';
  const redacted = redactString(raw);
  assert.ok(!redacted.includes('eyJhbGciOi.secretToken'));
  assert.ok(!redacted.includes('kp_test_abc123'));
  assert.ok(!redacted.includes('whsec_xyz987'));
  assert.ok(!redacted.includes('superpass'));
  assert.ok(redacted.includes('Bearer ***'));
  assert.ok(redacted.includes('kp_***'));
  assert.ok(redacted.includes('whsec_***'));
});

test('redactSensitive strips sensitive header keys recursively', () => {
  const obj = {
    headers: {
      Authorization: 'Bearer top_secret_admin_token',
      'X-Internal-Token': 'internal_123',
      Accept: 'application/json',
    },
    nested: { apiKey: 'my_api_key', note: 'safe' },
  };
  const clean = redactSensitive(obj) as {
    headers: Record<string, string>;
    nested: Record<string, string>;
  };
  assert.equal(clean.headers.Authorization, 'Bearer ***');
  assert.equal(clean.headers['X-Internal-Token'], '***');
  assert.equal(clean.headers.Accept, 'application/json');
  assert.equal(clean.nested.apiKey, '***');
  assert.equal(clean.nested.note, 'safe');
});

test('isValidEmail validates format properly', () => {
  assert.equal(isValidEmail('budi@openpath.web.id'), true);
  assert.equal(isValidEmail('USER+tag@example.co.id'), true);
  assert.equal(isValidEmail('invalid-email'), false);
  assert.equal(isValidEmail('foo..bar@example.com'), false);
  assert.equal(isValidEmail(''), false);
});

test('isLoopbackUrl permits only localhost/127.0.0.1/::1', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:3000'), true);
  assert.equal(isLoopbackUrl('http://localhost:3000/api/user/'), true);
  assert.equal(isLoopbackUrl('https://api.openpath.web.id'), false);
  assert.equal(isLoopbackUrl('http://169.254.169.254/latest'), false);
});

test('validatePackageSelection enforces server-authoritative pricing', () => {
  const ok = validatePackageSelection({ package_id: 'pkg_30k' });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.pkg.amount_idr, 30_000);
  }

  const tampered = validatePackageSelection({ package_id: 'pkg_50k', amount: 1000 });
  assert.equal(tampered.ok, false);

  const unknown = validatePackageSelection({ package_id: 'pkg_custom_hack' });
  assert.equal(unknown.ok, false);

  const missing = validatePackageSelection({ amount: 50000 });
  assert.equal(missing.ok, false);
});

test('quota conversion and paid group upgrade threshold work accurately', () => {
  assert.equal(calculateQuotaFromIdr(30_000, 50), 1_500_000);
  assert.equal(shouldUpgradeGroup('default', 29_999, 30_000), false);
  assert.equal(shouldUpgradeGroup('default', 30_000, 30_000), true);
  assert.equal(shouldUpgradeGroup('paid', 50_000, 30_000), false);
});

test('verifyKaseraSignature verifies single v1, multiple v1 rotation, expiry, and tampering', () => {
  const secret = 'test_webhook_secret_key';
  const rawBody = JSON.stringify({ event_id: 'evt_1', event: 'payment.paid', data: { amount: 30000 } });
  const now = 1_700_000_000;

  const validHeader = signKaseraWebhook(rawBody, secret, now);
  assert.equal(verifyKaseraSignature(rawBody, validHeader, secret, { nowSeconds: now }).valid, true);

  // Multi-v1 secret rotation support
  const staleSig = crypto.createHmac('sha256', 'old_secret').update(`${now}.${rawBody}`).digest('hex');
  const realSig = crypto.createHmac('sha256', secret).update(`${now}.${rawBody}`).digest('hex');
  const rotatedHeader = `t=${now},v1=${staleSig},v1=${realSig}`;
  assert.equal(verifyKaseraSignature(rawBody, rotatedHeader, secret, { nowSeconds: now }).valid, true);

  // Expired > 300s
  assert.equal(verifyKaseraSignature(rawBody, validHeader, secret, { nowSeconds: now + 301 }).valid, false);
  // Future > 300s
  assert.equal(verifyKaseraSignature(rawBody, validHeader, secret, { nowSeconds: now - 301 }).valid, false);
  // Tampered payload
  const tamperedBody = JSON.stringify({ event_id: 'evt_1', event: 'payment.paid', data: { amount: 1000 } });
  assert.equal(verifyKaseraSignature(tamperedBody, validHeader, secret, { nowSeconds: now }).valid, false);
  // Missing header
  assert.equal(verifyKaseraSignature(rawBody, undefined, secret, { nowSeconds: now }).valid, false);
});

test('CSRF token creation and constant-time verification', () => {
  const secret = 'session_secret_abc';
  const nonce = 'abcdef0123456789abcdef0123456789';
  const token = createCsrfToken(nonce, secret);
  assert.equal(verifyCsrfToken(token, nonce, secret), true);
  assert.equal(verifyCsrfToken(token, '00000000000000000000000000000000', secret), false);
  assert.equal(verifyCsrfToken('deadbeef', nonce, secret), false);
});

test('InMemoryRateLimiter blocks requests exceeding window limit', () => {
  const limiter = new InMemoryRateLimiter(5, 60_000);
  const start = 1_000_000;
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.check('1.2.3.4', start + i * 100).allowed, true);
  }
  const blocked = limiter.check('1.2.3.4', start + 1000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  // After window expires, allowed again
  assert.equal(limiter.check('1.2.3.4', start + 61_000).allowed, true);
});

test('matchesAllowedWebhookIp enforces allowlist when configured', () => {
  assert.equal(matchesAllowedWebhookIp('10.0.0.5', ''), true);
  assert.equal(matchesAllowedWebhookIp('103.18.210.44', '103.18.210.44, 103.18.210.45'), true);
  assert.equal(matchesAllowedWebhookIp('192.168.1.99', '103.18.210.44, 103.18.210.45'), false);
});
