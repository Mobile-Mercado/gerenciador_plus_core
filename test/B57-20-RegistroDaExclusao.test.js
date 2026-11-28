import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { createAdminAuditMiddleware } from '../src/http/middlewares/adminAudit.js';
import { createAdminRoutes } from '../src/http/routes/adminRoutes.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-20, item 2e: a exclusao fica registrada no Admin (adminAuditLogs), com quem fez,
// quando e o que saiu; a copia guarda quem excluiu. O registro nao recria nada debaixo da loja que saiu.
const QUANDO = new Date('2026-11-28T12:00:00Z');

async function servidor() {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas' },
    'estabelecimentos/loja-1/Products/p1': { name: 'Arroz' },
    'estabelecimentos/loja-1/ProductCategories/c1': { name: 'Mercearia' },
  });
  const lojaNoAdmin = new LojaNoAdmin({
    firestore: banco, auth: new AuthEmMemoria(), accessRepository: null, serverTimestamp: () => QUANDO, agora: () => QUANDO,
  });
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.auth = { uid: 'admin-1', email: 'admin@plataforma.test' }; next(); });
  app.use('/api/admin', createAdminAuditMiddleware({ firestore: banco, serverTimestamp: () => QUANDO }), createAdminRoutes({ lojaNoAdmin }));
  app.use(errorHandler);
  const ouvindo = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const excluir = (nome) => fetch(`http://127.0.0.1:${ouvindo.address().port}/api/admin/estabelecimentos/loja-1`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmacaoNome: nome }),
  });
  return { banco, ouvindo, excluir };
}

const espera = () => new Promise((resolve) => { setTimeout(resolve, 30); });

test('B57-20 2e: a exclusao fica no registro do Admin com quem fez, quando e o que saiu', async () => {
  const { banco, ouvindo, excluir } = await servidor();
  try {
    const resposta = await excluir('Mercearia do Lucas');
    assert.equal(resposta.status, 200);
    const { data } = await resposta.json();
    await espera();
    const registros = [...banco.docs.entries()].filter(([caminho]) => caminho.startsWith('adminAuditLogs/')).map(([, dados]) => dados);
    assert.equal(registros.length, 1);
    const [registro] = registros;
    assert.equal(registro.acao, 'excluir_loja');
    assert.equal(registro.uid, 'admin-1');
    assert.equal(registro.email, 'admin@plataforma.test');
    assert.equal(registro.em.getTime(), QUANDO.getTime());
    assert.equal(registro.lojaId, 'loja-1');
    assert.equal(registro.nome, 'Mercearia do Lucas');
    assert.equal(registro.copiaId, data.copiaId);
    assert.deepEqual(registro.sai, [
      { colecao: '(documento da loja)', documentos: 1 },
      { colecao: 'ProductCategories', documentos: 1 },
      { colecao: 'Products', documentos: 1 },
      { colecao: 'Fotos no Storage', documentos: 0 },
    ]);
    assert.equal(registro.documento.name, 'Mercearia do Lucas');
    // Cola B57-25, item 3e: o que liga a loja e nao sai, so contado.
    assert.deepEqual(registro.naoSaem, { AgenteVendas: 0, PurchaseReviews: 0, Coupons: 0, usersEstabelecimento: 0 });
    // A copia guarda quem excluiu.
    assert.deepEqual(banco.dados(`lojasExcluidas/${data.copiaId}`).excluidaPor, { uid: 'admin-1', email: 'admin@plataforma.test' });
    // Nada recriado debaixo da loja que saiu (o AdminAuditLogs da loja).
    assert.deepEqual([...banco.docs.keys()].filter((caminho) => caminho.startsWith('estabelecimentos/loja-1')), []);
  } finally {
    ouvindo.close();
  }
});
