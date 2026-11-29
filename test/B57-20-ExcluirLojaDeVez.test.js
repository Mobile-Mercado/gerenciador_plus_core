import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { FirestoreEstablishmentAccessRepository } from '../src/infra/firebase/FirestoreEstablishmentAccessRepository.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-20, itens 2b a 2f e 3: so sai o que e da loja (documento, produtos, categorias,
// grupos, funcionarios, subcolecoes, as fotos da pasta dela no Storage e, no caso 1b, os pedidos de
// teste dela); o dono continua dono da outra loja; os funcionarios desta loja sao desligados; a copia
// de 30 dias e gravada antes de apagar e, se ela falha, nada e apagado. Duas lojas: "loja-1" sai e
// "loja-10" (o mesmo comeco no id, de proposito) fica identica. E-mails de mentira.
const AGORA = new Date('2026-11-28T12:00:00Z');
const ATOR = { uid: 'admin-1', email: 'admin@plataforma.test' };

// Storage de mentira: so o que a exclusao usa do bucket do firebase-admin.
class BucketEmMemoria {
  constructor(nomes = []) {
    this.arquivos = new Map(nomes.map((nome) => [nome, { size: '10', contentType: 'image/webp' }]));
    this.apagados = [];
  }

  async getFiles({ prefix = '' } = {}) {
    return [[...this.arquivos.keys()].filter((nome) => nome.startsWith(prefix)).sort().map((nome) => this.file(nome))];
  }

  file(nome) {
    const bucket = this;
    return {
      name: nome,
      metadata: bucket.arquivos.get(nome) || {},
      async delete() {
        bucket.apagados.push(nome);
        bucket.arquivos.delete(nome);
      },
    };
  }
}

const FOTOS = [
  'appMobile/companyImages/loja-1/logo_1.webp',
  'appMobile/companyImages/loja-1/aparencia/capa_2.png',
  'estabelecimentos/loja-1/banners/3.jpg',
  'appMobile/companyImages/loja-10/logo_1.webp',
  'estabelecimentos/loja-10/banners/9.jpg',
  'Products/p1/images/a.jpg',
  'produtosMobile/7891.jpg',
];

function cenario({ casoTeste = false } = {}) {
  const banco = new FirestoreEmMemoria();
  const ref = (caminho) => banco.doc(caminho);
  const dados = {
    // Dono das duas lojas: o Users dele aponta (id) para a loja-10, e as duas apontam para ele.
    'Users/uid-dono': { id: 'loja-10', userAuthId: 'uid-dono', userType: 'UserType.empresa', email: 'dono@exemplo.test' },
    'Users/cliente-1': { userAuthId: 'cliente-1' },
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas', userReference: ref('Users/uid-dono') },
    'estabelecimentos/loja-1/Products/p1': { name: 'Arroz', image: 'Products/p1/images/a.jpg' },
    'estabelecimentos/loja-1/Products/p1/Historico/h1': { de: 1, para: 2 },
    'estabelecimentos/loja-1/Products/p2': { name: 'Feijão' },
    'estabelecimentos/loja-1/ProductCategories/c1': { name: 'Mercearia' },
    'estabelecimentos/loja-1/PermissionGroups/g1': { name: 'Caixa', permissions: ['orders.view'] },
    'estabelecimentos/loja-1/AdminUsers/uid-func': { email: 'func@exemplo.test', active: true },
    'estabelecimentos/loja-1/AdminUsers/uid-dono': { email: 'dono@exemplo.test', active: true },
    'estabelecimentos/loja-1/AdminUsers/uid-func-da-outra': { email: 'outra@exemplo.test', active: true },
    'estabelecimentos/loja-1/DailyStats/28-11-2026': { viewsCount: 3 },
    'estabelecimentos/loja-10': { name: 'Mercearia do Lucas II', userReference: ref('Users/uid-dono') },
    'estabelecimentos/loja-10/Products/p1': { name: 'Arroz da outra' },
    'estabelecimentos/loja-10/ProductCategories/c1': { name: 'Mercearia' },
    'estabelecimentos/loja-10/PermissionGroups/g1': { name: 'Caixa' },
    'estabelecimentos/loja-10/AdminUsers/uid-func-da-outra': { email: 'outra@exemplo.test', active: true },
    'PurchaseRequests/real-da-outra': { companyReference: ref('estabelecimentos/loja-10'), clientId: 'cliente-1', purchasePayment: { paymentStatus: 'paid' } },
    'PurchaseRequests/teste-da-outra': { companyReference: ref('estabelecimentos/loja-10'), isTest: true },
    'usersAdmin/admin-1': { isAdmin: true },
  };
  if (casoTeste) {
    dados['PurchaseRequests/teste-1'] = { companyReference: ref('estabelecimentos/loja-1'), isTest: true, currentPurchaseStatus: 'PurchaseStatus.canceled' };
    dados['PurchaseRequests/teste-1/mensagens/m1'] = { texto: 'oi' };
    dados['PurchaseRequests/teste-2'] = { companyReference: ref('estabelecimentos/loja-1'), isTestAccount: true };
  }
  Object.entries(dados).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const auth = new AuthEmMemoria([
    { uid: 'uid-dono', email: 'dono@exemplo.test', customClaims: { adminOf: 'loja-1', groupId: 'g1', outra: 1 } },
    { uid: 'uid-func', email: 'func@exemplo.test', customClaims: { adminOf: 'loja-1', groupId: 'g1' } },
    { uid: 'uid-func-da-outra', email: 'outra@exemplo.test', customClaims: { adminOf: 'loja-10', groupId: 'g1' } },
  ]);
  const bucket = new BucketEmMemoria(FOTOS);
  const lojas = new LojaNoAdmin({
    firestore: banco, auth, bucket, accessRepository: new FirestoreEstablishmentAccessRepository({ firestore: banco }),
    serverTimestamp: () => AGORA, agora: () => AGORA,
  });
  return { banco, auth, bucket, lojas };
}

const daLoja1 = (caminho) => caminho === 'estabelecimentos/loja-1' || caminho.startsWith('estabelecimentos/loja-1/');
const daCopia = (caminho) => caminho.startsWith('lojasExcluidas/');

test('B57-20 2b e 2f: so os documentos da loja saem; a outra loja (loja-10) e o resto ficam identicos', async () => {
  const { banco, lojas } = cenario();
  const antes = new Map([...banco.docs.entries()].filter(([caminho]) => !daLoja1(caminho)).map(([c, v]) => [c, banco.dados(c)]));
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  assert.equal(resultado.excluida, true);
  assert.equal([...banco.docs.keys()].filter(daLoja1).length, 0, 'nada da loja-1 sobra');
  const depois = new Map([...banco.docs.entries()].filter(([caminho]) => !daCopia(caminho)).map(([c]) => [c, banco.dados(c)]));
  // Cola B57-23, item 2: o Users do dono (userReference da loja) ganha so a marca lojaExcluida.
  const { lojaExcluida, ...donoSemMarca } = depois.get('Users/uid-dono');
  assert.deepEqual(lojaExcluida, { lojaId: 'loja-1', nome: 'Mercearia do Lucas', excluidaEm: lojaExcluida.excluidaEm });
  depois.set('Users/uid-dono', donoSemMarca);
  assert.deepEqual([...depois.keys()].sort(), [...antes.keys()].sort());
  antes.forEach((valor, caminho) => assert.deepEqual(depois.get(caminho), valor, caminho));
  // Nenhuma escrita fora da loja-1, da copia e da marca no Users do dono.
  const fora = banco.escritas.filter(({ caminho }) => !daLoja1(caminho) && !daCopia(caminho) && caminho !== 'Users/uid-dono');
  assert.deepEqual(fora, []);
});

test('B57-20 2b: no caso 1b, os pedidos de teste da loja saem (com as subcolecoes); os da outra loja ficam', async () => {
  const { banco, lojas } = cenario({ casoTeste: true });
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  assert.equal(resultado.caso, 'so_teste');
  assert.equal(banco.dados('PurchaseRequests/teste-1'), undefined);
  assert.equal(banco.dados('PurchaseRequests/teste-1/mensagens/m1'), undefined);
  assert.equal(banco.dados('PurchaseRequests/teste-2'), undefined);
  assert.ok(banco.dados('PurchaseRequests/real-da-outra'));
  assert.ok(banco.dados('PurchaseRequests/teste-da-outra'));
});

test('B57-20 2b e 2f: as fotos da pasta da loja saem do Storage; as da loja-10 e as de produto ficam', async () => {
  const { bucket, lojas } = cenario();
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  assert.deepEqual(bucket.apagados.sort(), [
    'appMobile/companyImages/loja-1/aparencia/capa_2.png',
    'appMobile/companyImages/loja-1/logo_1.webp',
    'estabelecimentos/loja-1/banners/3.jpg',
  ]);
  assert.deepEqual([...bucket.arquivos.keys()].sort(), [
    'Products/p1/images/a.jpg',
    'appMobile/companyImages/loja-10/logo_1.webp',
    'estabelecimentos/loja-10/banners/9.jpg',
    'produtosMobile/7891.jpg',
  ]);
  assert.equal(resultado.fotos, 3);
});

test('B57-20 2c: o dono continua dono da outra loja: so a claim desta loja sai, a conta nao e apagada nem desligada', async () => {
  const { banco, auth, lojas } = cenario();
  await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  const dono = await auth.getUser('uid-dono');
  assert.equal(dono.disabled, false);
  assert.deepEqual(dono.customClaims, { outra: 1 });
  assert.deepEqual(auth.apagadas, []);
  assert.ok(banco.dados('Users/uid-dono'));
  const conta = await new FirestoreEstablishmentAccessRepository({ firestore: banco }).findAccountByUid('uid-dono');
  assert.equal(conta.hasEstablishment, true);
  assert.equal(conta.establishmentId, 'loja-10');
});

test('B57-20 2c: dono com a claim de outra loja fica com a claim como estava', async () => {
  const { auth, lojas } = cenario();
  await auth.setCustomUserClaims('uid-dono', { adminOf: 'loja-10' });
  await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  assert.deepEqual((await auth.getUser('uid-dono')).customClaims, { adminOf: 'loja-10' });
});

test('B57-20 2c: funcionario desta loja e desligado e perde a claim; o de outra loja nao muda', async () => {
  const { auth, lojas } = cenario();
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  const funcionario = await auth.getUser('uid-func');
  assert.equal(funcionario.disabled, true);
  assert.deepEqual(funcionario.customClaims, {});
  const daOutra = await auth.getUser('uid-func-da-outra');
  assert.equal(daOutra.disabled, false);
  assert.deepEqual(daOutra.customClaims, { adminOf: 'loja-10', groupId: 'g1' });
  assert.deepEqual(resultado.contas.map(({ uid, papel, desligada }) => [uid, papel, desligada]).sort(), [
    ['uid-dono', 'dono', false],
    ['uid-func', 'funcionario', true],
    ['uid-func-da-outra', 'funcionario', false],
  ]);
});

test('B57-20 2d: a copia completa da loja (documentos e lista das fotos) fica guardada por 30 dias, gravada antes de apagar', async () => {
  const { banco, lojas } = cenario({ casoTeste: true });
  const documentosDaLoja = [...banco.docs.keys()].filter((caminho) => daLoja1(caminho) || caminho.startsWith('PurchaseRequests/teste-1') || caminho === 'PurchaseRequests/teste-2');
  const dadosAntes = new Map(documentosDaLoja.map((caminho) => [caminho, banco.dados(caminho)]));
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR);
  const copia = banco.dados(`lojasExcluidas/${resultado.copiaId}`);
  assert.equal(copia.lojaId, 'loja-1');
  assert.equal(copia.nome, 'Mercearia do Lucas');
  assert.equal(copia.situacao, 'excluida');
  assert.deepEqual(copia.excluidaPor, ATOR);
  assert.equal(copia.expiraEm.getTime() - AGORA.getTime(), 30 * 24 * 60 * 60 * 1000);
  const guardados = [...banco.docs.keys()].filter((caminho) => caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/documentosDaLoja/`)).map((caminho) => banco.dados(caminho));
  assert.deepEqual(guardados.map((item) => item.caminho).sort(), [...documentosDaLoja].sort());
  guardados.forEach((item) => {
    const esperado = dadosAntes.get(item.caminho);
    assert.deepEqual(Object.keys(item.dados).sort(), Object.keys(esperado).sort(), item.caminho);
    assert.equal(item.expiraEm.getTime(), copia.expiraEm.getTime());
  });
  // A referencia gravada na loja (userReference) continua referencia na copia.
  assert.equal(guardados.find((item) => item.caminho === 'estabelecimentos/loja-1').dados.userReference.path, 'Users/uid-dono');
  const fotos = [...banco.docs.keys()].filter((caminho) => caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/fotosDaLoja/`)).map((caminho) => banco.dados(caminho).caminho);
  assert.deepEqual(fotos.sort(), ['appMobile/companyImages/loja-1/aparencia/capa_2.png', 'appMobile/companyImages/loja-1/logo_1.webp', 'estabelecimentos/loja-1/banners/3.jpg']);
  // Ordem: toda a copia gravada antes do primeiro documento apagado.
  const primeiraExclusao = banco.escritas.findIndex(({ tipo }) => tipo === 'delete');
  const copiada = banco.escritas.findIndex(({ caminho, dados }) => caminho === `lojasExcluidas/${resultado.copiaId}` && dados?.situacao === 'copiada');
  assert.ok(copiada >= 0 && copiada < primeiraExclusao, `${copiada} < ${primeiraExclusao}`);
  const ultimaDaCopia = banco.escritas.reduce((ultima, { caminho }, indice) => (caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/`) ? indice : ultima), -1);
  assert.ok(ultimaDaCopia < primeiraExclusao);
});

test('B57-20 2d: se a copia falha, nada e apagado (documentos, pedidos de teste, fotos e contas)', async () => {
  const { banco, auth, bucket, lojas } = cenario({ casoTeste: true });
  const aplicar = banco.aplicar.bind(banco);
  banco.aplicar = (operacoes) => {
    if (operacoes.some(({ ref }) => ref.path.startsWith('lojasExcluidas/') && ref.path.includes('/documentosDaLoja/'))) throw new Error('falha de mentira');
    return aplicar(operacoes);
  };
  const docsAntes = new Map([...banco.docs.entries()].filter(([caminho]) => !daCopia(caminho)).map(([c]) => [c, banco.dados(c)]));
  const contasAntes = structuredClone([...auth.contas.values()]);
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia do Lucas', ATOR), (erro) => erro.code === 'loja_copia_falhou');
  const docsDepois = new Map([...banco.docs.entries()].filter(([caminho]) => !daCopia(caminho)).map(([c]) => [c, banco.dados(c)]));
  assert.deepEqual([...docsDepois.keys()].sort(), [...docsAntes.keys()].sort());
  assert.equal(banco.escritas.filter(({ tipo, caminho }) => tipo === 'delete' && !daCopia(caminho)).length, 0);
  docsAntes.forEach((valor, caminho) => assert.deepEqual(docsDepois.get(caminho), valor, caminho));
  assert.deepEqual(bucket.apagados, []);
  assert.deepEqual([...auth.contas.values()], contasAntes);
});
