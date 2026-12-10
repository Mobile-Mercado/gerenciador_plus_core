// Cola AUD-01, item A32: quando o entregador envia "Nao consegui entregar" (rota /api/entrega/nao-entregue
// do Core grava entregaNaoFeita no pedido), a loja recebe o aviso no App Gerenciador (push, como o de
// pedido) e no navegador do gerenciador web: "Pedido #000412: o entregador nao conseguiu entregar.
// Motivo: {motivo}". Um aviso por envio, mesmo com o gatilho repetido.
// Falha com o codigo de antes: nao havia o modulo nem o gatilho.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  KIND_DO_AVISO,
  avisarEntregaNaoFeitaUmaVez,
  avisoDeEntregaNaoFeita,
} = require('./avisoDeEntregaNaoFeita');

const FieldValue = { serverTimestamp: () => ({ serverTimestamp: true }) };
const EM = { toMillis: () => 1765389600000 };
const DEPOIS = {
  orderNumber: '000412',
  companyReference: { id: 'loja-1' },
  entregaNaoFeita: { motivo: 'Cliente não atendeu.', em: EM, por: 'Joao', origem: 'entregador_link' },
};

function firestoreFalso(documentos = {}) {
  const banco = new Map(Object.entries(documentos));
  const doc = (caminho) => ({
    path: caminho,
    async get() {
      const dados = banco.get(caminho);
      return { exists: dados !== undefined, data: () => dados };
    },
    async create(dados) {
      if (banco.has(caminho)) {
        const erro = new Error('ALREADY_EXISTS');
        erro.code = 6;
        throw erro;
      }
      banco.set(caminho, dados);
    },
    collection: (nome) => ({ doc: (id) => doc(`${caminho}/${nome}/${id}`) }),
  });
  return { banco, collection: (nome) => ({ doc: (id) => doc(`${nome}/${id}`) }) };
}

test('A32: o texto do aviso e o da cola, com o numero real e o motivo', () => {
  const aviso = avisoDeEntregaNaoFeita({ antes: {}, depois: DEPOIS, pedidoId: 'p1' });
  assert.equal(aviso.title, 'Pedido #000412: o entregador não conseguiu entregar.');
  assert.equal(aviso.body, 'Motivo: Cliente não atendeu.');
  assert.equal(`${aviso.title} ${aviso.body}`, 'Pedido #000412: o entregador não conseguiu entregar. Motivo: Cliente não atendeu.');
  assert.equal(aviso.url, '/pedidos');
  assert.deepEqual(aviso.data, { kind: KIND_DO_AVISO, orderId: 'p1', orderNumber: '000412', companyId: 'loja-1' });
});

test('A32: sem envio novo do entregador, nao avisa', () => {
  assert.equal(avisoDeEntregaNaoFeita({ antes: DEPOIS, depois: { ...DEPOIS, total: 10 }, pedidoId: 'p1' }), null);
  assert.equal(avisoDeEntregaNaoFeita({ antes: {}, depois: { orderNumber: '1' }, pedidoId: 'p1' }), null);
  assert.equal(avisoDeEntregaNaoFeita({ antes: {}, depois: { ...DEPOIS, entregaNaoFeita: { motivo: '  ', em: EM } }, pedidoId: 'p1' }), null);
  // Segundo envio (outra hora): avisa de novo.
  const novo = { ...DEPOIS, entregaNaoFeita: { ...DEPOIS.entregaNaoFeita, em: { toMillis: () => 1765389700000 } } };
  assert.ok(avisoDeEntregaNaoFeita({ antes: DEPOIS, depois: novo, pedidoId: 'p1' }));
  // Sem numero, os 6 ultimos do id, como os outros avisos de pedido.
  assert.equal(avisoDeEntregaNaoFeita({ antes: {}, depois: { ...DEPOIS, orderNumber: '' }, pedidoId: 'abcdefxyz123' }).title, 'Pedido #XYZ123: o entregador não conseguiu entregar.');
});

test('A32: manda ao App Gerenciador do dono e ao navegador da loja, uma vez por envio', async () => {
  const db = firestoreFalso({ 'estabelecimentos/loja-1': { userReference: { id: 'dono-1' } } });
  const app = [];
  const web = [];
  const chamar = () => avisarEntregaNaoFeitaUmaVez({
    db,
    FieldValue,
    antes: {},
    depois: DEPOIS,
    pedidoId: 'p1',
    enviarAoApp: async (aviso) => { app.push(aviso); },
    enviarAvisoParaLoja: async (aviso) => { web.push(aviso); },
  });
  assert.deepEqual(await chamar(), { enviado: true });
  assert.deepEqual(await chamar(), { enviado: false, motivo: 'ja_avisado' });
  assert.equal(app.length, 1);
  assert.equal(web.length, 1);
  assert.equal(app[0].lojaId, 'loja-1');
  assert.equal(app[0].donoId, 'dono-1');
  assert.equal(app[0].title, 'Pedido #000412: o entregador não conseguiu entregar.');
  assert.equal(web[0].companyId, 'loja-1');
  assert.equal(web[0].body, 'Motivo: Cliente não atendeu.');
  assert.equal(web[0].tag, 'entrega-nao-feita-p1');
  assert.ok(db.banco.has('PurchaseRequests/p1/Avisos/entregaNaoFeita-1765389600000'));
});

test('A32: falha num canal nao impede o outro', async () => {
  const db = firestoreFalso({ 'estabelecimentos/loja-1': { userReference: { id: 'dono-1' } } });
  const web = [];
  const resultado = await avisarEntregaNaoFeitaUmaVez({
    db,
    FieldValue,
    antes: {},
    depois: DEPOIS,
    pedidoId: 'p1',
    enviarAoApp: async () => { throw new Error('fcm fora'); },
    enviarAvisoParaLoja: async (aviso) => { web.push(aviso); },
  });
  assert.deepEqual(resultado, { enviado: true });
  assert.equal(web.length, 1);
});

test('A32: o gatilho avisarEntregaNaoFeita esta no index e usa os dois envios de hoje', () => {
  const index = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const trecho = index.slice(index.indexOf('exports.avisarEntregaNaoFeita'), index.indexOf('exports.avisarEntregaNaoFeita') + 1500);
  assert.ok(trecho.includes("onDocumentUpdated(\n  'PurchaseRequests/{orderId}',"));
  assert.ok(trecho.includes('avisarEntregaNaoFeitaUmaVez({'));
  assert.ok(trecho.includes('enviarAoAppDoLojista({ db, messaging: admin.messaging(), contar,'));
  assert.ok(trecho.includes('enviarAvisoParaLoja,'));
});
