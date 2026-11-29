import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { CadastroDeLoja } from '../src/application/cadastro/CadastroDeLoja.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-23, item 2: o dono cuja unica loja foi excluida no Admin continua com a conta
// (a exclusao so tira a claim). O App Gerenciador, sem loja, pergunta ao Core (GET /loja/situacao)
// e o Core responde lojaExcluida: true; o app mostra "Esta loja foi excluida. Fale com a Móbile." na
// tela de login e sai da conta. Antes, o dono do cadastro novo via a situacao do pedido aprovado e
// o do cadastro antigo recebia 404 (cadastro_pedido_nao_encontrado).
function montar(dados, contas) {
  const banco = new FirestoreEmMemoria();
  Object.entries(dados(banco)).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const auth = new AuthEmMemoria(contas);
  const lojas = new LojaNoAdmin({ firestore: banco, auth, agora: () => new Date('2026-11-28T12:00:00Z') });
  const cadastro = new CadastroDeLoja({
    firestore: banco, auth, consultaCnpj: { consultar: async () => null }, serverTimestamp: () => new Date('2026-11-28T12:00:00Z'),
  });
  return { banco, lojas, cadastro };
}

test('B57-23 2: dono do cadastro antigo (sem pedido) cuja unica loja foi excluida: a situacao responde lojaExcluida', async () => {
  const { banco, lojas, cadastro } = montar((b) => ({
    'Users/u-dono': { id: 'loja-1', userAuthId: 'uid-dono', userType: 'UserType.empresa' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/u-dono') },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1' } }]);
  await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  assert.deepEqual(banco.dados('Users/u-dono').lojaExcluida, { lojaId: 'loja-1', nome: 'Mercearia do Lucas', excluidaEm: new Date('2026-11-28T12:00:00Z') });
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, true);
  assert.equal(situacao.status, null);
  assert.equal(situacao.lojaId, null);
});

test('B57-23 2: dono do cadastro novo (pedido aprovado) cuja unica loja foi excluida: lojaExcluida, e nao a situacao do pedido aprovado', async () => {
  const { lojas, cadastro } = montar((b) => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-1' },
    'pedidosDeLoja/ped-1': { status: 'aprovada', lojaId: 'loja-1', uid: 'uid-dono', name: 'Mercearia do Lucas' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/uid-dono') },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1' } }]);
  assert.equal((await cadastro.situacao('uid-dono')).lojaExcluida, false, 'com a loja, nada muda');
  await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, true);
  assert.equal(situacao.lojaId, null);
});

test('B57-23 2: loja excluida antes desta cola (sem a marca no Users): vale o dono nas contas da copia em lojasExcluidas', async () => {
  const { cadastro } = montar(() => ({
    'Users/u-dono': { id: 'u-dono', userAuthId: 'uid-dono' },
    'lojasExcluidas/c1': { lojaId: 'loja-1', nome: 'Mercearia', situacao: 'excluida', contas: [{ uid: 'uid-dono', papel: 'dono', desligada: false, claimTirada: true }] },
    'lojasExcluidas/c2': { lojaId: 'loja-2', nome: 'Outra', situacao: 'excluida', contas: [{ uid: 'uid-func', papel: 'funcionario', desligada: true, claimTirada: true }] },
  }), [{ uid: 'uid-dono' }, { uid: 'uid-func' }, { uid: 'uid-nada' }]);
  assert.equal((await cadastro.situacao('uid-dono')).lojaExcluida, true);
  // O funcionario da loja excluida nao e dono; conta sem pedido e sem loja excluida: 404, como antes.
  await assert.rejects(cadastro.situacao('uid-func'), (erro) => erro.code === 'cadastro_pedido_nao_encontrado');
  await assert.rejects(cadastro.situacao('uid-nada'), (erro) => erro.code === 'cadastro_pedido_nao_encontrado');
});

test('B57-23 2: dono de duas lojas, com uma excluida, continua com loja: a situacao nao diz lojaExcluida', async () => {
  const { lojas, cadastro } = montar((b) => ({
    'Users/u-dono': { id: 'loja-1', userAuthId: 'uid-dono' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: b.doc('Users/u-dono') },
    'estabelecimentos/loja-10': { name: 'Outra do Lucas', userReference: b.doc('Users/u-dono') },
  }), [{ uid: 'uid-dono', customClaims: { adminOf: 'loja-1' } }]);
  await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  // Cadastro antigo sem pedido: 404, como antes (o app abre a outra loja antes de perguntar).
  await assert.rejects(cadastro.situacao('uid-dono'), (erro) => erro.code === 'cadastro_pedido_nao_encontrado');
  assert.equal(await cadastro.lojaExcluidaDoDono('uid-dono'), null);
});

test('B57-23 2: pedido novo em analise depois da exclusao: a situacao e a do pedido, sem lojaExcluida', async () => {
  const { cadastro } = montar(() => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-2', lojaExcluida: { lojaId: 'loja-1', nome: 'Mercearia' } },
    'pedidosDeLoja/ped-2': { status: 'em_analise', name: 'Nova' },
  }), [{ uid: 'uid-dono' }]);
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, false);
  assert.equal(situacao.situacao, 'em_analise');
});
