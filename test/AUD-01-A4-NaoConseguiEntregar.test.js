// Cola AUD-01, itens A4 e A32: "Nao consegui entregar" da pagina do entregador grava o motivo no
// pedido pela rota do link (POST /api/entrega/nao-entregue). O status do pedido nao muda: a loja ve o
// motivo e decide. O aviso a loja sai pelo gatilho avisarEntregaNaoFeita (functions).
// Falha com o codigo de antes: nao havia a rota nem o campo.
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {
  CAMPOS_DE_ESCRITA, DeliveryByCodeUseCase, STATUS_DE_ESPERA, STATUS_DE_ROTA, TAMANHO_DO_MOTIVO_DO_ENTREGADOR,
} from '../src/application/delivery/DeliveryByCodeUseCase.js';
import { createDeliveryRoutes } from '../src/http/routes/deliveryRoutes.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';

const AGORA = new Date('2026-12-10T18:00:00Z');

function pedido(extra = {}) {
  return {
    orderNumber: '000412',
    companyName: 'Super Zero Grau',
    clientName: 'Maria',
    deliveryPerson: { name: 'Joao Entregador' },
    productsCart: [{ id: 'a' }],
    total: 50,
    currentPurchaseStatus: STATUS_DE_ROTA,
    statusList: [{ purchaseStatus: STATUS_DE_ROTA, createdAt: AGORA }],
    deliveryCode: 'A7K2Z9',
    companyReference: { id: 'loja-1', path: 'estabelecimentos/loja-1', get: async () => ({ data: () => ({ name: 'Super Zero Grau' }) }) },
    ...extra,
  };
}

function firestoreFalso(pedidos) {
  const documentos = new Map(Object.entries(pedidos));
  const snapshot = (id) => ({
    id,
    ref: { path: `PurchaseRequests/${id}`, get: async () => snapshot(id) },
    data: () => documentos.get(id),
    get: (campo) => documentos.get(id)[campo],
  });
  const consulta = (codigo, limite) => ({
    async get() {
      const achados = [...documentos.keys()].filter((id) => documentos.get(id).deliveryCode === codigo).slice(0, limite).map(snapshot);
      return { docs: achados, size: achados.length };
    },
  });
  return {
    documentos,
    collection: () => ({ where: (_campo, _operador, codigo) => ({ limit: (limite) => consulta(codigo, limite) }) }),
    async runTransaction(tarefa) {
      const escritas = [];
      const resultado = await tarefa({
        get: (alvo) => (alvo && alvo.get ? alvo.get() : { data: () => null }),
        update: (ref, dados) => escritas.push({ ref, dados }),
      });
      escritas.forEach(({ ref, dados }) => {
        const id = ref.path.split('/')[1];
        documentos.set(id, { ...documentos.get(id), ...dados });
      });
      return resultado;
    },
  };
}

function servidor(pedidos) {
  const firestore = firestoreFalso(pedidos);
  const app = express();
  app.use(express.json());
  app.use('/api/entrega', createDeliveryRoutes({ deliveryByCodeUseCase: new DeliveryByCodeUseCase({ firestore, clock: () => AGORA }) }));
  app.use(errorHandler);
  return { app, firestore };
}

let ip = 0;
async function chamar(app, corpo) {
  const server = app.listen(0);
  ip += 1;
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/entrega/nao-entregue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.9.0.${ip}` },
      body: JSON.stringify(corpo),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    server.close();
  }
}

test('A4: o motivo fica gravado no pedido em rota, sem mudar o status', async () => {
  const { app, firestore } = servidor({ p1: pedido() });
  const { status, body } = await chamar(app, { codigo: 'A7K2Z9', motivo: '  Cliente não atendeu.  ' });
  assert.equal(status, 200);
  assert.deepEqual(body.data, { registrado: true, pedido: '000412' });
  const gravado = firestore.documentos.get('p1');
  assert.equal(gravado.currentPurchaseStatus, STATUS_DE_ROTA);
  assert.equal(gravado.statusList.length, 1);
  assert.equal(gravado.entregaNaoFeita.motivo, 'Cliente não atendeu.');
  assert.equal(gravado.entregaNaoFeita.por, 'Joao Entregador');
  assert.equal(gravado.entregaNaoFeita.origem, 'entregador_link');
  assert.equal(gravado.entregaNaoFeita.em.toDate().toISOString(), AGORA.toISOString());
  const novos = Object.keys(gravado).filter((campo) => !Object.keys(pedido()).includes(campo));
  assert.deepEqual(novos, ['entregaNaoFeita']);
  assert.ok(CAMPOS_DE_ESCRITA.has('entregaNaoFeita'));
});

test('A4: motivo vazio, longo demais ou que nao e texto e recusado (400)', async () => {
  const { app, firestore } = servidor({ p1: pedido() });
  assert.equal(TAMANHO_DO_MOTIVO_DO_ENTREGADOR, 500);
  for (const motivo of ['   ', 'x'.repeat(501), 12, undefined]) {
    const { status } = await chamar(app, { codigo: 'A7K2Z9', motivo });
    assert.equal(status, 400, String(motivo).slice(0, 10));
  }
  assert.equal(firestore.documentos.get('p1').entregaNaoFeita, undefined);
});

test('A4: pedido fora de rota, entregue ou codigo errado responde link invalido, sem gravar', async () => {
  const { app, firestore } = servidor({
    p1: pedido({ currentPurchaseStatus: 'PurchaseStatus.completed' }),
    p2: pedido({ deliveryCode: 'B7K2Z9', currentPurchaseStatus: STATUS_DE_ESPERA }),
  });
  assert.equal((await chamar(app, { codigo: 'A7K2Z9', motivo: 'Chuva' })).status, 404);
  assert.equal((await chamar(app, { codigo: 'B7K2Z9', motivo: 'Chuva' })).status, 404);
  assert.equal((await chamar(app, { codigo: 'ZZZZZZ', motivo: 'Chuva' })).status, 404);
  assert.equal(firestore.documentos.get('p1').entregaNaoFeita, undefined);
  assert.equal(firestore.documentos.get('p2').entregaNaoFeita, undefined);
});
