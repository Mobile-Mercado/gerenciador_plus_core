const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { espelharContaDeTesteNoPedido } = require('./contaDeTeste');
const { segmentosQueMudaram } = require('./resumoClientes');

// AUD-01 A6: conta de teste fora de todos os numeros. O pedido novo de uma conta de teste recebe
// isTestAccount (o espelho que o painel grava ao marcar a conta), e a partir dele sai do resumo de
// vendas, do resumo de pedidos, do LTV e das buscas, pela regra unica isTest || isTestAccount.
function banco(usuarios = {}) {
  const gravados = [];
  return {
    gravados,
    collection: (nome) => ({
      doc: (id) => ({
        get: async () => ({ exists: Boolean(usuarios[id]), get: (campo) => usuarios[id]?.[campo] }),
        path: `${nome}/${id}`,
      }),
    }),
    ref: { update: async (dados) => { gravados.push(dados); } },
  };
}

test('A6: pedido novo de conta de teste recebe isTestAccount; de cliente comum, nada muda', async () => {
  const db = banco({ 'u-teste': { isTestAccount: true }, 'u-comum': { name: 'Ana' } });
  assert.equal(await espelharContaDeTesteNoPedido({ db, ref: db.ref, pedido: { clientId: 'u-teste' } }), true);
  assert.deepEqual(db.gravados, [{ isTestAccount: true }]);
  assert.equal(await espelharContaDeTesteNoPedido({ db, ref: db.ref, pedido: { clientId: 'u-comum' } }), false);
  assert.equal(await espelharContaDeTesteNoPedido({ db, ref: db.ref, pedido: { clientId: 'sem-cadastro' } }), false);
  // Ja espelhado ou sem cliente: nem le.
  assert.equal(await espelharContaDeTesteNoPedido({ db, ref: db.ref, pedido: { clientId: 'u-teste', isTestAccount: true } }), false);
  assert.equal(await espelharContaDeTesteNoPedido({ db, ref: db.ref, pedido: {} }), false);
  assert.equal(db.gravados.length, 1);
});

test('A6: o gatilho de pedido criado espelha a conta de teste', () => {
  const fonte = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(fonte, /exports\.espelharContaDeTesteNoPedido = onDocumentCreated\(\s*'PurchaseRequests\/\{orderId\}'/);
  assert.ok(fonte.includes('await espelharContaDeTesteNoPedido({'));
});

test('A6: o LTV medio do segmento nao conta a conta de teste', () => {
  const agora = new Date('2026-12-10T12:00:00Z');
  const recente = new Date('2026-12-08T12:00:00Z');
  const cliente = (chave, ltv, extra = {}) => ({ chave, resumo: { pedidos: 10, ltv, ultimoPedidoEm: recente, frequenciaDias: 5, segmento: null, ...extra } });
  // Sem a conta de teste de 100.000, a media e 200: o de 300 e VIP e o de 100 e Fiel. Com ela, os dois
  // seriam Fiel.
  const mudaram = segmentosQueMudaram({
    clientes: [cliente('a', 300), cliente('b', 100), cliente('t', 100000, { contaDeTeste: true })],
    agora,
  });
  assert.deepEqual(mudaram.filter((m) => m.chave !== 't'), [{ chave: 'a', segmento: 'VIP' }, { chave: 'b', segmento: 'Fiel' }]);
});
