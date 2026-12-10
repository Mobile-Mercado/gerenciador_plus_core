// Cola AUD-01, item A36: o card "Integrador · 24 h" da Home nao para em 500. O Core conta os itens
// das cargas das ultimas 24 h (IntegrationLogItems) em paginas e devolve so os numeros.
// Dados de exemplo. Falham com o codigo de antes: nao havia a contagem nem a rota.
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { Integrador24h } from '../src/application/integrador/Integrador24h.js';
import { resumoDas24h } from '../src/domain/integrador/ultimas24h.js';
import { FirestoreAlteradosHojeRepository } from '../src/infra/firebase/FirestoreAlteradosHojeRepository.js';
import { createIntegradorRoutes } from '../src/http/routes/integradorRoutes.js';
import { createPermissionGuard } from '../src/http/middlewares/requirePermission.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

const AGORA = new Date('2026-12-10T15:00:00Z');
const ITENS = 'estabelecimentos/loja-1/IntegrationLogItems';

// 1.200 produtos com estoque mudado nas ultimas 24 h (mais que os 500 da rota de dados), cada um
// em dois arquivos; mais um preco, um desativado, um de 25 h atras e um de outra loja.
function itensDeExemplo() {
  const itens = {};
  for (let indice = 0; indice < 1200; indice += 1) {
    const at = new Date(AGORA.getTime() - (indice + 1) * 60_000);
    itens[`${ITENS}/s${indice}a`] = { externalId: `p${indice}`, action: 'updated', stockFrom: 5, stockTo: 4, at };
    itens[`${ITENS}/s${indice}b`] = { externalId: `p${indice}`, action: 'updated', stockFrom: 4, stockTo: 3, at };
  }
  itens[`${ITENS}/preco`] = { barCode: '789', action: 'updated', priceFrom: 2, priceTo: 3, at: new Date('2026-12-10T14:59:00Z') };
  itens[`${ITENS}/saiu`] = { externalId: 'x1', action: 'updated', activeFrom: true, activeTo: false, at: new Date('2026-12-10T10:00:00Z') };
  itens[`${ITENS}/novo`] = { externalId: 'x2', action: 'created', at: new Date('2026-12-10T09:00:00Z') };
  itens[`${ITENS}/ignorado`] = { externalId: 'x3', action: 'orphan', at: new Date('2026-12-10T09:00:00Z') };
  itens[`${ITENS}/antigo`] = { externalId: 'velho', action: 'updated', priceFrom: 1, priceTo: 2, at: new Date('2026-12-09T14:00:00Z') };
  itens['estabelecimentos/loja-2/IntegrationLogItems/z'] = { externalId: 'outra', action: 'created', at: new Date('2026-12-10T14:00:00Z') };
  return itens;
}

function montar() {
  const banco = new FirestoreEmMemoria(itensDeExemplo());
  const repositorio = new FirestoreAlteradosHojeRepository({ firestore: banco, paraData: (data) => data, pagina: 300 });
  return new Integrador24h({ repositorio, clock: () => AGORA });
}

test('A36: a regra do card de antes, cada produto uma vez', () => {
  assert.deepEqual(resumoDas24h([
    { externalId: 'a', action: 'updated', priceFrom: 1, priceTo: 2, at: new Date('2026-12-10T10:00:00Z') },
    { externalId: 'a', action: 'updated', stockFrom: 1, stockTo: 0, at: new Date('2026-12-10T11:00:00Z') },
    { barCode: 'b', action: 'updated', priceFrom: null, priceTo: null },
    { externalId: 'c', action: 'unchanged', priceFrom: 1, priceTo: 2 },
    { action: 'created' },
  ]), { produtos: 2, precos: 1, estoques: 1, desativados: 0, ultimaAtualizacao: '2026-12-10T11:00:00.000Z' });
});

test('A36: conta mais de 500 itens, so das ultimas 24 h e so da loja', async () => {
  const resposta = await montar().contar({ lojaId: 'loja-1' });
  assert.deepEqual(resposta, {
    desde: '2026-12-09T15:00:00.000Z',
    produtos: 1203,
    precos: 1,
    estoques: 1200,
    desativados: 1,
    ultimaAtualizacao: '2026-12-10T14:59:00.000Z',
  });
});

test('A36: GET /api/integrador/ultimas-24h pede "Ver inicio" e devolve so os numeros', async () => {
  const contas = {
    'uid-dono': { hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: true, keys: [] } },
    'uid-inicio': { hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: false, keys: ['dashboard.view'] } },
    'uid-func': { hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: false, keys: ['requests.view'] } },
  };
  const { requirePermission, accountForRequest } = createPermissionGuard({
    accessRepository: { findAccountByClaims: async ({ uid }) => contas[uid] || { hasEstablishment: false } },
  });
  const app = express();
  app.use((request, _response, next) => { request.auth = { uid: request.headers['x-uid'], exp: 9999999999 }; next(); });
  app.use('/api/integrador', createIntegradorRoutes({ alteradosHoje: { contar: async () => ({}) }, integrador24h: montar(), requirePermission, accountForRequest }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const chamar = async (uid) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}/api/integrador/ultimas-24h`, { headers: { 'x-uid': uid } });
    return { status: r.status, corpo: await r.json() };
  };
  try {
    const dono = await chamar('uid-dono');
    assert.equal(dono.status, 200);
    assert.equal(dono.corpo.data.produtos, 1203);
    assert.equal((await chamar('uid-inicio')).status, 200);
    assert.equal((await chamar('uid-func')).status, 403);
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
});

test('A36: a rota esta ligada no servidor', async () => {
  const { readFileSync } = await import('node:fs');
  const servidor = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.ok(servidor.includes('integrador24h: new Integrador24h({ repositorio: new FirestoreAlteradosHojeRepository({ firestore }) }),'));
  assert.ok(app.includes('createIntegradorRoutes({ alteradosHoje, linhaDoMes, integrador24h, requirePermission, accountForRequest })'));
});
