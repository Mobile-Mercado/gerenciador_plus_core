import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-20, itens 1 e 2a: a loja sem pedidos sai de vez com os produtos (1a); a loja so com
// pedidos de teste, sem nenhum pagamento aprovado pelo SafraPay, tambem (1b); com algum pedido real,
// ou com pagamento aprovado mesmo num pedido de teste, nao (1d). Na hora de excluir, o Core confere
// de novo os pedidos (contando cancelados e de teste) e o pagamento.
const HORA = () => new Date('2026-11-28T12:00:00Z');
const TEXTO_1D = 'Esta loja tem pedidos: não se exclui. Dá para desligar no app.';

function banco() {
  const dados = {
    'estabelecimentos/loja-1': { name: 'Mercearia Um' },
    'estabelecimentos/loja-1/Products/p1': { name: 'Arroz' },
    'estabelecimentos/loja-1/Products/p2': { name: 'Feijão' },
    'Users/cliente-teste': { userAuthId: 'cliente-teste', isTestAccount: true },
    'Users/cliente-real': { userAuthId: 'cliente-real' },
  };
  const b = new FirestoreEmMemoria(dados);
  return b;
}

function pedido(b, id, lojaId, extra = {}) {
  b.docs.set(`PurchaseRequests/${id}`, { companyReference: b.doc(`estabelecimentos/${lojaId}`), clientId: 'cliente-real', ...extra });
}

const admin = (b) => new LojaNoAdmin({ firestore: b, auth: new AuthEmMemoria(), accessRepository: null, serverTimestamp: HORA });

test('B57-20 1a: loja sem pedidos e com produtos pode sair de vez', async () => {
  const b = banco();
  const previa = await admin(b).previaDaExclusao('loja-1');
  assert.equal(previa.caso, 'sem_pedidos');
  assert.equal(previa.podeExcluir, true);
  assert.equal(previa.produtos, 2);
  assert.equal(previa.pedidos, 0);
  assert.equal(previa.pedidosDeTeste, 0);
});

test('B57-20 1b: so pedidos de teste (isTest, isTestAccount ou cliente de teste), cancelado conta, sem pagamento aprovado', async () => {
  const b = banco();
  pedido(b, 'pt1', 'loja-1', { isTest: true, currentPurchaseStatus: 'PurchaseStatus.canceled', purchasePayment: { paymentStatus: 'pending' } });
  pedido(b, 'pt2', 'loja-1', { isTestAccount: true, purchasePayment: { paymentStatus: 'canceled' } });
  pedido(b, 'pt3', 'loja-1', { clientId: 'cliente-teste' });
  const previa = await admin(b).previaDaExclusao('loja-1');
  assert.equal(previa.caso, 'so_teste');
  assert.equal(previa.podeExcluir, true);
  assert.equal(previa.pedidos, 3);
  assert.equal(previa.pedidosDeTeste, 3);
});

test('B57-20 1d e 2a: com um pedido real (mesmo cancelado) a loja nao sai, e o Core recusa', async () => {
  const b = banco();
  pedido(b, 'pt1', 'loja-1', { isTest: true });
  pedido(b, 'real', 'loja-1', { currentPurchaseStatus: 'PurchaseStatus.canceled' });
  const lojas = admin(b);
  const previa = await lojas.previaDaExclusao('loja-1');
  assert.equal(previa.caso, 'com_pedidos');
  assert.equal(previa.podeExcluir, false);
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia Um'), (erro) => erro.code === 'loja_com_pedidos' && erro.statusCode === 409 && erro.message === TEXTO_1D);
  assert.ok(b.dados('estabelecimentos/loja-1'));
  assert.ok(b.dados('estabelecimentos/loja-1/Products/p1'));
  assert.ok(b.dados('PurchaseRequests/real'));
});

test('B57-20 2a: pedido de teste com pagamento aprovado pelo SafraPay nao deixa a loja sair', async () => {
  const aprovados = [
    { purchasePayment: { paymentStatus: 'paid' } },
    { purchasePayment: { paymentStatus: 'paidAwaitingConfirmation', responseCode: '00', authorizationCode: 'A1' } },
    { purchasePayment: { paymentStatus: 'refunded' } },
    // Cola B57-21, item 5: o 'HMLTEST' da homologacao saiu daqui (conta como teste).
    { purchasePayment: { paymentStatus: 'canceled', authorizationCode: 'A9' } },
    { paymentStatus: 'captured' },
  ];
  for (const extra of aprovados) {
    const b = banco();
    pedido(b, 'pt1', 'loja-1', { isTest: true, ...extra });
    const lojas = admin(b);
    const previa = await lojas.previaDaExclusao('loja-1');
    assert.equal(previa.caso, 'com_pedidos', JSON.stringify(extra));
    await assert.rejects(lojas.excluir('loja-1', 'Mercearia Um'), (erro) => erro.code === 'loja_com_pedidos');
    assert.ok(b.dados('PurchaseRequests/pt1'));
    assert.ok(b.dados('estabelecimentos/loja-1'));
  }
});

test('B57-20 2a: a exclusao confere de novo na hora (pedido real que chegou depois da previa)', async () => {
  const b = banco();
  const lojas = admin(b);
  assert.equal((await lojas.previaDaExclusao('loja-1')).podeExcluir, true);
  pedido(b, 'novo', 'loja-1');
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia Um'), (erro) => erro.code === 'loja_com_pedidos');
  assert.ok(b.dados('estabelecimentos/loja-1/Products/p2'));
});

test('B57-20 2a: pedido de outra loja nao conta', async () => {
  const b = banco();
  b.docs.set('estabelecimentos/loja-10', { name: 'Outra' });
  pedido(b, 'real-da-outra', 'loja-10');
  const previa = await admin(b).previaDaExclusao('loja-1');
  assert.equal(previa.caso, 'sem_pedidos');
  assert.equal(previa.pedidos, 0);
});

test('B57-20 2a: pedido real que chega entre a previa (0 pedidos) e a exclusao tambem faz o Core recusar', async () => {
  const b = banco();
  const lojas = admin(b);
  const previaSemPedidos = await lojas.previaDaExclusao('loja-1');
  pedido(b, 'chegou-agora', 'loja-1');
  lojas.previaDaExclusao = async () => previaSemPedidos;
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia Um'), (erro) => erro.code === 'loja_com_pedidos');
  assert.ok(b.dados('estabelecimentos/loja-1/Products/p1'));
  assert.ok(b.dados('PurchaseRequests/chegou-agora'));
});
