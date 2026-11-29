// Cadastro de fotos do Admin (cola do Thay B57-23, item 1, e B57-23a, itens 1 e 2) contra o Firestore de
// verdade (o emulador), com o firebase-admin do Core: select, where "in" de 30 em 30, transacao com
// consulta, create, lote e Timestamp. O Storage e um duble em memoria (nenhum outro emulador liga).
// Projeto demo-*: nada chega a producao.
//
//   npx -y firebase-tools@15.30.0 emulators:exec --only firestore --project demo-banco-de-fotos-b57 \
//     --config <firebase.json do emulador> "node regras-propostas/banco-de-fotos/testar-no-emulador.mjs"
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BancoDeFotos } from '../../src/application/admin/BancoDeFotos.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJETO = process.env.GCLOUD_PROJECT || 'demo-banco-de-fotos-b57';
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Rode dentro de "firebase emulators:exec --only firestore".');
if (!PROJETO.startsWith('demo-')) throw new Error('Use um projeto demo-*: este teste nunca fala com produção.');

const exigir = createRequire(path.join(raiz, 'package.json'));
const app = exigir('firebase-admin/app').initializeApp({ projectId: PROJETO }, 'banco-de-fotos');
const { getFirestore, Timestamp } = exigir('firebase-admin/firestore');
const banco = getFirestore(app);
const BUCKET = 'demo-banco-de-fotos.appspot.com';
const AGORA = new Date('2026-11-28T12:00:00Z');

class BucketEmMemoria {
  constructor() { this.name = BUCKET; this.arquivos = new Map(); this.geracao = 0; }

  por(nome, conteudo, tokens = [], criadoEm = '2024-03-10T10:00:00Z') {
    this.geracao += 1;
    this.arquivos.set(nome, { conteudo: Buffer.from(conteudo), tokens, criadoEm, geracao: String(this.geracao) });
  }

  file(nome) {
    const bucket = this;
    const achar = () => {
      const arquivo = bucket.arquivos.get(nome);
      if (!arquivo) throw Object.assign(new Error(`No such object: ${nome}`), { code: 404 });
      return arquivo;
    };
    return {
      name: nome,
      getMetadata: async () => {
        const a = achar();
        return [{ size: String(a.conteudo.length), timeCreated: a.criadoEm, generation: a.geracao, contentType: 'image/webp', metadata: { firebaseStorageDownloadTokens: a.tokens.join(',') } }];
      },
      download: async () => [Buffer.from(achar().conteudo)],
      save: async (conteudo, opcoes = {}) => {
        const atual = bucket.arquivos.get(nome);
        const exigida = opcoes.preconditionOpts?.ifGenerationMatch;
        if (exigida !== undefined && String(exigida) !== String(atual ? atual.geracao : 0)) throw Object.assign(new Error('precondition'), { code: 412 });
        bucket.por(nome, conteudo, String(opcoes.metadata?.metadata?.firebaseStorageDownloadTokens || '').split(',').filter(Boolean), AGORA.toISOString());
      },
      copy: async (destino) => { const a = achar(); bucket.por(typeof destino === 'string' ? destino : destino.name, a.conteudo, a.tokens, a.criadoEm); },
      delete: async () => { achar(); bucket.arquivos.delete(nome); },
    };
  }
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

// EAN-13 valido a partir de 12 digitos.
const ean13 = (base) => {
  const d = String(base).padStart(12, '0').split('').map(Number);
  const soma = d.reduce((t, x, i) => t + x * (i % 2 === 0 ? 1 : 3), 0);
  return `${d.join('')}${(10 - (soma % 10)) % 10}`;
};
const url = (caminho, token) => `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(caminho)}?alt=media&token=${token}`;
const propria = (id, ms) => ({ fileName: `${ms}_undefined`, folderPath: `Products/${id}/images`, fileUrl: url(`Products/${id}/images/${ms}_undefined`, `t-${id}`) });
const doBanco = (codigo) => ({ fileName: `${codigo}.webp`, folderPath: 'produtosMobile', reference: `produtosMobile/${codigo}.webp`, fileUrl: url(`produtosMobile/${codigo}.webp`, 't-banco') });
const aVenda = { isActive: true, isTrashed: false, currentPrice: 5, quantityInStock: 3 };

const FEIJAO = ean13('789123456789');
// 70 codigos fora do banco (mais de duas consultas "in" de 30) e 40 no banco.
const FORA = Array.from({ length: 70 }, (_, i) => ean13(`7890000${String(i).padStart(5, '0')}`));
const NO_BANCO = Array.from({ length: 40 }, (_, i) => ean13(`7891111${String(i).padStart(5, '0')}`));

async function semear(bucket) {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: 'DELETE' });
  const foto = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: '#36c' } }).png().toBuffer();
  const lote = banco.batch();
  lote.set(banco.doc('estabelecimentos/zg'), { name: 'Zero Grau' });
  lote.set(banco.doc('estabelecimentos/gs'), { name: 'G&S Atacarejo' });
  FORA.forEach((codigo, i) => {
    lote.set(banco.doc(`estabelecimentos/zg/Products/f${i}`), { name: `Fora ${i}`, barCode: codigo, images: [propria(`f${i}`, 1752191452925 + i)], ...aVenda });
    bucket.por(`Products/f${i}/images/${1752191452925 + i}_undefined`, foto, [`t-f${i}`]);
  });
  NO_BANCO.forEach((codigo, i) => {
    lote.set(banco.doc(`produtosMobile/b${i}`), { codbar: codigo, nomeProduto: `NO BANCO ${i}`, createdAt: Timestamp.fromDate(new Date('2024-01-01T00:00:00Z')) });
    lote.set(banco.doc(`estabelecimentos/gs/Products/b${i}`), { name: `No banco ${i}`, barCode: codigo, images: [doBanco(codigo)], ...aVenda });
  });
  lote.set(banco.doc('produtosMobile/feijao'), { codbar: FEIJAO, nomeProduto: 'FEIJAO', images: [doBanco(FEIJAO)], createdAt: Timestamp.fromDate(new Date('2024-03-01T12:00:00Z')) });
  lote.set(banco.doc('estabelecimentos/zg/Products/p3'), { name: 'Feijão carioca', barCode: FEIJAO, images: [propria('p3', 1762992000000)], ...aVenda });
  lote.set(banco.doc('estabelecimentos/gs/Products/q3'), { name: 'Feijão', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...aVenda });
  await lote.commit();
  bucket.por('Products/p3/images/1762992000000_undefined', foto, ['t-p3']);
  bucket.por(`produtosMobile/${FEIJAO}.webp`, await sharp({ create: { width: 480, height: 480, channels: 3, background: '#c63' } }).webp().toBuffer(), ['t-banco'], '2023-08-01T10:00:00Z');
}

const bucket = new BucketEmMemoria();
await semear(bucket);
const fotos = new BancoDeFotos({ firestore: banco, bucket, Timestamp, agora: () => AGORA });
const ator = { uid: 'admin-1', email: 'admin@mobile.test' };

await caso('aba 1: 70 codigos fora do banco (tres consultas "in"), os 40 do banco ficam de fora', async () => {
  const resposta = await fotos.fora({});
  assert.equal(resposta.total, 70);
  assert.equal(resposta.itens.length, 48);
  assert.equal(resposta.codigos.length, 70);
  assert.ok(resposta.codigos.every(([codigo]) => FORA.includes(codigo)));
  const segunda = await fotos.fora({ cursor: resposta.proximo });
  assert.equal(segunda.itens.length, 22);
  assert.deepEqual(resposta.porVenda, null);
  assert.deepEqual((await fotos.fora({ lojaId: 'zg', venda: 1 })).porVenda, { aVenda: 70, foraDeVenda: 0 });
});

await caso('aba 2: o feijao com a foto da Zero Grau, 1 produto de 1 loja usa a do banco, desde 03/2024 (Timestamp)', async () => {
  const resposta = await fotos.atualizacoes({});
  assert.equal(resposta.total, 1);
  const [card] = resposta.itens;
  assert.equal(card.codigo, FEIJAO);
  assert.deepEqual(card.usam, { produtos: 1, lojas: 1 });
  assert.equal(card.banco.desde, '2024-03-01T12:00:00.000Z');
  assert.deepEqual([card.banco.largura, card.fotoDaLoja.largura], [480, 1000]);
});

await caso('Adicionar: cria o doc (Timestamp, origem loja) e a foto; o mesmo codigo de novo nao grava', async () => {
  const resultado = await fotos.adicionar([{ codigo: FORA[0] }, { codigo: FORA[1] }], ator);
  assert.deepEqual(resultado, { adicionadas: [FORA[0], FORA[1]], naoGravadas: [] });
  const snap = await banco.collection('produtosMobile').where('codbar', '==', FORA[0]).get();
  assert.equal(snap.size, 1);
  const doc = snap.docs[0].data();
  assert.equal(doc.id, snap.docs[0].id);
  assert.ok(doc.createdAt instanceof Timestamp);
  assert.equal(doc.origemDaFoto.origem, 'loja');
  assert.deepEqual(doc.origemDaFoto.loja, { id: 'zg', nome: 'Zero Grau' });
  assert.ok(doc.origemDaFoto.em instanceof Timestamp);
  assert.equal(doc.images[0].reference, `produtosMobile/${FORA[0]}.webp`);
  assert.ok(bucket.arquivos.has(`produtosMobile/${FORA[0]}.webp`));
  // A memoria foi apagada: a lista ja nao tem os dois.
  assert.equal((await fotos.fora({})).total, 68);
  // De novo, por outra instancia (outra instancia do Core) que ainda tem o codigo na lista: nao grava.
  const outra = new BancoDeFotos({ firestore: banco, bucket: new BucketEmMemoria(), Timestamp, agora: () => AGORA });
  await semearSoAsFotos(outra.bucket);
  const listaVelha = await outra.carregarLista();
  listaVelha.fora.push({ codigo: FORA[0], nome: 'Fora 0', fotos: [{ caminho: 'Products/f0/images/1752191452925_undefined', lojas: ['zg'] }], lojas: { zg: 1 }, origens: [] });
  const repetida = await outra.adicionar([{ codigo: FORA[0] }], ator);
  assert.deepEqual(repetida.naoGravadas, [{ codigo: FORA[0], motivo: 'ja_no_banco' }]);
  assert.equal((await banco.collection('produtosMobile').where('codbar', '==', FORA[0]).get()).size, 1);
});

async function semearSoAsFotos(alvo) {
  const foto = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#0a0' } }).png().toBuffer();
  FORA.forEach((_, i) => alvo.por(`Products/f${i}/images/${1752191452925 + i}_undefined`, foto, [`t-f${i}`]));
}

await caso('Transacao: dois "Adicionar" do mesmo codigo ao mesmo tempo gravam um documento so', async () => {
  const a = new BancoDeFotos({ firestore: banco, bucket: new BucketEmMemoria(), Timestamp, agora: () => AGORA });
  const b = new BancoDeFotos({ firestore: banco, bucket: new BucketEmMemoria(), Timestamp, agora: () => AGORA });
  await semearSoAsFotos(a.bucket);
  await semearSoAsFotos(b.bucket);
  await Promise.all([a.carregarLista(), b.carregarLista()]);
  const [ra, rb] = await Promise.all([a.adicionar([{ codigo: FORA[5] }], ator), b.adicionar([{ codigo: FORA[5] }], ator)]);
  assert.equal(ra.adicionadas.length + rb.adicionadas.length, 1, JSON.stringify([ra, rb]));
  assert.equal((await banco.collection('produtosMobile').where('codbar', '==', FORA[5]).get()).size, 1);
});

await caso('Trocar: a foto da loja vai para produtosMobile/<codigo>.webp, a anterior fica guardada, o doc ganha a origem', async () => {
  const resultado = await fotos.trocar({ codigo: FEIJAO, lojaId: 'zg' }, ator);
  assert.equal(resultado.anterior, `produtosMobile/anteriores/${FEIJAO}/${AGORA.getTime()}.webp`);
  assert.ok(bucket.arquivos.has(resultado.anterior));
  assert.deepEqual(bucket.arquivos.get(`produtosMobile/${FEIJAO}.webp`).tokens, ['t-banco']);
  const doc = (await banco.doc('produtosMobile/feijao').get()).data();
  assert.equal(doc.origemDaFoto.origem, 'loja');
  assert.equal(doc.fotoAnterior.caminho, resultado.anterior);
  assert.ok(doc.fotoAnterior.guardadaEm instanceof Timestamp);
  assert.equal((await banco.doc(`bancoDeFotosDecisoes/${FEIJAO}_zg`).get()).data().decisao, 'trocada');
  assert.equal((await fotos.atualizacoes({})).total, 0);
});

await caso('Manter: so a decisao em bancoDeFotosDecisoes, e o item nao volta na proxima varredura', async () => {
  await banco.doc('estabelecimentos/zg/Products/p3').update({ images: [propria('p3', 1764000000000)] });
  bucket.por('Products/p3/images/1764000000000_undefined', await sharp({ create: { width: 200, height: 200, channels: 3, background: '#999' } }).png().toBuffer(), ['t-p3b']);
  await fotos.montarLista();
  assert.equal((await fotos.atualizacoes({})).total, 1);
  const antes = (await banco.doc('produtosMobile/feijao').get()).data();
  await fotos.manter({ codigo: FEIJAO, lojaId: 'zg' }, ator);
  assert.deepEqual((await banco.doc('produtosMobile/feijao').get()).data(), antes);
  assert.equal((await banco.doc(`bancoDeFotosDecisoes/${FEIJAO}_zg`).get()).data().decisao, 'manter');
  await fotos.montarLista();
  assert.equal((await fotos.atualizacoes({})).total, 0);
});

// ===== Cola B57-28, itens 9 e 10 =====
await caso('B57-28 10: lista pronta (estado com Timestamp e partes); outra instancia le sem varrer; gravacao sobe a versao', async () => {
  const montada = await fotos.montarLista();
  const estado = (await banco.doc('bancoDeFotosLista/estado').get()).data();
  assert.equal(estado.geracao, montada.geracao);
  assert.ok(estado.montadaEm instanceof Timestamp);
  const partes = await banco.collection('bancoDeFotosLista/estado/partes').where('geracao', '==', montada.geracao).get();
  assert.equal(partes.size, montada.partes.fora + montada.partes.atualizacoes);
  const leitora = new BancoDeFotos({ firestore: banco, bucket, Timestamp, agora: () => AGORA });
  const inicio = Date.now();
  const resposta = await leitora.fora({});
  const ms = Date.now() - inicio;
  assert.equal(leitora.varreduras, 0);
  assert.equal(resposta.total, estado.totais.fora);
  // Gravacao do Admin (Adicionar) por outra instancia: so o item sai, numa transacao, e a versao sobe.
  const codigo = resposta.itens[0].codigo;
  await fotos.adicionar([{ codigo }], ator);
  const depois = (await banco.doc('bancoDeFotosLista/estado').get()).data();
  assert.equal(depois.versao, 1);
  assert.equal(depois.totais.fora, estado.totais.fora - 1);
  const relida = await leitora.fora({});
  assert.equal(relida.total, estado.totais.fora - 1);
  assert.equal(relida.codigos.some(([outro]) => outro === codigo), false);
  casos.push([`(medida) abrir a aba 1 lendo o pronto no emulador: ${ms} ms`, 'info']);
});

await caso('B57-28 10: trava valida recusa a segunda montagem (409); vencida, deixa', async () => {
  await banco.doc('bancoDeFotosLista/trava').set({ ate: AGORA.getTime() + 60000, por: 'outra' });
  const outra = new BancoDeFotos({ firestore: banco, bucket, Timestamp, agora: () => AGORA });
  await assert.rejects(outra.montarLista(), (erro) => erro.code === 'banco_lista_montando');
  await banco.doc('bancoDeFotosLista/trava').set({ ate: AGORA.getTime() - 1, por: 'outra' });
  await outra.montarLista();
  assert.equal((await banco.doc('bancoDeFotosLista/trava').get()).exists, false);
});

await caso('B57-28 9: codigo no banco sem arquivo entra com o "Banco" sem foto; Trocar cria o arquivo e o doc aponta para ele', async () => {
  const codigo = NO_BANCO[0];
  await banco.doc('estabelecimentos/zg/Products/sem-arquivo').set({ name: 'Sem arquivo', barCode: codigo, images: [propria('sem-arquivo', 1763500000000)], ...aVenda });
  bucket.por('Products/sem-arquivo/images/1763500000000_undefined', await sharp({ create: { width: 700, height: 700, channels: 3, background: '#09c' } }).png().toBuffer(), ['t-sa']);
  await fotos.montarLista();
  const card = (await fotos.atualizacoes({})).itens.find((item) => item.codigo === codigo);
  assert.equal(card.banco.caminho, null);
  assert.deepEqual(card.usam, { produtos: 1, lojas: 1 });
  const resultado = await fotos.trocar({ codigo, lojaId: 'zg' }, ator);
  assert.equal(resultado.anterior, null);
  assert.deepEqual(bucket.arquivos.get(`produtosMobile/${codigo}.webp`).tokens.slice(1), ['t-banco']);
  const doc = (await banco.doc('produtosMobile/b0').get()).data();
  assert.equal(doc.images[0].reference, `produtosMobile/${codigo}.webp`);
  assert.equal(doc.origemDaFoto.origem, 'loja');
  assert.equal(doc.fotoAnterior.caminho, null);
  assert.equal((await fotos.atualizacoes({})).itens.some((item) => item.codigo === codigo), false);
});

console.table(casos);
await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: 'DELETE' });
process.exit(casos.every(([, resultado]) => resultado === 'ok' || resultado === 'info') ? 0 : 1);
