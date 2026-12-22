import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntimeConfig } from './config';
import { MemoryPaymentStore } from './store';
import { SandboxNewApiClient } from './newApiClient';
import { SandboxKaseraClient } from './kaseraClient';
import { PaymentService } from './paymentService';
import { signKaseraWebhook } from './security';

function makeService() {
  const config = loadRuntimeConfig({
    NODE_ENV: 'test',
    KASERA_WEBHOOK_SECRET: 'whsec_unit_test_secret_12345',
    QUOTA_RATE_PER_IDR: '50',
    PAID_GROUP_THRESHOLD_IDR: '30000',
  });
  const store = new MemoryPaymentStore(false);
  const newApi = new SandboxNewApiClient(store);
  const kasera = new SandboxKaseraClient();
  const service = new PaymentService({ store, newApi, kasera, config });
  return { config, store, newApi, service };
}

test('full top-up flow: idempotency, webhook credit, group upgrade default -> paid, and replay protection', async () => {
  const { config, store, newApi, service } = makeService();

  // 1. Validate email
  const check = await service.validateEmailAccount('budi@openpath.web.id');
  assert.equal(check.status, 200);
  if ('group' in check.body) {
    assert.equal(check.body.group, 'default');
  }

  // 2. Reject tampered client amount
  const tampered = await service.createTopupOrder({
    payload: { email: 'budi@openpath.web.id', package_id: 'pkg_30k', amount: 1000 },
    idempotencyKeyHeader: 'idem_key_tamper_01',
    ipAddress: '127.0.0.1',
  });
  assert.equal(tampered.status, 400);

  // 3. Create order (Rp30.000) with idempotency key
  const created1 = await service.createTopupOrder({
    payload: { email: 'budi@openpath.web.id', package_id: 'pkg_30k' },
    idempotencyKeyHeader: 'idem_key_valid_001',
    ipAddress: '127.0.0.1',
  });
  assert.equal(created1.status, 201);
  assert.ok('order' in created1.body);
  const orderId = created1.body.order.order_id;
  assert.equal(created1.body.order.amount_idr, 30_000);

  // 4. Retry with same Idempotency-Key returns same order without creating duplicate
  const created2 = await service.createTopupOrder({
    payload: { email: 'budi@openpath.web.id', package_id: 'pkg_30k' },
    idempotencyKeyHeader: 'idem_key_valid_001',
    ipAddress: '127.0.0.1',
  });
  assert.equal(created2.status, 200);
  assert.ok('order' in created2.body);
  assert.equal(created2.body.order.order_id, orderId);
  assert.equal(created2.body.idempotent_replay, true);

  const userBefore = await newApi.findUserByEmail('budi@openpath.web.id');
  assert.ok(userBefore);
  const quotaBefore = userBefore.quota;

  // 5. Reject webhook with wrong signature
  const paidPayload = JSON.stringify({
    event_id: 'evt_test_paid_001',
    event: 'payment.paid',
    data: { order_id: orderId, external_id: 'budi@openpath.web.id', amount: 30_000 },
  });
  const badSig = await service.processKaseraWebhook({
    rawBody: paidPayload,
    signatureHeader: signKaseraWebhook(paidPayload, 'wrong_secret'),
    ipAddress: '103.18.210.44',
  });
  assert.equal(badSig.status, 400);
  assert.equal(badSig.body.status, 'invalid_signature');

  // 6. Reject webhook with mismatched amount even if signature is valid
  const mismatchPayload = JSON.stringify({
    event_id: 'evt_test_mismatch_001',
    event: 'payment.paid',
    data: { order_id: orderId, external_id: 'budi@openpath.web.id', amount: 10_000 },
  });
  const mismatchRes = await service.processKaseraWebhook({
    rawBody: mismatchPayload,
    signatureHeader: signKaseraWebhook(mismatchPayload, config.kaseraWebhookSecret),
    ipAddress: '103.18.210.44',
  });
  assert.equal(mismatchRes.status, 400);
  assert.equal(mismatchRes.body.status, 'amount_mismatch');

  // 7. Process valid signed webhook
  const goodRes = await service.processKaseraWebhook({
    rawBody: paidPayload,
    signatureHeader: signKaseraWebhook(paidPayload, config.kaseraWebhookSecret),
    ipAddress: '103.18.210.44',
  });
  assert.equal(goodRes.status, 200);
  assert.equal(goodRes.body.status, 'processed');

  const updatedOrder = await store.findOrderById(orderId);
  assert.equal(updatedOrder?.status, 'paid');

  const userAfter = await newApi.findUserByEmail('budi@openpath.web.id');
  assert.equal(userAfter?.quota, quotaBefore + 1_500_000);
  assert.equal(userAfter?.group, 'paid');

  // 8. Replay same event_id -> idempotent 200 without double credit
  const replayRes = await service.processKaseraWebhook({
    rawBody: paidPayload,
    signatureHeader: signKaseraWebhook(paidPayload, config.kaseraWebhookSecret),
    ipAddress: '103.18.210.44',
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.body.status, 'already_processed');

  const userAfterReplay = await newApi.findUserByEmail('budi@openpath.web.id');
  assert.equal(userAfterReplay?.quota, quotaBefore + 1_500_000);

  // 9. Verify audit logs never contain raw admin token or authorization secrets
  const audit = await service.getAuditSnapshot();
  const serialized = JSON.stringify(audit);
  assert.ok(!serialized.includes('whsec_unit_test_secret_12345'));
  for (const log of audit.admin_api_logs) {
    assert.equal(log.headers_sanitized.Authorization, 'Bearer ***');
  }
});

test('below Rp30.000 keeps group default until cumulative top-up reaches Rp30.000', async () => {
  const { config, newApi, service } = makeService();

  // First order: Rp10.000 -> remains default
  const o1 = await service.createTopupOrder({
    payload: { email: 'dina@openpath.web.id', package_id: 'pkg_10k' },
    idempotencyKeyHeader: 'idem_dina_00001',
    ipAddress: '127.0.0.1',
  });
  assert.ok('order' in o1.body);
  const p1 = JSON.stringify({
    event_id: 'evt_dina_1',
    event: 'payment.paid',
    data: { order_id: o1.body.order.order_id, external_id: 'dina@openpath.web.id', amount: 10_000 },
  });
  await service.processKaseraWebhook({
    rawBody: p1,
    signatureHeader: signKaseraWebhook(p1, config.kaseraWebhookSecret),
    ipAddress: '103.18.210.44',
  });
  assert.equal((await newApi.findUserByEmail('dina@openpath.web.id'))?.group, 'default');

  // Second order: Rp25.000 -> cumulative Rp35.000 >= Rp30.000 -> upgraded to paid!
  const o2 = await service.createTopupOrder({
    payload: { email: 'dina@openpath.web.id', package_id: 'pkg_25k' },
    idempotencyKeyHeader: 'idem_dina_00002',
    ipAddress: '127.0.0.1',
  });
  assert.ok('order' in o2.body);
  const p2 = JSON.stringify({
    event_id: 'evt_dina_2',
    event: 'payment.paid',
    data: { order_id: o2.body.order.order_id, external_id: 'dina@openpath.web.id', amount: 25_000 },
  });
  await service.processKaseraWebhook({
    rawBody: p2,
    signatureHeader: signKaseraWebhook(p2, config.kaseraWebhookSecret),
    ipAddress: '103.18.210.44',
  });
  assert.equal((await newApi.findUserByEmail('dina@openpath.web.id'))?.group, 'paid');
});
