import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { pagamentoAprovadoPeloSafrapay, pedidoDeTeste } from '../src/domain/loja/exclusaoDaLoja.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-21, item 5: pedido pago na homologacao do SafraPay (authorizationCode 'HMLTEST')
// conta como teste e nao bloqueia a exclusao como pagamento aprovado; os outros sinais de pagamento
// aprovado continuam bloqueando.
const HML = { purchasePayment: { mode: 'online', paymentStatus: 'paid', responseCode: '00', authorizationCode: 'HMLTEST' } };

test('B57-21 5: pagamento de homologacao e pedido de teste, sem pagamento aprovado', () => {
  assert.equal(pedidoDeTeste(HML), true);
  assert.equal(pagamentoAprovadoPeloSafrapay(HML), false);
  assert.equal(pedidoDeTeste({ purchasePayment: { authorizationCode: ' hmltest ' } }), true);
  // Os outros sinais continuam.
  assert.equal(pagamentoAprovadoPeloSafrapay({ purchasePayment: { paymentStatus: 'paid' } }), true);
  assert.equal(pagamentoAprovadoPeloSafrapay({ purchasePayment: { responseCode: '00' } }), true);
  assert.equal(pagamentoAprovadoPeloSafrapay({ purchasePayment: { authorizationCode: 'A1B2' } }), true);
  assert.equal(pagamentoAprovadoPeloSafrapay({ isTest: true, purchasePayment: { paymentStatus: 'refunded' } }), true);
  assert.equal(pedidoDeTeste({ purchasePayment: { authorizationCode: 'A1B2' } }), false);
});

function banco(pedidos) {
  const b = new FirestoreEmMemoria({ 'estabelecimentos/loja-1': { name: 'Mercearia Um' }, 'estabelecimentos/loja-1/Products/p1': { name: 'Arroz' } });
  Object.entries(pedidos).forEach(([id, dados]) => b.docs.set(`PurchaseRequests/${id}`, { companyReference: b.doc('estabelecimentos/loja-1'), clientId: 'c1', ...dados }));
  return new LojaNoAdmin({ firestore: b, auth: new AuthEmMemoria(), accessRepository: null });
}

test('B57-21 5: loja so com pedido pago na homologacao sai (1b); com outro pedido pago de verdade, nao', async () => {
  assert.equal((await banco({ h1: HML }).previaDaExclusao('loja-1')).caso, 'so_teste');
  assert.equal((await banco({ h1: HML, p2: { isTest: true, purchasePayment: { paymentStatus: 'paid' } } }).previaDaExclusao('loja-1')).caso, 'com_pedidos');
});
