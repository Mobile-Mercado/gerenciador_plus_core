// Excluir loja de vez pelo Admin (cola do Thay B57-20) contra o Firestore de verdade (o emulador),
// com o firebase-admin do Core: listCollections, listDocuments, lote, recursiveDelete, referencia e
// data gravadas na copia. Duas lojas, "loja-1" sai e "loja-10" fica identica. Login e Storage sao
// dubles (AuthEmMemoria e um bucket em memoria): nenhum outro emulador liga. Projeto demo-*: nada
// chega a producao.
//
//   npx -y firebase-tools@15.30.0 emulators:exec --only firestore --project demo-excluir-loja-b57 \
//     --config <firebase.json do emulador> "node regras-propostas/excluir-loja/testar-no-emulador.mjs"
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LojaNoAdmin } from '../../src/application/admin/LojaNoAdmin.js';
import { FirestoreEstablishmentAccessRepository } from '../../src/infra/firebase/FirestoreEstablishmentAccessRepository.js';
import { AuthEmMemoria } from '../../test/apoio/authEmMemoria.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJETO = process.env.GCLOUD_PROJECT || 'demo-excluir-loja-b57';
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Rode dentro de "firebase emulators:exec --only firestore".');
if (!PROJETO.startsWith('demo-')) throw new Error('Use um projeto demo-*: este teste nunca fala com produção.');

const exigir = createRequire(path.join(raiz, 'package.json'));
const app = exigir('firebase-admin/app').initializeApp({ projectId: PROJETO }, 'excluir-loja');
const { getFirestore, Timestamp, DocumentReference } = exigir('firebase-admin/firestore');
const banco = getFirestore(app);

class BucketEmMemoria {
  constructor(nomes) { this.arquivos = new Set(nomes); this.apagados = []; }

  async getFiles({ prefix }) { return [[...this.arquivos].filter((nome) => nome.startsWith(prefix)).map((nome) => this.file(nome))]; }

  file(nome) {
    return {
      name: nome,
      metadata: { size: '10', contentType: 'image/webp' },
      delete: async () => { this.apagados.push(nome); this.arquivos.delete(nome); },
      copy: async (destino) => {
        if (!this.arquivos.has(nome)) throw Object.assign(new Error('No such object'), { code: 404 });
        this.arquivos.add(destino);
      },
    };
  }
}

async function todos() {
  const mapa = new Map();
  const visitar = async (colecao) => {
    for (const ref of await colecao.listDocuments()) {
      const snapshot = await ref.get();
      if (snapshot.exists) mapa.set(ref.path, snapshot.data());
      for (const sub of await ref.listCollections()) await visitar(sub);
    }
  };
  for (const colecao of await banco.listCollections()) await visitar(colecao);
  return mapa;
}

const casos = [];
async function caso(nome, corpo) {
  try {
    await corpo();
    casos.push([nome, 'ok']);
  } catch (erro) {
    casos.push([nome, `FALHOU: ${erro.message}`]);
  }
}

async function semear() {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: 'DELETE' });
  const criadoEm = Timestamp.fromDate(new Date('2026-11-01T10:00:00Z'));
  const dados = {
    'Users/uid-dono': { id: 'loja-10', userAuthId: 'uid-dono', userType: 'UserType.empresa' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: banco.doc('Users/uid-dono'), createdAt: criadoEm },
    'estabelecimentos/loja-1/Products/p1': { name: 'Arroz', createdAt: criadoEm },
    'estabelecimentos/loja-1/Products/p1/Historico/h1': { de: 1 },
    'estabelecimentos/loja-1/ProductCategories/c1': { name: 'Mercearia' },
    'estabelecimentos/loja-1/PermissionGroups/g1': { name: 'Caixa' },
    'estabelecimentos/loja-1/AdminUsers/uid-func': { email: 'func@exemplo.test' },
    'estabelecimentos/loja-10': { name: 'Outra', userReference: banco.doc('Users/uid-dono') },
    'estabelecimentos/loja-10/Products/p1': { name: 'Arroz da outra' },
    'estabelecimentos/loja-10/AdminUsers/uid-func-10': { email: 'f10@exemplo.test' },
    'PurchaseRequests/teste-1': { companyReference: banco.doc('estabelecimentos/loja-1'), isTest: true },
    'PurchaseRequests/teste-1/mensagens/m1': { texto: 'oi' },
    'PurchaseRequests/real-10': { companyReference: banco.doc('estabelecimentos/loja-10'), purchasePayment: { paymentStatus: 'paid' } },
  };
  // Documento so com subcolecao (sem dados), como o Firestore deixa existir.
  dados['estabelecimentos/loja-1/Fantasma/sem-dados/Filho/f1'] = { x: 1 };
  for (const [caminho, valor] of Object.entries(dados)) await banco.doc(caminho).set(valor);
}

function montar() {
  const auth = new AuthEmMemoria([
    { uid: 'uid-dono', customClaims: { adminOf: 'loja-1', groupId: 'g1' } },
    { uid: 'uid-func', customClaims: { adminOf: 'loja-1', groupId: 'g1' } },
    { uid: 'uid-func-10', customClaims: { adminOf: 'loja-10', groupId: 'g1' } },
  ]);
  const bucket = new BucketEmMemoria(['appMobile/companyImages/loja-1/a.webp', 'appMobile/companyImages/loja-10/b.webp', 'estabelecimentos/loja-1/banners/1.jpg']);
  const lojas = new LojaNoAdmin({ firestore: banco, auth, bucket, accessRepository: new FirestoreEstablishmentAccessRepository({ firestore: banco }) });
  return { auth, bucket, lojas };
}

const daLoja1 = (caminho) => caminho === 'estabelecimentos/loja-1' || caminho.startsWith('estabelecimentos/loja-1/') || caminho.startsWith('PurchaseRequests/teste-1');

await semear();
await caso('previa: so pedidos de teste (1b)', async () => {
  const previa = await montar().lojas.previaDaExclusao('loja-1');
  assert.equal(previa.caso, 'so_teste');
  assert.equal(previa.produtos, 1);
});

await semear();
await caso('excluir: so a loja-1 sai, a loja-10 e o resto ficam identicos; copia com referencia e data', async () => {
  const antes = await todos();
  const { auth, bucket, lojas } = montar();
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', { uid: 'admin-1', email: 'admin@plataforma.test' });
  const depois = await todos();
  const restoAntes = [...antes.keys()].filter((caminho) => !daLoja1(caminho)).sort();
  const restoDepois = [...depois.keys()].filter((caminho) => !caminho.startsWith('lojasExcluidas/')).sort();
  assert.deepEqual(restoDepois, restoAntes);
  restoAntes.forEach((caminho) => assert.deepEqual(depois.get(caminho), antes.get(caminho), caminho));
  const copiados = [...depois.entries()].filter(([caminho]) => caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/documentosDaLoja/`)).map(([, valor]) => valor);
  assert.deepEqual(copiados.map((item) => item.caminho).sort(), [...antes.keys()].filter(daLoja1).sort());
  const daLoja = copiados.find((item) => item.caminho === 'estabelecimentos/loja-1').dados;
  assert.ok(daLoja.userReference instanceof DocumentReference && daLoja.userReference.path === 'Users/uid-dono');
  assert.ok(daLoja.createdAt instanceof Timestamp);
  const copia = depois.get(`lojasExcluidas/${resultado.copiaId}`);
  assert.equal(copia.situacao, 'excluida');
  assert.equal(Math.round((copia.expiraEm.toMillis() - copia.copiadaEm.toMillis()) / 86400000), 30);
  assert.deepEqual(bucket.apagados.sort(), ['appMobile/companyImages/loja-1/a.webp', 'estabelecimentos/loja-1/banners/1.jpg']);
  assert.equal((await auth.getUser('uid-func')).disabled, true);
  assert.equal((await auth.getUser('uid-func-10')).disabled, false);
  assert.deepEqual((await auth.getUser('uid-dono')).customClaims, {});
  const conta = await new FirestoreEstablishmentAccessRepository({ firestore: banco }).findAccountByUid('uid-dono');
  assert.equal(conta.establishmentId, 'loja-10');
});

await semear();
await caso('recusa: pedido real na loja-1 (2a), nada sai', async () => {
  await banco.doc('PurchaseRequests/real-1').set({ companyReference: banco.doc('estabelecimentos/loja-1') });
  const antes = await todos();
  await assert.rejects(montar().lojas.excluir('loja-1', 'Mercearia do Lucas', {}), (erro) => erro.code === 'loja_com_pedidos');
  assert.deepEqual([...(await todos()).keys()].sort(), [...antes.keys()].sort());
});

// Cola do Thay B57-21, itens 3 e 6: produto fora do banco guardado (consulta de verdade no
// produtosMobile) e o Users.id do dono de uma loja so deixa de apontar para a loja excluida.
await semear();
await caso('B57-21: produto fora do banco guardado, o do banco nao; Users.id do dono sai da loja excluida', async () => {
  await banco.doc('estabelecimentos/loja-1/Products/p2').set({ name: 'Arroz novo', barCode: '7891000100103', currentPrice: 9 });
  await banco.doc('estabelecimentos/loja-1/Products/p3').set({ name: 'Feijao do banco', barCode: '7891234567895' });
  await banco.doc('produtosMobile/m1').set({ codbar: '7891234567895' });
  await banco.doc('Users/u-sozinho').set({ id: 'loja-1', userAuthId: 'uid-sozinho' });
  const { lojas } = montar();
  await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  const guardados = (await banco.collection('produtosForaDoBanco').get()).docs.map((documento) => documento.id);
  assert.deepEqual(guardados, ['loja-1_7891000100103']);
  assert.equal((await banco.doc('produtosForaDoBanco/loja-1_7891000100103').get()).data().currentPrice, undefined);
  assert.equal((await banco.doc('Users/u-sozinho').get()).data().id, 'u-sozinho');
  assert.equal((await banco.doc('Users/uid-dono').get()).data().id, 'loja-10');
});

// Cola do Thay B57-25, item 3: o formato antigo (colecoes de topo) com duas lojas no Firestore de
// verdade: a previa soma os produtos antigos, a exclusao copia e apaga so os da loja-1, guarda o
// produto antigo fora do banco e so conta AgenteVendas, PurchaseReviews, Coupons e usersEstabelecimento.
await semear();
await caso('B57-25: formato antigo da loja-1 sai; o da loja-10 e o que so e contado ficam', async () => {
  const antigos = (loja) => ({
    [`produtos/pa-${loja}`]: { estabelecimentoId: loja, nomeLongo: 'Arroz Antigo', codbar: '7891000100103', preco: 5 },
    [`produtosInconsistentes/pi-${loja}`]: { estabelecimentoId: loja, nomeCurto: 'X', codbar: '1' },
    [`categoriasProdutosEstabelecimentos/cat-${loja}`]: { estabelecimentoId: loja, nome: 'Mercearia' },
    [`destaques/d-${loja}`]: { estabelecimentoId: loja },
    [`chat/c-${loja}`]: { estabelecimentoId: loja },
    [`chat/c-${loja}/mensagens/m1`]: { texto: 'oi' },
    [`CompanyProducts/cp-${loja}`]: { companyReference: banco.doc(`estabelecimentos/${loja}`) },
    [`taxaEstabelecimentos/${loja}`]: { taxa: 1 },
    [`subtituloEstabelecimento/${loja}`]: { texto: 's' },
    [`estabelecimentosAcessos/${loja}`]: { acessos: 1 },
    [`AgenteVendas/u-${loja}`]: { estabelecimentoId: loja },
    [`PurchaseReviews/r-${loja}`]: { companyId: loja },
  });
  for (const [caminho, valor] of Object.entries({ ...antigos('loja-1'), ...antigos('loja-10'), 'Coupons/cup': { establishmentIds: ['loja-1', 'loja-10'] } })) {
    await banco.doc(caminho).set(valor);
  }
  const { lojas } = montar();
  const previa = await lojas.previaDaExclusao('loja-1');
  assert.equal(previa.produtos, 3, '1 Products + 1 produtos + 1 produtosInconsistentes');
  assert.deepEqual(previa.naoSaem, { AgenteVendas: 1, PurchaseReviews: 1, Coupons: 1, usersEstabelecimento: 0 });
  const antes = await todos();
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', {});
  const depois = await todos();
  const saem = Object.keys(antigos('loja-1')).filter((caminho) => !/^(AgenteVendas|PurchaseReviews)\//.test(caminho));
  saem.forEach((caminho) => assert.equal(depois.has(caminho), false, caminho));
  Object.keys(antigos('loja-10')).forEach((caminho) => assert.deepEqual(depois.get(caminho), antes.get(caminho), caminho));
  ['AgenteVendas/u-loja-1', 'PurchaseReviews/r-loja-1', 'Coupons/cup'].forEach((caminho) => assert.ok(depois.has(caminho), caminho));
  const copiados = [...depois.entries()].filter(([caminho]) => caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/documentosDaLoja/`)).map(([, valor]) => valor.caminho);
  saem.forEach((caminho) => assert.ok(copiados.includes(caminho), caminho));
  const guardado = depois.get('produtosForaDoBanco/loja-1_7891000100103');
  assert.equal(guardado.nome, 'Arroz Antigo');
  assert.equal(guardado.preco, undefined);
});

casos.forEach(([nome, situacao]) => console.log(`${situacao === 'ok' ? 'ok    ' : 'FALHOU'} ${nome}${situacao === 'ok' ? '' : ` -> ${situacao}`}`));
const falhas = casos.filter(([, situacao]) => situacao !== 'ok').length;
console.log(`\n${casos.length} casos, ${falhas} fora do esperado.`);
process.exit(falhas ? 1 : 0);
