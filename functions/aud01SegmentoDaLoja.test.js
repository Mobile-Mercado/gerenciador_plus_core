const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { segmentosQueMudaram } = require('./resumoClientes');

// AUD-01 A8: o segmento do cliente fica so no resumo do cliente de cada loja. A rotina da madrugada nao
// grava mais em Users (um so documento para todas as lojas: a ultima loja da passada vencia).
const DIA = 86400000;
const AGORA = new Date('2026-12-10T12:00:00Z');

test('A8: segmentosQueMudaram devolve so a chave e o segmento novo de cada cliente da loja', () => {
  const clientes = [
    { chave: 'u-1', resumo: { userId: 'u-1', pedidos: 1, ltv: 50, ultimoPedidoEm: new Date(AGORA - 2 * DIA), frequenciaDias: null, segmento: null } },
    { chave: 'u-2', resumo: { userId: 'u-2', pedidos: 1, ltv: 50, ultimoPedidoEm: new Date(AGORA - 2 * DIA), frequenciaDias: null, segmento: 'Novo' } },
    { chave: 'u-3', resumo: { userId: 'u-3', pedidos: 3, ltv: 50, ultimoPedidoEm: new Date(AGORA - 90 * DIA), frequenciaDias: 10, segmento: 'Fiel' } },
  ];
  assert.deepEqual(segmentosQueMudaram({ clientes, agora: AGORA }), [
    { chave: 'u-1', segmento: 'Novo' },
    { chave: 'u-3', segmento: 'Inativo' },
  ]);
});

test('A8: segmentarClientesNightly nao grava segmento em Users, so no bloco do resumo da loja', () => {
  const fonte = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const inicio = fonte.indexOf('exports.segmentarClientesNightly');
  const fim = fonte.indexOf('\nexports.', inicio + 10);
  const rotina = fonte.slice(inicio, fim);
  assert.ok(rotina.includes('segmentosQueMudaram('));
  assert.equal(/collection\('Users'\)/.test(rotina), false, 'nao toca em Users');
  assert.ok(rotina.includes('clientes: { [chave]: { segmento } }'));
});
