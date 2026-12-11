import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const helperPath = path.join(root, 'netlify', 'functions', 'lib', 'buyer-verification.mjs');

test('normalizePhoneVariants e matchesBrazilianPhone lidam com +55 e 9o digito', async () => {
  const { normalizePhoneVariants, matchesBrazilianPhone } = await import(helperPath);

  const v1 = normalizePhoneVariants('+55 73 9870-3539');
  assert.equal(v1.last8, '98703539');
  assert.equal(v1.ddd, '73');
  assert.ok(v1.candidates.includes('557398703539'));
  assert.ok(v1.candidates.includes('5573998703539'));

  assert.equal(matchesBrazilianPhone('+55 (73) 99870-3539', '557398703539'), true);
  assert.equal(matchesBrazilianPhone('75981787763', '557581787763'), true);
  assert.equal(matchesBrazilianPhone('11998703539', '557398703539'), false);
});

test('evaluateBuyerOrders autoriza compra ativa e bloqueia quando todos os pedidos foram reembolsados ou inexistentes', async () => {
  const { evaluateBuyerOrders } = await import(helperPath);

  const active = evaluateBuyerOrders([
    {
      id: 'ord-1',
      status: 'refunded',
      product: { name: 'Simulação Bass Mods' },
      customer: { name: 'João Baixista', email: 'joao@baixo.com', phone: '5511999998888' }
    },
    {
      id: 'ord-2',
      status: 'paid',
      product: { name: 'Kit Personalizado TB-BASS IR' },
      customer: { name: 'João Baixista', email: 'joao@baixo.com', phone: '5511999998888' }
    }
  ]);
  assert.equal(active.authorized, true);
  assert.equal(active.reason, 'active');
  assert.deepEqual(active.activeProducts, ['Kit Personalizado TB-BASS IR']);
  assert.deepEqual(active.refundedProducts, ['Simulação Bass Mods']);

  const refundedOnly = evaluateBuyerOrders([
    {
      id: 'ord-3',
      status: 'refunded',
      product: { name: 'Simulação Fodera' },
      customer: { name: 'Pedro', email: 'pedro@baixo.com', phone: '5566997200013' }
    }
  ]);
  assert.equal(refundedOnly.authorized, false);
  assert.equal(refundedOnly.reason, 'refunded');

  const empty = evaluateBuyerOrders([]);
  assert.equal(empty.authorized, false);
  assert.equal(empty.reason, 'not_found');
});

test('handleVerifyBuyerRequest exige Bearer token, busca por telefone/e-mail na Cakto e filtra por DDD exato', async () => {
  const { handleVerifyBuyerRequest } = await import(helperPath);

  const unauth = await handleVerifyBuyerRequest({
    headers: {},
    body: JSON.stringify({ phone: '5575981787763' })
  }, { verifyToken: 'sec-123' });
  assert.equal(unauth.statusCode, 401);

  const badReq = await handleVerifyBuyerRequest({
    headers: { authorization: 'Bearer sec-123' },
    body: JSON.stringify({})
  }, { verifyToken: 'sec-123' });
  assert.equal(badReq.statusCode, 400);

  const okRes = await handleVerifyBuyerRequest({
    headers: { authorization: 'Bearer sec-123' },
    body: JSON.stringify({ phone: '+55 75 8178-7763' })
  }, {
    verifyToken: 'sec-123',
    getAccessToken: async () => 'cakto-tok',
    fetchOrdersBySearch: async (_tok, search) => {
      assert.equal(search, '81787763');
      return [
        {
          id: 'wrong-ddd',
          status: 'paid',
          product: { name: 'Simulação TRB JP2' },
          customer: { name: 'Outro DDD', email: 'outro@teste.com', phone: '5511981787763' }
        },
        {
          id: 'right-ddd',
          status: 'paid',
          product: { name: 'Kit Personalizado TB-BASS IR' },
          customer: { name: 'Guilherme Silva', email: 'gui@teste.com', phone: '5575981787763' }
        }
      ];
    }
  });
  assert.equal(okRes.statusCode, 200);
  const parsed = JSON.parse(okRes.body);
  assert.equal(parsed.authorized, true);
  assert.equal(parsed.reason, 'active');
  assert.equal(parsed.customer.name, 'Guilherme Silva');
  assert.deepEqual(parsed.activeProducts, ['Kit Personalizado TB-BASS IR']);
});

test('processCaktoWebhookEvent persiste status no diretorio de compradores em purchase_approved e refund', async () => {
  const { processCaktoWebhookEvent } = await import(
    path.join(root, 'netlify', 'functions', 'lib', 'cakto-webhook-processor.mjs')
  );
  const upserted = [];
  const res = await processCaktoWebhookEvent({
    body: JSON.stringify({
      event: 'refund',
      data: { id: 'ord-ref-1' }
    }),
    headers: {}
  }, {
    secret: 'whsec-test',
    getSql: () => ({}),
    ensureSchema: async () => {},
    getAccessToken: async () => 'tok',
    fetchOrder: async () => ({
      id: 'ord-ref-1',
      status: 'refunded',
      customer: { email: 'ref@baixo.com', phone: '5511988887777', name: 'Carlos' },
      product: { name: 'Simulação Bass Mods' }
    }),
    upsertBuyer: async (_sql, rec) => upserted.push(rec),
    enrollInArea: async () => { throw new Error('não deveria matricular em refund'); }
  }).catch(() => null);

  // Sem campo secret no payload dá 401; repetir com secret no payload
  assert.equal(res?.statusCode, 401);

  const resOk = await processCaktoWebhookEvent({
    body: JSON.stringify({
      event: 'refund',
      secret: 'whsec-test',
      data: { id: 'ord-ref-1' }
    }),
    headers: {}
  }, {
    secret: 'whsec-test',
    getSql: () => ({}),
    ensureSchema: async () => {},
    getAccessToken: async () => 'tok',
    fetchOrder: async () => ({
      id: 'ord-ref-1',
      status: 'refunded',
      customer: { email: 'ref@baixo.com', phone: '5511988887777', name: 'Carlos' },
      product: { name: 'Simulação Bass Mods' }
    }),
    upsertBuyer: async (_sql, rec) => upserted.push(rec),
    enrollInArea: async () => { throw new Error('não deveria matricular em refund'); }
  });

  assert.equal(resOk.statusCode, 200);
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].orderStatus, 'refunded');
  assert.equal(upserted[0].phoneLast8, '88887777');
});
