import assert from 'node:assert/strict';
import test from 'node:test';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola 143, item 1e. Falham com o codigo de antes: o proxy aceitava qualquer valor nesses campos.

const LOJA = 'estabelecimentos/loja-1';
const opcao = (extra = {}) => ({ ligado: true, dias: 7, saemAoSalvar: 387, salvoEm: '2026-12-12T15:00:00.000Z', ...extra });

async function montar() {
  const { ManagerDataAccessPolicy } = await import('../src/infra/firebase/ManagerDataAccessPolicy.js');
  const banco = new FirestoreEmMemoria({ [LOJA]: { name: 'Loja 1' } });
  const policy = new ManagerDataAccessPolicy({ firestore: banco });
  const dono = { uid: 'uid-dono', userId: 'loja-1', establishmentId: 'loja-1', hasEstablishment: true };
  const mudar = (data, { actor = dono, operation = 'update', options } = {}) => policy.assertMutation({
    actor, mutation: { operation, target: { kind: 'document', path: LOJA }, data, ...(options ? { options } : {}) },
  });
  return { mudar, dono };
}

test('Cola 143 1e: a tela grava a opcao inteira (ligado, dias 1 a 60, A e salvoEm), como o ofertasComPrecoIgual', async () => {
  const { mudar } = await montar();
  await mudar({ semAtualizacaoDoErp: opcao() });
  await mudar({ semAtualizacaoDoErp: opcao({ ligado: false, dias: 1, saemAoSalvar: 0 }) });
  await mudar({ semAtualizacaoDoErp: opcao({ dias: 60 }) });
  await mudar({ semAtualizacaoDoErp: opcao() }, { operation: 'set', options: { merge: true } });
  await mudar({ ofertasComPrecoIgual: false }, {});
  const invalida = (data) => assert.rejects(mudar(data), (erro) => erro.statusCode === 400 && erro.code === 'opcao_sem_atualizacao_invalida');
  await invalida({ semAtualizacaoDoErp: opcao({ dias: 0 }) });
  await invalida({ semAtualizacaoDoErp: opcao({ dias: 61 }) });
  await invalida({ semAtualizacaoDoErp: opcao({ dias: '7' }) });
  await invalida({ semAtualizacaoDoErp: opcao({ ligado: 1 }) });
  await invalida({ semAtualizacaoDoErp: opcao({ saemAoSalvar: -2 }) });
  await invalida({ semAtualizacaoDoErp: { ligado: true, dias: 7 } });
  await invalida({ semAtualizacaoDoErp: null });
  await invalida({ 'semAtualizacaoDoErp.dias': 9 });
});

test('Cola 143 1e: o resultado da tarefa da madrugada nao vem da tela (nem do Admin da plataforma)', async () => {
  const { mudar, dono } = await montar();
  const recusa = (data, actor = dono) => assert.rejects(mudar(data, { actor }), (erro) => erro.statusCode === 403 && erro.code === 'campo_so_da_rotina');
  await recusa({ semAtualizacaoDoErpNoite: { situacao: 'tirou' } });
  await recusa({ 'semAtualizacaoDoErpNoite.salvoEm': 'x' });
  await recusa({ semAtualizacaoDoErpNoite: null }, { ...dono, porAdminDaPlataforma: true });
});
