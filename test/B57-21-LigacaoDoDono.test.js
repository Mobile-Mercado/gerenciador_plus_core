import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { GetManagerSession } from '../src/application/auth/GetManagerSession.js';
import { FirestoreEstablishmentAccessRepository } from '../src/infra/firebase/FirestoreEstablishmentAccessRepository.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-21, item 3: a exclusao apaga a ligacao do dono com a loja excluida (a claim, o
// Users.id que apontava para ela e o lojaId do pedido de loja aprovado). O dono de duas lojas continua
// entrando na outra; o dono de uma loja so fica sem loja: a sessao do Core (a mesma do web) volta
// hasEstablishment false, que o web mostra como 'needs-establishment' (AuthContext.jsx).
function montar(dados, contas) {
  const banco = new FirestoreEmMemoria();
  Object.entries(dados(banco)).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const auth = new AuthEmMemoria(contas);
  const accessRepository = new FirestoreEstablishmentAccessRepository({ firestore: banco });
  const lojas = new LojaNoAdmin({ firestore: banco, auth, accessRepository });
  const sessao = (uid, claims) => new GetManagerSession({ accessRepository }).execute({ actorUid: uid, claims });
  return { banco, auth, lojas, sessao };
}

test('B57-21 3: dono de duas lojas (Users.id na excluida) passa a apontar para a outra e continua entrando nela', async () => {
  const { banco, auth, lojas, sessao } = montar((b) => ({
    'Users/u-dono': { id: 'loja-1', userAuthId: 'uid-dono', userType: 'UserType.empresa' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/u-dono') },
    'estabelecimentos/loja-1/Products/p1': { name: 'Arroz' },
    'estabelecimentos/loja-10': { name: 'Outra do Lucas', userReference: b.doc('Users/u-dono') },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1', groupId: 'g1' } }]);
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  assert.equal(banco.dados('Users/u-dono').id, 'loja-10');
  assert.equal(banco.dados('Users/u-dono').userAuthId, 'uid-dono', 'a conta do dono nao e apagada');
  assert.deepEqual(resultado.ligacoes.usuarios, [{ caminho: 'Users/u-dono', antes: 'loja-1', depois: 'loja-10' }]);
  // Token antigo, ainda com a claim da loja excluida, e token novo, sem ela: a outra loja.
  for (const claims of [{ adminOf: 'loja-1', groupId: 'g1' }, (await auth.getUser('uid-dono')).customClaims]) {
    const conta = await sessao('uid-dono', claims);
    assert.equal(conta.hasEstablishment, true);
    assert.equal(conta.establishmentId, 'loja-10');
  }
  assert.ok(banco.dados('estabelecimentos/loja-10'));
});

test('B57-21 3: dono de uma loja so (cadastro antigo, Users.id = loja) fica sem loja: nada aponta para a excluida', async () => {
  const { banco, lojas, sessao } = montar((b) => ({
    'Users/u-dono': { id: 'loja-1', userAuthId: 'uid-dono', userType: 'UserType.empresa' },
    'Users/u-func': { id: 'loja-1', userAuthId: 'uid-func' },
    'Users/u-cliente': { id: 'u-cliente', userAuthId: 'uid-cliente' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/u-dono') },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1' } }]);
  await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  assert.equal(banco.dados('Users/u-dono').id, 'u-dono');
  assert.equal(banco.dados('Users/u-func').id, 'u-func');
  assert.equal(banco.dados('Users/u-cliente').id, 'u-cliente');
  const conta = await sessao('uid-dono', {});
  assert.equal(conta.hasEstablishment, false);
  assert.notEqual(conta.establishmentId, 'loja-1');
});

test('B57-21 3: dono do cadastro novo (Users/{uid}.id = uid) fica sem loja; o pedido de loja perde o lojaId', async () => {
  const { banco, lojas, sessao } = montar((b) => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-1' },
    'pedidosDeLoja/ped-1': { status: 'aprovada', lojaId: 'loja-1', uid: 'uid-dono', name: 'Mercearia do Lucas' },
    'pedidosDeLoja/ped-2': { status: 'aprovada', lojaId: 'loja-10', uid: 'outro' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/uid-dono') },
    'estabelecimentos/loja-10': { name: 'Outra' },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1' } }]);
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  assert.equal(banco.dados('pedidosDeLoja/ped-1').lojaId, null);
  assert.equal(banco.dados('pedidosDeLoja/ped-1').status, 'aprovada');
  assert.equal(banco.dados('pedidosDeLoja/ped-2').lojaId, 'loja-10');
  // Cola B57-23, item 2: o Users so ganha a marca lojaExcluida.
  const { lojaExcluida, ...usuario } = banco.dados('Users/uid-dono');
  assert.deepEqual(usuario, { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-1' });
  assert.equal(lojaExcluida.lojaId, 'loja-1');
  assert.deepEqual(resultado.ligacoes.pedidosDeLoja, ['pedidosDeLoja/ped-1']);
  assert.equal((await sessao('uid-dono', { adminOf: 'loja-1' })).hasEstablishment, false);
});
