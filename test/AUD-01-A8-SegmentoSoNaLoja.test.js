import assert from 'node:assert/strict';
import test from 'node:test';
import { ManagerDataAccessPolicy } from '../src/infra/firebase/ManagerDataAccessPolicy.js';

// AUD-01 A8: Users.segmento era um so para todas as lojas (o da ultima loja da passada). O painel nao le
// nem grava mais esse campo pelo proxy: o segmento de cada loja esta no resumo do cliente dela. A gravacao
// recusada esta em ClientesDaLojaEParticipantes.test.js.
test('A8: o perfil do cliente em Users sai sem segmento', () => {
  const policy = new ManagerDataAccessPolicy({ firestore: {} });
  assert.deepEqual(policy.sanitizeDocument('Users/client-1', { name: 'Cliente', segmento: 'Fiel', isTestAccount: false }), { name: 'Cliente', isTestAccount: false });
});

