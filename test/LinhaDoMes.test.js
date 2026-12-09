// Cola 102, item 4: rota da linha do tempo do mes do integrador (GET /api/integrador/mes). So le o que a
// funcao registrarLinhaDoIntegrador gravou; a colecao nao passa pelo BFF. Dados de exemplo.
// Falham com o codigo de antes: a rota, o caso de uso e o bloqueio da colecao nao existiam.
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { LinhaDoMes } from '../src/application/integrador/LinhaDoMes.js';
import { FirestoreLinhaDoMesRepository } from '../src/infra/firebase/FirestoreLinhaDoMesRepository.js';
import { createIntegradorRoutes } from '../src/http/routes/integradorRoutes.js';
import { createPermissionGuard } from '../src/http/middlewares/requirePermission.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';
import { ManagerDataAccessPolicy } from '../src/infra/firebase/ManagerDataAccessPolicy.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

const AGORA = new Date('2026-11-28T15:00:00Z');
const L = 'estabelecimentos/loja-1/LinhaDoIntegrador';
const d = (iso) => new Date(iso);

function montar() {
  const banco = new FirestoreEmMemoria({
    [`${L}/2026-11`]: {
      mes: '2026-11',
      segmentos: [
        { estado: 'normal', de: d('2026-11-14T10:00:00Z'), ate: d('2026-11-16T16:30:00Z') },
        { estado: 'parado', de: d('2026-11-16T16:30:00Z'), ate: d('2026-11-18T14:00:00Z') },
        { estado: 'estranho', de: d('2026-11-18T14:00:00Z'), ate: d('2026-11-18T15:00:00Z') },
        { estado: 'sem_arquivo', de: d('2026-11-21T23:36:00Z'), ate: d('2026-11-28T14:26:00Z') },
      ],
    },
    [`${L}/controle`]: { ultimaPassadaEm: d('2026-11-28T14:55:00Z') },
  });
  return new LinhaDoMes({ repositorio: new FirestoreLinhaDoMesRepository({ firestore: banco }), clock: () => AGORA });
}

test('Cola 102: le os trechos do mes (padrao: mes atual de Sao Paulo) e ignora estado desconhecido', async () => {
  const linha = montar();
  const mes = await linha.ler({ lojaId: 'loja-1' });
  assert.equal(mes.mes, '2026-11');
  assert.equal(mes.agora, AGORA.toISOString());
  assert.deepEqual(mes.segmentos.map((s) => s.estado), ['normal', 'parado', 'sem_arquivo']);
  assert.equal(mes.segmentos[1].de, '2026-11-16T16:30:00.000Z');
  assert.deepEqual(await linha.ler({ lojaId: 'loja-1', mes: '2026-10' }), { mes: '2026-10', agora: AGORA.toISOString(), segmentos: [] });
  await assert.rejects(linha.ler({ lojaId: 'loja-1', mes: '2026-13' }), /Mês inválido/);
});

test('Cola 102: GET /api/integrador/mes pela conta, com a permissao de ver logs', async () => {
  const linhaDoMes = montar();
  const contas = {
    'uid-dono': { hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: true, keys: [] } },
    'uid-func': { hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: false, keys: ['requests.view'] } },
  };
  const { requirePermission, accountForRequest } = createPermissionGuard({
    accessRepository: { findAccountByClaims: async ({ uid }) => contas[uid] || { hasEstablishment: false } },
  });
  const app = express();
  app.use((request, _response, next) => { request.auth = { uid: request.headers['x-uid'], exp: 9999999999 }; next(); });
  app.use('/api/integrador', createIntegradorRoutes({ alteradosHoje: { contar: async () => ({}) }, linhaDoMes, requirePermission, accountForRequest }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const chamar = async (caminho, uid = 'uid-dono') => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}/api/integrador${caminho}`, { headers: { 'x-uid': uid } });
    return { status: r.status, corpo: await r.json() };
  };
  try {
    const ok = await chamar('/mes?mes=2026-11');
    assert.equal(ok.status, 200);
    assert.equal(ok.corpo.data.segmentos.length, 3);
    assert.equal((await chamar('/mes')).corpo.data.mes, '2026-11');
    assert.equal((await chamar('/mes?mes=novembro')).status, 400);
    assert.equal((await chamar('/mes', 'uid-func')).status, 403);
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
});

test('Cola 102: o BFF nao le nem grava LinhaDoIntegrador', async () => {
  const policy = new ManagerDataAccessPolicy({ firestore: new FirestoreEmMemoria({}) });
  const actor = { uid: 'uid-dono', establishmentId: 'loja-1', hasEstablishment: true };
  const negado = (erro) => erro.statusCode === 403;
  await assert.rejects(policy.assertRead({ actor, target: { kind: 'collection', path: 'estabelecimentos/loja-1/LinhaDoIntegrador' } }), negado);
  await assert.rejects(policy.assertRead({ actor, target: { kind: 'document', path: 'estabelecimentos/loja-1/LinhaDoIntegrador/2026-11' } }), negado);
  await assert.rejects(policy.assertMutation({
    actor, mutation: { operation: 'set', options: { merge: true }, target: { kind: 'document', path: 'estabelecimentos/loja-1/LinhaDoIntegrador/2026-11' }, data: { segmentos: [] } },
  }), negado);
});

// Cola 104, item 3: estado agora para a faixa ("Sem arquivo do Linear desde HH:MM"), lido do controle
// gravado pela funcao. Falha com o codigo de antes: a rota GET /agora e estadoAgora nao existiam.
test('Cola 104: GET /api/integrador/agora devolve o estado da funcao e a hora do ultimo arquivo', async () => {
  const controle = (dados) => new LinhaDoMes({
    repositorio: new FirestoreLinhaDoMesRepository({ firestore: new FirestoreEmMemoria({ [`${L}/controle`]: dados }) }),
    clock: () => AGORA,
  });
  const semArquivo = controle({ ultimaPassadaEm: d('2026-11-28T14:55:00Z'), estadoAgora: 'sem_arquivo', ultimoArquivoEm: d('2026-11-28T12:42:00Z') });
  assert.deepEqual(await semArquivo.estadoAgora({ lojaId: 'loja-1' }), {
    estado: 'sem_arquivo', desde: '2026-11-28T12:42:00.000Z', em: '2026-11-28T14:55:00.000Z',
    // Cola 117: sem as horas de chegada gravadas, os blocos vem vazios.
    produtos: null, promocoes: null,
  });
  // Normal ou parado: sem hora.
  assert.equal((await controle({ ultimaPassadaEm: d('2026-11-28T14:55:00Z'), estadoAgora: 'normal', ultimoArquivoEm: d('2026-11-28T14:50:00Z') })
    .estadoAgora({ lojaId: 'loja-1' })).desde, null);
  // Passada de mais de 15 min atras nao vale.
  assert.equal((await controle({ ultimaPassadaEm: d('2026-11-28T14:40:00Z'), estadoAgora: 'sem_arquivo', ultimoArquivoEm: d('2026-11-28T12:42:00Z') })
    .estadoAgora({ lojaId: 'loja-1' })).estado, null);
  const { requirePermission, accountForRequest } = createPermissionGuard({
    accessRepository: { findAccountByClaims: async () => ({ hasEstablishment: true, establishmentId: 'loja-1', permissions: { isAdmin: true, keys: [] } }) },
  });
  const app = express();
  app.use((request, _response, next) => { request.auth = { uid: 'uid-dono', exp: 9999999999 }; next(); });
  app.use('/api/integrador', createIntegradorRoutes({ alteradosHoje: { contar: async () => ({}) }, linhaDoMes: semArquivo, requirePermission, accountForRequest }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}/api/integrador/agora`);
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).data.estado, 'sem_arquivo');
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
});

// Cola 117, item 2: caixa de status. /agora devolve a hora de CHEGADA do ultimo arquivo de produto e do
// ultimo de promocao (gravadas pela funcao da linha) e se cada um ja passou 2 h uteis sem arquivo novo.
// Falha com o codigo de antes (estadoAgora nao devolvia produtos nem promocoes).
test('Cola 117: /agora devolve produtos e promocoes com a hora de chegada e o alerta de 2 h uteis', async () => {
  const linha = new LinhaDoMes({
    repositorio: new FirestoreLinhaDoMesRepository({ firestore: new FirestoreEmMemoria({ [`${L}/controle`]: {
      ultimaPassadaEm: d('2026-11-28T14:55:00Z'), estadoAgora: 'sem_arquivo', ultimoArquivoEm: d('2026-11-28T12:42:00Z'),
      // Produto chegou 12:43 (alerta 14:43, ja passou): amarelo. Promocao chegou 14:13 (alerta 16:13): normal.
      produtosRecebidosEm: d('2026-11-28T12:43:10Z'), produtosAlertaEm: d('2026-11-28T14:43:10Z'),
      promocoesRecebidasEm: d('2026-11-28T14:13:00Z'), promocoesAlertaEm: d('2026-11-28T16:13:00Z'),
    } }) }),
    clock: () => AGORA,
  });
  const agora = await linha.estadoAgora({ lojaId: 'loja-1' });
  assert.deepEqual(agora.produtos, { recebidosEm: '2026-11-28T12:43:10.000Z', alerta: true });
  assert.deepEqual(agora.promocoes, { recebidosEm: '2026-11-28T14:13:00.000Z', alerta: false });
});
