import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Cola do Thay B57-152, Parte A (tabela aprovada em 08/12): uma gravação de app (SDK do cliente,
// que passa pelas regras) só mantém o status, avança pela tabela ou encerra o pedido; pedido
// encerrado não reabre. Status fora da tabela não bloqueia. Vale nas duas coleções de pedido.
// O caso que motivou: 000456 da Zero Grau, em waitingForDelivery, e uma gravação atrasada do
// App Gerenciador Android voltando para separatingOrder.
const REGRAS = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('B57-152: a regra do status está nas duas coleções de pedido e substitui a voltaDaRetirada', () => {
  assert.match(REGRAS, /function statusDoPedidoPermitido\(\)/);
  assert.doesNotMatch(REGRAS, /voltaDaRetirada/);
  const raiz = REGRAS.indexOf('match /PurchaseRequests/{orderId} {');
  const daLoja = REGRAS.indexOf('match /PurchaseRequests/{orderId} {', raiz + 10);
  assert.ok(raiz > 0 && daLoja > raiz);
  assert.match(REGRAS.slice(raiz, raiz + 300), /allow update: if request\.auth != null && statusDoPedidoPermitido\(\);/);
  assert.match(REGRAS.slice(daLoja, daLoja + 300), /allow update: if isAdminOf\(estabId\) && statusDoPedidoPermitido\(\);/);
});

// No emulador do Firestore: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test
// test/B57-152-StatusDoPedidoNaoVolta.test.js, com o emulador rodando (firebase emulators:exec).
const EMULADOR = process.env.FIRESTORE_EMULATOR_HOST;
const PROJETO = 'b57-152-regras';
const BASE = `http://${EMULADOR}/v1/projects/${PROJETO}/databases/(default)/documents`;
const LOJA = 'loja-teste';
const base64 = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
const token = (uid, claims = {}) => `${base64({ alg: 'none', typ: 'JWT' })}.${base64({ sub: uid, user_id: uid, iat: 0, exp: 4102444800, aud: PROJETO, iss: `https://securetoken.google.com/${PROJETO}`, ...claims })}.`;

async function chamar(caminho, { metodo = 'GET', corpo, autorizacao } = {}) {
  const resposta = await fetch(caminho, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(autorizacao ? { authorization: autorizacao } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return resposta.status;
}

const texto = (v) => ({ stringValue: v });
const pedido = (status) => ({
  currentPurchaseStatus: texto(status),
  statusList: { arrayValue: { values: [{ mapValue: { fields: { purchaseStatus: texto(status) } } }] } },
  productsCart: { arrayValue: { values: [{ mapValue: { fields: { id: texto('item-1') } } }] } },
});

function gravar(caminho, campos, autorizacao) {
  const nome = `projects/${PROJETO}/databases/(default)/documents/${caminho}`;
  return chamar(`${BASE}:commit`, { metodo: 'POST', autorizacao, corpo: { writes: [{ update: { name: nome, fields: campos } }] } });
}

// Pedido no status [antes]; o app grava [depois] (com os itens, como a separação faz).
async function mudar(colecao, antes, depois) {
  const id = `p-${Math.random().toString(36).slice(2)}`;
  const caminho = colecao === 'raiz' ? `PurchaseRequests/${id}` : `estabelecimentos/${LOJA}/PurchaseRequests/${id}`;
  assert.equal(await gravar(caminho, pedido(antes), 'Bearer owner'), 200);
  const app = colecao === 'raiz' ? `Bearer ${token('cliente-ou-loja')}` : `Bearer ${token('dono', { adminOf: LOJA })}`;
  return gravar(caminho, pedido(depois), app);
}

const P = (s) => `PurchaseStatus.${s}`;

// Tabela aprovada: o que um app pode gravar a partir de cada status (além de manter o mesmo).
const LEGITIMAS = [
  ['waitingForOrderPayment', 'pending'], ['waitingForOrderPayment', 'canceled'], ['waitingForOrderPayment', 'giveUp'],
  ['pending', 'accepted'], ['pending', 'denied'], ['pending', 'giveUp'], ['pending', 'canceled'],
  ['accepted', 'separatingOrder'], ['accepted', 'canceled'],
  ['separatingOrder', 'readyForPickup'], ['separatingOrder', 'waitingForDelivery'], ['separatingOrder', 'canceled'],
  ['readyForPickup', 'completed'], ['readyForPickup', 'canceled'],
  ['waitingForDelivery', 'deliveryRoute'], ['waitingForDelivery', 'completed'], ['waitingForDelivery', 'canceled'],
  ['deliveryRoute', 'completed'], ['deliveryRoute', 'canceled'],
  ['completed', 'deliveryConfirmed'], ['completed', 'devolution'], ['completed', 'returned'],
];
const MESMO_STATUS = ['waitingForOrderPayment', 'pending', 'accepted', 'separatingOrder', 'readyForPickup', 'waitingForDelivery', 'deliveryRoute', 'completed', 'denied', 'canceled', 'giveUp'];
const RECUSADAS = [
  ['waitingForDelivery', 'separatingOrder'], // o 000456
  ['deliveryRoute', 'waitingForDelivery'], ['deliveryRoute', 'separatingOrder'],
  ['separatingOrder', 'accepted'], ['separatingOrder', 'pending'], ['accepted', 'pending'],
  ['readyForPickup', 'accepted'], ['readyForPickup', 'pending'], ['readyForPickup', 'separatingOrder'], ['readyForPickup', 'waitingForDelivery'],
  ['waitingForDelivery', 'accepted'], ['waitingForDelivery', 'readyForPickup'],
  ['completed', 'canceled'], ['completed', 'deliveryRoute'], ['completed', 'pending'],
  ['canceled', 'pending'], ['canceled', 'accepted'], ['denied', 'accepted'], ['denied', 'pending'], ['giveUp', 'pending'],
  ['pending', 'waitingForOrderPayment'],
];

test('B57-152 no emulador: o 000456 é recusado, cada mudança legítima passa, nas duas coleções e nos dois formatos', { skip: !EMULADOR && 'sem FIRESTORE_EMULATOR_HOST' }, async () => {
  const regras = { rules: { files: [{ name: 'firestore.rules', content: REGRAS }] } };
  assert.equal(await chamar(`http://${EMULADOR}/emulator/v1/projects/${PROJETO}:securityRules`, { metodo: 'PUT', corpo: regras, autorizacao: 'Bearer owner' }), 200);
  const erros = [];
  const conferir = async (colecao, antes, depois, esperado) => {
    const status = await mudar(colecao, antes, depois);
    if (status !== esperado) erros.push(`${colecao}: ${antes} -> ${depois} deu ${status}, esperado ${esperado}`);
  };
  for (const colecao of ['raiz', 'loja']) {
    // O caso do 000456, no formato que o app grava.
    await conferir(colecao, P('waitingForDelivery'), P('separatingOrder'), 403);
    for (const [antes, depois] of LEGITIMAS) await conferir(colecao, P(antes), P(depois), 200);
    for (const s of MESMO_STATUS) await conferir(colecao, P(s), P(s), 200);
    for (const [antes, depois] of RECUSADAS) await conferir(colecao, P(antes), P(depois), 403);
    // Formato curto (sem "PurchaseStatus.") e misturado.
    await conferir(colecao, 'waitingForDelivery', 'separatingOrder', 403);
    await conferir(colecao, P('readyForPickup'), 'accepted', 403);
    await conferir(colecao, 'accepted', P('separatingOrder'), 200);
    // Status fora da tabela não bloqueia (pedidos antigos).
    await conferir(colecao, 'waiting', P('accepted'), 200);
    await conferir(colecao, P('separatingOrder'), 'picking', 200);
  }
  assert.deepEqual(erros, []);
});
