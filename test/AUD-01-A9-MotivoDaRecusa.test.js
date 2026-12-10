import assert from 'node:assert/strict';
import test from 'node:test';
import { ManagerDataAccessPolicy, TAMANHO_DO_MOTIVO_DA_RECUSA } from '../src/infra/firebase/ManagerDataAccessPolicy.js';

// Cola AUD-01, item A9: "Recusar pedido" do web manda o motivo (cancelReason) junto com a recusa,
// como o App Gerenciador. O Core aceita cancelReason so com a recusa ou o cancelamento, so texto e
// com tamanho limitado. Falha com o codigo de antes: cancelReason era recusado (403).
const funcionario = (keys) => ({
  uid: 'uid-func',
  userId: 'store-1',
  establishmentId: 'store-1',
  hasEstablishment: true,
  permissions: { isAdmin: false, groupId: 'g1', keys },
});

function firestoreDoPedido(status) {
  const pedido = { companyReference: { id: 'store-1' }, currentPurchaseStatus: `PurchaseStatus.${status}` };
  return {
    doc: () => ({ async get() { return { exists: true, data: () => pedido }; } }),
    collection: () => ({ doc: () => ({ async get() { return { exists: false }; } }) }),
  };
}

const gravar = (data, keys = ['requests.view', 'requests.update_status', 'requests.cancel'], status = 'pending') => new ManagerDataAccessPolicy({ firestore: firestoreDoPedido(status) })
  .assertMutation({ actor: funcionario(keys), mutation: { operation: 'update', target: { kind: 'document', path: 'PurchaseRequests/p1' }, data } });
const recusa = (cancelReason, status = 'denied') => ({
  currentPurchaseStatus: `PurchaseStatus.${status}`,
  statusList: [{ purchaseStatus: `PurchaseStatus.${status}` }],
  cancelReason,
});
const campoProibido = (erro) => erro.code === 'data_order_fields_forbidden' && erro.statusCode === 403;

test('A9: a recusa com o motivo passa', async () => {
  await gravar(recusa('Produto em falta.'));
  await gravar(recusa('x'.repeat(TAMANHO_DO_MOTIVO_DA_RECUSA)));
});

test('A9: o cancelamento com o motivo passa (Cancelar pedido)', async () => {
  await gravar(recusa('Cliente pediu para cancelar.', 'canceled'), undefined, 'accepted');
});

test('A9: motivo sozinho, com outro status, vazio, longo demais ou que nao e texto e recusado', async () => {
  assert.equal(TAMANHO_DO_MOTIVO_DA_RECUSA, 500);
  await assert.rejects(gravar({ cancelReason: 'Sem status' }), campoProibido);
  await assert.rejects(gravar(recusa('Aceito com motivo', 'accepted')), campoProibido);
  await assert.rejects(gravar(recusa('   ')), campoProibido);
  await assert.rejects(gravar(recusa('x'.repeat(TAMANHO_DO_MOTIVO_DA_RECUSA + 1))), campoProibido);
  await assert.rejects(gravar(recusa({ texto: 'mapa' })), campoProibido);
  await assert.rejects(gravar(recusa(12)), campoProibido);
});
