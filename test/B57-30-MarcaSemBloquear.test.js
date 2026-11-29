import assert from 'node:assert/strict';
import test from 'node:test';
import { PedidosDeLoja } from '../src/application/admin/PedidosDeLoja.js';
import { CadastroDeLoja } from '../src/application/cadastro/CadastroDeLoja.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-30, item 1a: a marca lojaExcluida (B57-23, item 2) so vale quando o dono tenta
// entrar na loja excluida. Com um pedido de loja mais novo que a exclusao (em analise, em conversa ou
// recusado), a situacao segue o pedido, sem lojaExcluida. Quando a loja nova e aprovada, o Core apaga
// a marca do Users do dono e ele entra normal.
const EXCLUIDA_EM = new Date('2026-11-28T15:00:00Z');
const MARCA = { lojaId: 'loja-velha', nome: 'Mercearia', excluidaEm: EXCLUIDA_EM };

function montar(dados, contas = [{ uid: 'uid-dono' }]) {
  const banco = new FirestoreEmMemoria();
  Object.entries(dados(banco)).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const auth = new AuthEmMemoria(contas);
  const cadastro = new CadastroDeLoja({
    firestore: banco, auth, consultaCnpj: { consultar: async () => null }, serverTimestamp: () => new Date('2026-11-29T12:00:00Z'),
  });
  return { banco, auth, cadastro };
}

test('B57-30 1a: dono com marca e sem pedido novo: lojaExcluida, como na B57-23', async () => {
  const { cadastro } = montar(() => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-velho', lojaExcluida: MARCA },
    'pedidosDeLoja/ped-velho': { status: 'aprovada', lojaId: null, name: 'Mercearia', createdAt: new Date('2026-10-01T12:00:00Z') },
  }));
  assert.equal((await cadastro.situacao('uid-dono')).lojaExcluida, true);
});

test('B57-30 1a: dono com marca e pedido novo em analise (o Users ainda aponta para o pedido velho): segue o pedido novo', async () => {
  const { cadastro } = montar((b) => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-velho', lojaExcluida: MARCA },
    'pedidosDeLoja/ped-velho': { status: 'aprovada', lojaId: null, name: 'Mercearia', userReference: b.doc('Users/uid-dono'), createdAt: new Date('2026-10-01T12:00:00Z') },
    'pedidosDeLoja/ped-novo': { status: 'em_analise', name: 'Mercearia Nova', userReference: b.doc('Users/uid-dono'), createdAt: new Date('2026-11-29T10:00:00Z') },
  }));
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, false);
  assert.equal(situacao.pedidoId, 'ped-novo');
  assert.equal(situacao.situacao, 'em_analise');
});

test('B57-30 1a: dono com marca e pedido recusado mais novo que a exclusao: segue o pedido (recusado, com o motivo)', async () => {
  const { cadastro } = montar(() => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-novo', lojaExcluida: MARCA },
    'pedidosDeLoja/ped-novo': { status: 'recusada', motivoRecusa: 'CNPJ de outra atividade', name: 'Nova', createdAt: new Date('2026-11-29T10:00:00Z') },
  }));
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, false);
  assert.equal(situacao.situacao, 'recusado');
});

test('B57-30 1a: pedido em analise mais velho que a exclusao nao livra a marca', async () => {
  const { cadastro } = montar(() => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-antigo', lojaExcluida: MARCA },
    'pedidosDeLoja/ped-antigo': { status: 'em_analise', name: 'Antigo', createdAt: new Date('2026-09-01T10:00:00Z') },
  }));
  assert.equal((await cadastro.situacao('uid-dono')).lojaExcluida, true);
});

test('B57-30 1a: a loja nova aprovada apaga a marca do Users do dono e a situacao fica sem lojaExcluida', async () => {
  const { banco, auth, cadastro } = montar((b) => ({
    'Users/uid-dono': { id: 'uid-dono', userAuthId: 'uid-dono', pedidoDeLojaId: 'ped-novo', lojaExcluida: MARCA, name: 'Dono' },
    'pedidosDeLoja/ped-novo': { status: 'em_analise', name: 'Nova', userReference: b.doc('Users/uid-dono'), createdAt: new Date('2026-11-29T10:00:00Z') },
  }), [{ uid: 'uid-dono', customClaims: {} }]);
  const pedidos = new PedidosDeLoja({ firestore: banco, auth, serverTimestamp: () => new Date('2026-11-29T13:00:00Z') });
  const { lojaId } = await pedidos.aprovar('ped-novo', { uid: 'uid-admin' });
  assert.equal('lojaExcluida' in banco.dados('Users/uid-dono'), false, 'a marca saiu');
  assert.equal(banco.dados('Users/uid-dono').name, 'Dono', 'o resto do Users fica');
  const situacao = await cadastro.situacao('uid-dono');
  assert.equal(situacao.lojaExcluida, false);
  assert.equal(situacao.lojaId, lojaId);
});
