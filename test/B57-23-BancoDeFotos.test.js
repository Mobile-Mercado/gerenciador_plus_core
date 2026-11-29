import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { BancoDeFotos, POR_PAGINA, VALIDADE_DA_MEMORIA_MS } from '../src/application/admin/BancoDeFotos.js';
import { produtoAVenda } from '../src/application/admin/BannersNoAdmin.js';
import { produtoAVendaNoBanco, enviadaPeloNome, tokenDaUrl } from '../src/domain/bancoDeFotos/bancoDeFotos.js';
import { createAdminRoutes } from '../src/http/routes/adminRoutes.js';
import { createPlatformAdminGuard } from '../src/http/middlewares/requirePlatformAdmin.js';
import { createAdminAuditMiddleware } from '../src/http/middlewares/adminAudit.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cadastro de fotos do Admin (cola do Thay B57-23, item 1, e B57-23a, itens 1 e 2), com banco falso e
// Storage em memoria. Aba 1: produtosForaDoBanco e fotos proprias de lojas ativas cujo codigo nao esta
// no produtosMobile. Aba 2: codigo com foto no banco (produtosMobile/<codigo>.webp) e foto propria de
// uma loja ativa. Gravacoes so pelo Core, sem sobrescrever, com a origem.

const AGORA = new Date('2026-11-28T12:00:00Z');
const BUCKET = 'demo-fotos.appspot.com';
const ARROZ = '7891000100103';
const SABAO = '036000291452';
const CAFE = '7896004000015';
const LEITE = '96385074';
const FEIJAO = '7891234567895';
const MILHO = '17891000100100';
const urlDe = (caminho, token) => `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(caminho)}?alt=media&token=${token}`;

class BucketEmMemoria {
  constructor(arquivos = {}) {
    this.name = BUCKET;
    this.arquivos = new Map();
    this.geracao = 0;
    this.saves = [];
    this.copias = [];
    this.apagados = [];
    Object.entries(arquivos).forEach(([nome, { conteudo, tokens = [], criadoEm = '2024-03-10T10:00:00Z' }]) => this.por(nome, conteudo, tokens, criadoEm));
  }

  por(nome, conteudo, tokens, criadoEm = AGORA.toISOString()) {
    this.geracao += 1;
    this.arquivos.set(nome, {
      conteudo: Buffer.from(conteudo), tokens, criadoEm, geracao: String(this.geracao), contentType: 'image/webp',
    });
  }

  file(nome) {
    const bucket = this;
    const achar = () => {
      const arquivo = bucket.arquivos.get(nome);
      if (!arquivo) throw Object.assign(new Error(`No such object: ${BUCKET}/${nome}`), { code: 404 });
      return arquivo;
    };
    return {
      name: nome,
      async getMetadata() {
        const arquivo = achar();
        return [{
          size: String(arquivo.conteudo.length), timeCreated: arquivo.criadoEm, generation: arquivo.geracao, contentType: arquivo.contentType,
          metadata: arquivo.tokens.length ? { firebaseStorageDownloadTokens: arquivo.tokens.join(',') } : {},
        }];
      },
      async download() { return [Buffer.from(achar().conteudo)]; },
      async save(conteudo, opcoes = {}) {
        const atual = bucket.arquivos.get(nome);
        const exigida = opcoes.preconditionOpts?.ifGenerationMatch;
        if (exigida !== undefined && String(exigida) !== String(atual ? atual.geracao : 0)) {
          throw Object.assign(new Error('At least one of the pre-conditions you specified did not hold.'), { code: 412 });
        }
        const tokens = String(opcoes.metadata?.metadata?.firebaseStorageDownloadTokens || '').split(',').filter(Boolean);
        bucket.saves.push({ nome, tokens, contentType: opcoes.contentType });
        bucket.por(nome, conteudo, tokens);
      },
      async copy(destino) {
        const arquivo = achar();
        const alvo = typeof destino === 'string' ? destino : destino.name;
        bucket.copias.push([nome, alvo]);
        bucket.por(alvo, arquivo.conteudo, arquivo.tokens, arquivo.criadoEm);
      },
      async delete() { achar(); bucket.apagados.push(nome); bucket.arquivos.delete(nome); },
    };
  }
}

async function imagem(largura, altura, cor = '#c33') {
  return sharp({ create: { width: largura, height: altura, channels: 3, background: cor } }).png().toBuffer();
}

const aVenda = { isActive: true, isTrashed: false, currentPrice: 9.9, quantityInStock: 5 };
const parado = { isActive: false, isTrashed: false, currentPrice: 9.9 };
const doBanco = (codigo, token = 't-banco') => ({ fileName: `${codigo}.webp`, folderPath: 'produtosMobile', reference: `produtosMobile/${codigo}.webp`, fileUrl: urlDe(`produtosMobile/${codigo}.webp`, token) });
const propria = (id, ms, token = `t-${id}`) => ({ fileName: `${ms}_undefined`, folderPath: `Products/${id}/images`, fileUrl: urlDe(`Products/${id}/images/${ms}_undefined`, token) });

async function cenario({ validadeMs } = {}) {
  const fotoDaLoja = await imagem(1000, 1000, '#36c');
  const fotoDoBanco = await imagem(480, 480, '#c63');
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/zg': { name: 'Zero Grau' },
    'estabelecimentos/gs': { name: 'G&S Atacarejo' },
    // Arroz: fora do banco, foto propria na Zero Grau (a venda) e outra na G&S (parado).
    'estabelecimentos/zg/Products/p1': { name: 'Arroz tipo 1 5 kg', barCode: ARROZ, brand: 'Tio', unitType: 'un', images: [propria('p1', 1752191452925)], ...aVenda },
    'estabelecimentos/gs/Products/q1': { name: 'Arroz T1 5kg', barCode: ARROZ, images: [propria('q1', 1752191000000)], ...parado },
    // Arroz: dois produtos apontam para produtosMobile/<arroz>.webp, que nao existe: hoje nao abrem.
    'estabelecimentos/gs/Products/q2': { name: 'Arroz', barCode: ARROZ, images: [doBanco(ARROZ, 'tk-velho-1')], ...aVenda },
    'estabelecimentos/zg/Products/p9': { name: 'Arroz', barCode: ARROZ, images: [doBanco(ARROZ, 'tk-velho-2')], ...aVenda },
    // Produto excluido (deletedAt) nao entra.
    'estabelecimentos/zg/Products/p2': { name: 'Excluido', barCode: LEITE, images: [propria('p2', 1752191452000)], deletedAt: AGORA, ...aVenda },
    // Feijao: esta no banco com foto (produtosMobile/<feijao>.webp); a Zero Grau tem foto propria.
    'estabelecimentos/zg/Products/p3': { name: 'Feijão carioca 1 kg', barCode: FEIJAO, images: [propria('p3', 1762992000000)], ...aVenda },
    'estabelecimentos/zg/Products/p4': { name: 'Feijão', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...aVenda },
    'estabelecimentos/gs/Products/q3': { name: 'Feijão', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...parado },
    'estabelecimentos/gs/Products/q4': { name: 'Feijão 2', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...aVenda },
    // Milho: no banco sem produtosMobile/<milho>.webp no Storage: nao entra na segunda aba.
    'estabelecimentos/gs/Products/q5': { name: 'Milho verde', barCode: MILHO, images: [propria('q5', 1762000000000)], ...aVenda },
    // Sabao sem foto nenhuma: nao entra.
    'estabelecimentos/gs/Products/q6': { name: 'Sabão', barCode: SABAO, images: [], ...aVenda },
    'produtosMobile/m1': { codbar: FEIJAO, nomeProduto: 'FEIJAO', images: [doBanco(FEIJAO)], createdAt: new Date('2024-03-01T12:00:00Z') },
    'produtosMobile/m2': { codbar: MILHO, nomeProduto: 'MILHO' },
    // Cafe: guardado de loja excluida, com foto; Leite: guardado sem foto.
    [`produtosForaDoBanco/velha_${CAFE}`]: {
      nome: 'Café torrado 500 g', codigo: CAFE, marca: 'Bom', unidade: 'un', foto: { caminho: `produtosForaDoBanco/velha/${CAFE}/c.jpg`, origem: 'Products/x/images/c.jpg' }, lojaDeOrigem: { id: 'velha', nome: 'Mercado Antigo' }, guardadoEm: AGORA,
    },
    [`produtosForaDoBanco/velha_${LEITE}`]: { nome: 'Leite integral 1 L', codigo: LEITE, foto: null, lojaDeOrigem: { id: 'velha', nome: 'Mercado Antigo' } },
  });
  const bucket = new BucketEmMemoria({
    'Products/p1/images/1752191452925_undefined': { conteudo: fotoDaLoja, tokens: ['t-p1'] },
    'Products/q1/images/1752191000000_undefined': { conteudo: await imagem(600, 600, '#9c3'), tokens: ['t-q1'] },
    'Products/p3/images/1762992000000_undefined': { conteudo: fotoDaLoja, tokens: ['t-p3'] },
    'Products/q5/images/1762000000000_undefined': { conteudo: fotoDaLoja, tokens: ['t-q5'] },
    [`produtosMobile/${FEIJAO}.webp`]: { conteudo: fotoDoBanco, tokens: ['t-banco'], criadoEm: '2023-08-01T10:00:00Z' },
    [`produtosForaDoBanco/velha/${CAFE}/c.jpg`]: { conteudo: await imagem(300, 300, '#630'), tokens: ['t-cafe'] },
  });
  let agora = AGORA;
  const relogio = { agora: () => agora, avancar: (ms) => { agora = new Date(agora.getTime() + ms); } };
  const fotos = new BancoDeFotos({ firestore: banco, bucket, agora: relogio.agora, ...(validadeMs ? { validadeMs } : {}) });
  return { banco, bucket, fotos, relogio };
}

const ator = { uid: 'admin-1', email: 'admin@mobile.test' };

test('B57-23: "a venda" e o mesmo criterio do Leva para (produtoAVenda), mais sem deletedAt', () => {
  const casos = [aVenda, parado, { ...aVenda, isTrashed: true }, { ...aVenda, currentPrice: 0 }, { ...aVenda, quantityInStock: 0 }, { ...aVenda, quantityInStock: null }];
  casos.forEach((produto) => assert.equal(produtoAVendaNoBanco(produto), produtoAVenda(produto), JSON.stringify(produto)));
  assert.equal(produtoAVendaNoBanco({ ...aVenda, deletedAt: AGORA }), false);
  assert.equal(enviadaPeloNome('Products/p1/images/1752191452925_undefined').toISOString(), '2025-07-10T23:50:52.925Z');
  assert.equal(enviadaPeloNome('Products/p1/images/foto.jpg'), null);
  assert.equal(tokenDaUrl(urlDe('a/b.webp', 'abc-1')), 'abc-1');
});

test('B57-23 1b: aba 1 lista o produtosForaDoBanco com a loja de origem e as fotos proprias de lojas ativas fora do produtosMobile', async () => {
  const { fotos } = await cenario();
  const resposta = await fotos.fora({});
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [ARROZ, CAFE, LEITE]);
  const arroz = resposta.itens[0];
  // Duas fotos diferentes (uma por loja), "2 sem foto" (os que apontam para o banco e nao abrem).
  assert.equal(arroz.semFoto, 2);
  assert.deepEqual(arroz.fotos.map((foto) => foto.lojas.map((loja) => loja.nome)), [['Zero Grau'], ['G&S Atacarejo']]);
  assert.equal(arroz.fotos[0].url, urlDe('Products/p1/images/1752191452925_undefined', 't-p1'));
  assert.deepEqual(arroz.lojas.map(({ nome, aVenda: venda }) => [nome, venda]).sort(), [['G&S Atacarejo', false], ['Zero Grau', true]]);
  const cafe = resposta.itens[1];
  assert.deepEqual(cafe.lojas, [{ id: 'velha', nome: 'Mercado Antigo', aVenda: false }]);
  // Foto guardada: a URL vem da chave do arquivo copiado.
  assert.equal(cafe.fotos[0].url, urlDe(`produtosForaDoBanco/velha/${CAFE}/c.jpg`, 't-cafe'));
  assert.deepEqual(resposta.itens[2].fotos, []);
  assert.deepEqual(resposta.totais, { fora: 3, atualizacoes: 1 });
  assert.deepEqual(resposta.codigos, [[ARROZ, 2, 2], [CAFE, 0, 1], [LEITE, 0, 0]]);
  assert.deepEqual(resposta.lojas.map((loja) => loja.nome), ['G&S Atacarejo', 'Mercado Antigo', 'Zero Grau']);
  // Os tokens dos produtos que nao abrem nao vao para a tela.
  assert.equal(JSON.stringify(resposta).includes('tk-velho'), false);
});

test('B57-23 1a: filtro de loja com "A venda agora / Nao estao a venda", busca e paginas', async () => {
  const { fotos, banco } = await cenario();
  let resposta = await fotos.fora({ lojaId: 'gs', venda: 1 });
  assert.deepEqual(resposta.itens.map((item) => item.codigo), []);
  assert.deepEqual(resposta.porVenda, { aVenda: 0, foraDeVenda: 1 });
  resposta = await fotos.fora({ lojaId: 'gs', venda: 2 });
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [ARROZ]);
  resposta = await fotos.fora({ lojaId: 'zg', venda: 1 });
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [ARROZ]);
  resposta = await fotos.fora({ busca: 'cafe' });
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [CAFE]);
  resposta = await fotos.fora({ busca: LEITE });
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [LEITE]);
  // Paginas de 48 sobre a memoria.
  const ean8 = (base) => {
    const digitos = String(base).padStart(7, '0').split('').map(Number);
    const soma = digitos.slice().reverse().reduce((total, digito, indice) => total + digito * (indice % 2 === 0 ? 3 : 1), 0);
    return `${digitos.join('')}${(10 - (soma % 10)) % 10}`;
  };
  for (let i = 0; i < 60; i += 1) banco.docs.set(`estabelecimentos/zg/Products/extra${i}`, { name: `Extra ${String(i).padStart(2, '0')}`, barCode: ean8(5500000 + i), images: [propria(`extra${i}`, 1752191452925)], ...aVenda });
  const { fotos: outras } = { fotos: new BancoDeFotos({ firestore: banco, bucket: fotos.bucket, agora: () => AGORA }) };
  const primeira = await outras.fora({ lojaId: 'zg', venda: 1 });
  assert.equal(primeira.itens.length, POR_PAGINA.fora);
  assert.equal(primeira.proximo, String(POR_PAGINA.fora));
  const segunda = await outras.fora({ lojaId: 'zg', venda: 1, cursor: primeira.proximo });
  assert.equal(primeira.itens.length + segunda.itens.length, primeira.total);
  assert.equal(segunda.proximo, null);
  assert.equal(outras.varreduras, 1);
});

test('B57-23a 1a: aba 2 com a foto do banco e a da loja, px, KB, desde, enviada em e quantos usam a do banco', async () => {
  const { fotos } = await cenario();
  const resposta = await fotos.atualizacoes({});
  assert.equal(resposta.itens.length, 1);
  const [card] = resposta.itens;
  assert.equal(card.codigo, FEIJAO);
  assert.deepEqual(card.loja, { id: 'zg', nome: 'Zero Grau', aVenda: true });
  // Usam a do banco: tres produtos de duas lojas apontam para produtosMobile/<feijao>.webp.
  assert.deepEqual(card.usam, { produtos: 3, lojas: 2 });
  assert.equal(card.banco.desde, '2024-03-01T12:00:00.000Z');
  assert.equal(card.banco.url, urlDe(`produtosMobile/${FEIJAO}.webp`, 't-banco'));
  assert.deepEqual([card.banco.largura, card.banco.altura], [480, 480]);
  assert.ok(card.banco.bytes > 0);
  assert.deepEqual([card.fotoDaLoja.largura, card.fotoDaLoja.altura], [1000, 1000]);
  assert.equal(card.fotoDaLoja.enviadaEm, '2025-11-13T00:00:00.000Z');
  // Milho (no banco sem o arquivo) nao entra; filtro de loja vale aqui tambem.
  assert.equal((await fotos.atualizacoes({ lojaId: 'gs', venda: 1 })).itens.length, 0);
  assert.equal((await fotos.atualizacoes({ lojaId: 'zg', venda: 2 })).itens.length, 0);
  assert.deepEqual((await fotos.atualizacoes({ lojaId: 'zg', venda: 1 })).porVenda, { aVenda: 1, foraDeVenda: 0 });
});

test('B57-23 1c e B57-23a 2: Adicionar grava doc e foto em produtosMobile/<codigo>.webp, com a origem, sem sobrescrever', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.fora({});
  const resultado = await fotos.adicionar([{ codigo: ARROZ }, { codigo: CAFE }, { codigo: LEITE }], ator);
  // Leite (guardado sem foto) so entra pelo "Enviar outra foto".
  assert.deepEqual(resultado, { adicionadas: [ARROZ, CAFE], naoGravadas: [{ codigo: LEITE, motivo: 'sem_foto' }] });
  const docs = [...banco.docs.entries()].filter(([caminho, dados]) => caminho.startsWith('produtosMobile/') && dados.codbar === ARROZ);
  assert.equal(docs.length, 1);
  const [caminhoDoDoc, doc] = docs[0];
  assert.equal(doc.id, caminhoDoDoc.split('/')[1]);
  assert.equal(doc.nomeProduto, 'Arroz tipo 1 5 kg');
  assert.equal(doc.marca, 'Tio');
  assert.equal(doc.images[0].folderPath, 'produtosMobile');
  assert.equal(doc.images[0].fileName, `${ARROZ}.webp`);
  assert.ok(doc.searchIndex.includes(ARROZ) && doc.searchIndex.includes('ARR'));
  assert.deepEqual(doc.origemDaFoto, { origem: 'loja', loja: { id: 'zg', nome: 'Zero Grau' }, em: AGORA, por: ator });
  // Foto em WEBP, 800 x 800, ate 40 KB; a chave nova e as dos produtos que nao abriam.
  const arquivo = bucket.arquivos.get(`produtosMobile/${ARROZ}.webp`);
  const medidas = await sharp(arquivo.conteudo).metadata();
  assert.deepEqual([medidas.format, medidas.width, medidas.height], ['webp', 800, 800]);
  assert.ok(arquivo.conteudo.length <= 40 * 1024);
  assert.deepEqual(arquivo.tokens.slice(1).sort(), ['tk-velho-1', 'tk-velho-2']);
  assert.equal(doc.images[0].fileUrl, urlDe(`produtosMobile/${ARROZ}.webp`, arquivo.tokens[0]));
  // Cafe: origem a loja excluida. Leite: nada gravado.
  const cafe = [...banco.docs.values()].find((dados) => dados.codbar === CAFE);
  assert.deepEqual(cafe.origemDaFoto.loja, { id: 'velha', nome: 'Mercado Antigo' });
  assert.equal([...banco.docs.values()].some((dados) => dados.codbar === LEITE), false);
  assert.equal(bucket.arquivos.has(`produtosMobile/${LEITE}.webp`), false);
  // As fotos das lojas viram decisao: nao voltam na aba 2. A memoria foi apagada e a lista mudou.
  assert.equal(banco.dados(`bancoDeFotosDecisoes/${ARROZ}_zg`).decisao, 'adicionada');
  assert.equal(banco.dados(`bancoDeFotosDecisoes/${ARROZ}_gs`).escolhida, false);
  const depois = await fotos.fora({});
  assert.deepEqual(depois.itens.map((item) => item.codigo), [LEITE]);
  assert.deepEqual((await fotos.atualizacoes({})).itens.map((item) => item.codigo), [FEIJAO]);
  assert.equal(fotos.varreduras, 2);
});

test('B57-23 1c: a foto escolhida no detalhe vale; doc com o mesmo codbar ou arquivo existente nao grava e volta no resultado', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.fora({});
  // Entre a lista e o clique: outro gravou o cafe no banco e alguem pos o arquivo do arroz.
  banco.docs.set('produtosMobile/outro', { codbar: CAFE, nomeProduto: 'CAFE' });
  bucket.por(`produtosMobile/${ARROZ}.webp`, Buffer.from('ja estava'), ['t-ja']);
  const resultado = await fotos.adicionar([{ codigo: ARROZ }, { codigo: CAFE }, { codigo: SABAO }], ator);
  assert.deepEqual(resultado.adicionadas, []);
  assert.deepEqual(resultado.naoGravadas, [{ codigo: ARROZ, motivo: 'arquivo_existe' }, { codigo: CAFE, motivo: 'ja_no_banco' }, { codigo: SABAO, motivo: 'fora_da_lista' }]);
  assert.equal(bucket.arquivos.get(`produtosMobile/${ARROZ}.webp`).conteudo.toString(), 'ja estava');
  assert.equal([...banco.docs.values()].some((dados) => dados.codbar === ARROZ), false);
  // Foto escolhida (a da G&S) e uma que nao e do item.
  const { fotos: outra } = await cenario();
  const escolhida = await outra.adicionar([{ codigo: ARROZ, caminho: 'Products/q1/images/1752191000000_undefined' }], ator);
  assert.deepEqual(escolhida.adicionadas, [ARROZ]);
  const doc = [...outra.firestore.docs.values()].find((dados) => dados.codbar === ARROZ);
  assert.deepEqual(doc.origemDaFoto.loja, { id: 'gs', nome: 'G&S Atacarejo' });
  const { fotos: terceira } = await cenario();
  assert.deepEqual((await terceira.adicionar([{ codigo: ARROZ, caminho: 'Products/zz/images/x' }], ator)).naoGravadas, [{ codigo: ARROZ, motivo: 'foto_fora_do_item' }]);
});

test('B57-23 1c: se outro grava o mesmo codbar entre a foto e o documento, o arquivo novo sai e nada fica pela metade', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.fora({});
  const criar = fotos.criarDocumento.bind(fotos);
  fotos.criarDocumento = async (...argumentos) => {
    banco.docs.set('produtosMobile/corrida', { codbar: ARROZ });
    return criar(...argumentos);
  };
  const resultado = await fotos.adicionar([{ codigo: ARROZ }], ator);
  assert.deepEqual(resultado.naoGravadas, [{ codigo: ARROZ, motivo: 'ja_no_banco' }]);
  assert.equal(bucket.arquivos.has(`produtosMobile/${ARROZ}.webp`), false);
  assert.deepEqual(bucket.apagados, [`produtosMobile/${ARROZ}.webp`]);
});

test('B57-23a 1c: Trocar grava a foto da loja em produtosMobile/<codigo>.webp, guarda a anterior e registra a origem loja', async () => {
  const { fotos, banco, bucket } = await cenario();
  const antes = bucket.arquivos.get(`produtosMobile/${FEIJAO}.webp`).conteudo;
  const resultado = await fotos.trocar({ codigo: FEIJAO, lojaId: 'zg' }, ator);
  const anterior = `produtosMobile/anteriores/${FEIJAO}/${AGORA.getTime()}.webp`;
  assert.deepEqual(resultado, { codigo: FEIJAO, lojaId: 'zg', anterior, documentos: 1 });
  assert.deepEqual(bucket.arquivos.get(anterior).conteudo, antes);
  const nova = bucket.arquivos.get(`produtosMobile/${FEIJAO}.webp`);
  assert.notDeepEqual(nova.conteudo, antes);
  assert.equal((await sharp(nova.conteudo).metadata()).width, 800);
  // A mesma chave: os produtos que usam a foto do banco continuam abrindo, agora com a nova.
  assert.deepEqual(nova.tokens, ['t-banco']);
  const doc = banco.dados('produtosMobile/m1');
  assert.deepEqual(doc.origemDaFoto, { origem: 'loja', loja: { id: 'zg', nome: 'Zero Grau' }, em: AGORA, por: ator });
  assert.equal(doc.fotoAnterior.caminho, anterior);
  assert.deepEqual(doc.images, [doBanco(FEIJAO)].map((imagem) => ({ ...imagem })), 'images ja apontava para o arquivo do banco: nao muda');
  assert.equal(banco.dados(`bancoDeFotosDecisoes/${FEIJAO}_zg`).decisao, 'trocada');
  assert.deepEqual((await fotos.atualizacoes({})).itens, []);
  // Nenhum produto das lojas mudou.
  assert.equal(banco.escritas.some(({ caminho }) => caminho.startsWith('estabelecimentos/')), false);
});

test('B57-23a 1b e 1c: Manter a do banco so tira o item da lista (decisao gravada), sem mexer no banco nem no Storage', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.atualizacoes({});
  const resultado = await fotos.manter({ codigo: FEIJAO, lojaId: 'zg' }, ator);
  assert.deepEqual(resultado, { codigo: FEIJAO, lojaId: 'zg', mantida: true });
  assert.deepEqual(banco.escritas.map(({ caminho }) => caminho), [`bancoDeFotosDecisoes/${FEIJAO}_zg`]);
  assert.equal(banco.dados(`bancoDeFotosDecisoes/${FEIJAO}_zg`).caminho, 'Products/p3/images/1762992000000_undefined');
  assert.deepEqual(bucket.saves, []);
  assert.deepEqual((await fotos.atualizacoes({})).itens, []);
  // Na proxima varredura tambem nao volta; foto nova da mesma loja volta.
  fotos.esquecer();
  assert.deepEqual((await fotos.atualizacoes({})).itens, []);
  banco.docs.set('estabelecimentos/zg/Products/p3', { ...banco.dados('estabelecimentos/zg/Products/p3'), images: [propria('p3', 1764000000000)] });
  bucket.por('Products/p3/images/1764000000000_undefined', await imagem(500, 500), ['t-p3b']);
  fotos.esquecer();
  assert.equal((await fotos.atualizacoes({})).itens.length, 1);
});

test('B57-23a 2: Enviar outra foto grava com a origem admin (fora do banco cria; no banco troca e guarda a anterior)', async () => {
  const { fotos, banco, bucket } = await cenario();
  const enviada = await imagem(1200, 900, '#0a0');
  assert.deepEqual(await fotos.enviarFoto({ codigo: LEITE, conteudo: enviada }, ator), { codigo: LEITE, adicionada: true });
  const leite = [...banco.docs.values()].find((dados) => dados.codbar === LEITE);
  assert.deepEqual(leite.origemDaFoto, { origem: 'admin', loja: null, em: AGORA, por: ator });
  assert.ok(bucket.arquivos.has(`produtosMobile/${LEITE}.webp`));
  const troca = await fotos.enviarFoto({ codigo: FEIJAO, lojaId: 'zg', conteudo: enviada }, ator);
  assert.equal(troca.trocada, true);
  assert.equal(banco.dados('produtosMobile/m1').origemDaFoto.origem, 'admin');
  assert.ok(bucket.arquivos.has(troca.anterior));
  assert.equal(banco.dados(`bancoDeFotosDecisoes/${FEIJAO}_zg`).decisao, 'enviada');
  await assert.rejects(fotos.enviarFoto({ codigo: '123', conteudo: enviada }, ator), (erro) => erro.code === 'banco_codigo_invalido');
});

test('B57-23: memoria de 5 minutos, uma varredura para chamadas juntas, e de novo depois do prazo', async () => {
  const { fotos, relogio } = await cenario();
  await Promise.all([fotos.fora({}), fotos.atualizacoes({}), fotos.fora({ busca: 'x' })]);
  assert.equal(fotos.varreduras, 1);
  relogio.avancar(VALIDADE_DA_MEMORIA_MS - 1000);
  await fotos.fora({});
  assert.equal(fotos.varreduras, 1);
  relogio.avancar(2000);
  await fotos.fora({});
  assert.equal(fotos.varreduras, 2);
});

test('B57-23: rotas protegidas pelo admin da plataforma; gravacoes no registro do Admin', async () => {
  const { fotos, banco } = await cenario();
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.auth = request.headers['x-uid'] ? { uid: request.headers['x-uid'], email: 'admin@mobile.test' } : undefined; next(); });
  const { requirePlatformAdmin } = createPlatformAdminGuard({ platformAdminRepository: { isPlatformAdmin: async (uid) => uid === 'admin-1' } });
  app.use('/api/admin', requirePlatformAdmin, createAdminAuditMiddleware({ firestore: banco, serverTimestamp: () => AGORA }), createAdminRoutes({ bancoDeFotos: fotos }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const chamar = async (caminho, { uid = 'admin-1', metodo = 'GET', corpo } = {}) => {
    const resposta = await fetch(`http://127.0.0.1:${servidor.address().port}${caminho}`, {
      method: metodo, headers: { 'x-uid': uid, ...(corpo ? { 'content-type': 'application/json' } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined,
    });
    return { status: resposta.status, tipo: resposta.headers.get('content-type'), corpo: resposta.headers.get('content-type')?.includes('json') ? await resposta.json() : await resposta.arrayBuffer() };
  };
  try {
    assert.equal((await chamar('/api/admin/banco-de-fotos/fora', { uid: 'lojista' })).status, 403);
    assert.equal((await chamar('/api/admin/banco-de-fotos/atualizacoes', { uid: '' })).status, 401);
    assert.equal((await chamar('/api/admin/banco-de-fotos/fora/adicionar', { uid: 'lojista', metodo: 'POST', corpo: { itens: [{ codigo: ARROZ }] } })).status, 403);
    const lista = await chamar('/api/admin/banco-de-fotos/fora?lojaId=zg&venda=1&busca=arroz');
    assert.deepEqual(lista.corpo.data.itens.map((item) => item.codigo), [ARROZ]);
    const foto = await chamar(`/api/admin/banco-de-fotos/arquivo?caminho=${encodeURIComponent(`produtosForaDoBanco/velha/${CAFE}/c.jpg`)}`);
    assert.equal(foto.status, 200);
    assert.equal((await chamar('/api/admin/banco-de-fotos/arquivo?caminho=appMobile/companyImages/zg/logo.webp')).status, 404);
    assert.equal((await chamar('/api/admin/banco-de-fotos/fora/adicionar', { metodo: 'POST', corpo: { itens: [] } })).status, 400);
    const adicionar = await chamar('/api/admin/banco-de-fotos/fora/adicionar', { metodo: 'POST', corpo: { itens: [{ codigo: CAFE }] } });
    assert.deepEqual(adicionar.corpo.data, { adicionadas: [CAFE], naoGravadas: [] });
    const manter = await chamar(`/api/admin/banco-de-fotos/atualizacoes/${FEIJAO}/zg/manter`, { metodo: 'POST', corpo: {} });
    assert.equal(manter.corpo.data.mantida, true);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const registros = [...banco.docs.entries()].filter(([caminho]) => caminho.startsWith('adminAuditLogs/')).map(([, dados]) => [dados.acao, dados.status, dados.uid]);
    assert.deepEqual(registros.sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0]))), [['banco_de_fotos_adicionar', 200, 'admin-1'], ['banco_de_fotos_manter', 200, 'admin-1'], [undefined, 400, 'admin-1']]);
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
});
