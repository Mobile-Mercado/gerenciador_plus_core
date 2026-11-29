import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { BancoDeFotos, ITENS_POR_PARTE, desempacotar } from '../src/application/admin/BancoDeFotos.js';
import { createAdminRoutes } from '../src/http/routes/adminRoutes.js';
import { createInternoRoutes } from '../src/http/routes/internoRoutes.js';
import { createPlatformAdminGuard } from '../src/http/middlewares/requirePlatformAdmin.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';
import { criarConferenciaDaAgenda } from '../src/infra/google/tokenDaAgenda.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';
import {
  AGORA, BucketEmMemoria, FEIJAO, MILHO, aVenda, cenario, doBanco, propria, urlDe,
} from './apoio/bancoDeFotosDeMentira.js';

// Cola do Thay B57-28, itens 8, 9 e 10 (Cadastro de fotos): textos de erro, os codigos no banco sem
// produtosMobile/<codigo>.webp na segunda aba, e a lista das abas montada em segundo plano e guardada
// pronta (a tela so le o pronto).

const ator = { uid: 'admin-1', email: 'admin@mobile.test' };
const fonte = (caminho) => fs.readFileSync(new URL(`../src/${caminho}`, import.meta.url), 'utf8');

test('B57-28 8: os dois textos novos; os antigos sairam', async () => {
  const codigo = fonte('application/admin/BancoDeFotos.js');
  assert.equal(codigo.includes('A foto do banco deste código não está no armazenamento.'), false);
  assert.equal(codigo.includes('A foto da loja não está mais no armazenamento.'), false);
  const { fotos, bucket } = await cenario();
  await fotos.atualizacoes({});
  bucket.arquivos.delete('Products/p3/images/1762992000000_undefined');
  await assert.rejects(fotos.trocar({ codigo: FEIJAO, lojaId: 'zg' }, ator), (erro) => erro.message === 'A foto da loja não foi encontrada.' && erro.statusCode === 409);
  // O outro texto ("A foto do banco deste produto não foi encontrada.") nao tem mais caso: sem o
  // arquivo do banco, a troca cria o arquivo (item 9).
});

test('B57-28 9: codigo no banco sem produtosMobile/<codigo>.webp entra na segunda aba com o "Banco" sem foto', async () => {
  const { fotos } = await cenario();
  const resposta = await fotos.atualizacoes({});
  const milho = resposta.itens.find((item) => item.codigo === MILHO);
  assert.deepEqual(milho.banco, { caminho: null, url: null, desde: null, bytes: null, largura: null, altura: null });
  assert.deepEqual(milho.loja, { id: 'gs', nome: 'G&S Atacarejo', aVenda: true });
  // Usam a do banco: o produto da Zero Grau que aponta para o arquivo que falta.
  assert.deepEqual(milho.usam, { produtos: 1, lojas: 1 });
  assert.equal(JSON.stringify(resposta).includes('tk-milho'), false, 'as chaves dos produtos nao vao para a tela');
});

test('B57-28 9: Trocar sem arquivo no banco grava a foto da loja, sem anterior, origem loja, e os docs passam a apontar para ela', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.atualizacoes({});
  const resultado = await fotos.trocar({ codigo: MILHO, lojaId: 'gs' }, ator);
  assert.deepEqual(resultado, { codigo: MILHO, lojaId: 'gs', anterior: null, documentos: 1 });
  const arquivo = bucket.arquivos.get(`produtosMobile/${MILHO}.webp`);
  assert.equal((await sharp(arquivo.conteudo).metadata()).format, 'webp');
  // Chave nova e a do produto que ja apontava para o arquivo (passa a abrir).
  assert.equal(arquivo.tokens.length, 2);
  assert.equal(arquivo.tokens[1], 'tk-milho');
  assert.equal([...bucket.arquivos.keys()].some((nome) => nome.startsWith(`produtosMobile/anteriores/${MILHO}/`)), false);
  const doc = banco.dados('produtosMobile/m2');
  assert.deepEqual(doc.images, [{
    fileName: `${MILHO}.webp`, fileUrl: urlDe(`produtosMobile/${MILHO}.webp`, arquivo.tokens[0]), folderPath: 'produtosMobile', itsFromPlatform: true, quality: 100, reference: `produtosMobile/${MILHO}.webp`,
  }]);
  assert.deepEqual(doc.origemDaFoto, { origem: 'loja', loja: { id: 'gs', nome: 'G&S Atacarejo' }, em: AGORA, por: ator });
  assert.deepEqual(doc.fotoAnterior, { caminho: null, guardadaEm: AGORA, caminhoDoDocAntes: null });
  // O resto do doc nao muda.
  assert.equal(doc.nomeProduto, 'MILHO');
  assert.equal(doc.codbar, MILHO);
  assert.deepEqual((await fotos.atualizacoes({})).itens.map((item) => item.codigo), [FEIJAO]);
});

test('B57-28 9: dois cards do mesmo codigo sem foto no banco: depois da troca, o outro compara com a foto nova', async () => {
  const { fotos, banco, bucket } = await cenario();
  banco.docs.set('estabelecimentos/zg/Products/p7', { name: 'Milho lata', barCode: MILHO, images: [propria('p7', 1763000000000)], ...aVenda });
  bucket.por('Products/p7/images/1763000000000_undefined', await sharp({ create: { width: 640, height: 640, channels: 3, background: '#ee0' } }).png().toBuffer(), ['t-p7']);
  assert.equal((await fotos.atualizacoes({})).itens.filter((item) => item.codigo === MILHO).length, 2);
  await fotos.trocar({ codigo: MILHO, lojaId: 'gs' }, ator);
  const [outro] = (await fotos.atualizacoes({})).itens.filter((item) => item.codigo === MILHO);
  assert.equal(outro.loja.id, 'zg');
  assert.equal(outro.banco.caminho, `produtosMobile/${MILHO}.webp`);
  assert.deepEqual([outro.banco.largura, outro.banco.altura], [800, 800]);
});

test('B57-28 10: a montagem guarda a lista pronta; outra instancia so le, sem varrer, e guarda em memoria', async () => {
  const { fotos, banco, bucket } = await cenario();
  const montada = await fotos.montarLista();
  assert.deepEqual(montada.totais, { fora: 3, atualizacoes: 2 });
  const estado = banco.dados('bancoDeFotosLista/estado');
  assert.equal(estado.geracao, montada.geracao);
  assert.equal(estado.versao, 0);
  assert.deepEqual(estado.partes, { fora: 1, atualizacoes: 1 });
  assert.equal(estado.nomes.zg, 'Zero Grau');
  // Os tokens ficam so no servidor (a regra padrao do Firestore nega o cliente).
  const parteFora = [...banco.docs.entries()].find(([caminho]) => caminho.includes(`/partes/${montada.geracao}_fora_0`))[1];
  assert.ok(JSON.stringify(desempacotar(parteFora)).includes('tk-velho-1'));
  // Itens em JSON com gzip (base64): a quantidade fica aberta.
  assert.equal(parteFora.quantos, 3);
  assert.equal(typeof parteFora.itensGz, 'string');
  const leitora = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  const resposta = await leitora.fora({});
  assert.equal(resposta.total, 3);
  assert.equal(leitora.varreduras, 0);
  await leitora.fora({ busca: 'arroz' });
  await leitora.atualizacoes({});
  assert.equal(leitora.leiturasDaLista, 1, 'as partes sao lidas uma vez por geracao e versao');
  assert.equal(banco.dados('bancoDeFotosLista/trava'), undefined, 'a trava sai no fim');
});

test('B57-28 10: gravacao do Admin muda so o item e sobe a versao; a outra instancia rele', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.montarLista();
  const outra = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  assert.equal((await outra.atualizacoes({})).total, 2);
  await fotos.manter({ codigo: FEIJAO, lojaId: 'zg' }, ator);
  assert.equal(banco.dados('bancoDeFotosLista/estado').versao, 1);
  assert.equal(banco.dados('bancoDeFotosLista/estado').totais.atualizacoes, 1);
  const depois = await outra.atualizacoes({});
  assert.deepEqual(depois.itens.map((item) => item.codigo), [MILHO]);
  assert.deepEqual(depois.totais, { fora: 3, atualizacoes: 1 });
  assert.equal(fotos.varreduras + outra.varreduras, 1);
});

test('B57-28 10: px e KB medidos na primeira abertura do card ficam guardados (a proxima nao baixa)', async () => {
  const { fotos, banco, bucket } = await cenario();
  await fotos.montarLista();
  let baixadas = 0;
  const contar = (alvo) => {
    const original = alvo.file.bind(alvo);
    alvo.file = (nome) => { const arquivo = original(nome); const baixar = arquivo.download; arquivo.download = async () => { baixadas += 1; return baixar(); }; return arquivo; };
  };
  contar(bucket);
  await fotos.atualizacoes({});
  assert.equal(baixadas, 3, 'feijao: banco e loja; milho: so a loja');
  const outra = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  const card = (await outra.atualizacoes({})).itens.find((item) => item.codigo === FEIJAO);
  assert.equal(baixadas, 3);
  assert.deepEqual([card.banco.largura, card.fotoDaLoja.largura], [480, 1000]);
  // A versao nao sobe por causa das medidas.
  assert.equal(banco.dados('bancoDeFotosLista/estado').versao, 0);
  // Na montagem seguinte as medidas do mesmo arquivo continuam.
  await fotos.montarLista();
  await new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA }).atualizacoes({});
  assert.equal(baixadas, 3);
});

test('B57-28 10: uma montagem por vez entre instancias (trava de 10 minutos) e as partes velhas saem', async () => {
  const { fotos, banco, bucket } = await cenario();
  const primeira = await fotos.montarLista();
  banco.docs.set('bancoDeFotosLista/trava', { ate: AGORA.getTime() + 60000, por: 'outra' });
  const outra = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  await assert.rejects(outra.montarLista(), (erro) => erro.code === 'banco_lista_montando' && erro.statusCode === 409);
  banco.docs.set('bancoDeFotosLista/trava', { ate: AGORA.getTime() - 1, por: 'outra' });
  const segunda = await outra.montarLista();
  assert.notEqual(segunda.geracao, primeira.geracao);
  const partes = [...banco.docs.keys()].filter((caminho) => caminho.startsWith('bancoDeFotosLista/estado/partes/'));
  assert.ok(partes.length > 0 && partes.every((caminho) => caminho.includes(segunda.geracao)));
});

// Banco falso grande, no tamanho de producao: ~4.000 cards na segunda aba e ~700 na primeira.
async function bancoGrande() {
  const ean13 = (base) => {
    const d = String(base).padStart(12, '0').split('').map(Number);
    const soma = d.reduce((t, x, i) => t + x * (i % 2 === 0 ? 1 : 3), 0);
    return `${d.join('')}${(10 - (soma % 10)) % 10}`;
  };
  const dados = {};
  for (let l = 0; l < 41; l += 1) dados[`estabelecimentos/l${l}`] = { name: `Loja ${l}` };
  for (let i = 0; i < 4000; i += 1) {
    const codigo = ean13(789100000000 + i);
    dados[`produtosMobile/b${i}`] = { codbar: codigo, nomeProduto: `PRODUTO ${i}`, images: [{ folderPath: 'MobileProdutos/Fresized-400px', fileName: `${codigo}.webp` }] };
    dados[`estabelecimentos/l${i % 41}/Products/t${i}`] = { name: `Produto ${i}`, barCode: codigo, images: [propria(`t${i}`, 1760000000000 + i)], ...aVenda };
    dados[`estabelecimentos/l${(i + 1) % 41}/Products/u${i}`] = { name: `Produto ${i}`, barCode: codigo, images: [doBanco(codigo, `k${i}`)], ...aVenda };
  }
  for (let i = 0; i < 700; i += 1) {
    const codigo = ean13(789200000000 + i);
    dados[`estabelecimentos/l${i % 41}/Products/f${i}`] = { name: `Fora ${i}`, barCode: codigo, images: [propria(`f${i}`, 1750000000000 + i)], ...aVenda };
  }
  return new FirestoreEmMemoria(dados);
}

test('B57-28 10: com o banco falso grande, a tela abre lendo o pronto (medido) e as partes respeitam o limite', async (t) => {
  const banco = await bancoGrande();
  const bucket = new BucketEmMemoria();
  const montadora = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  const montada = await montadora.montarLista();
  assert.deepEqual(montada.totais, { fora: 700, atualizacoes: 4000 });
  assert.deepEqual(montada.partes, { fora: Math.ceil(700 / ITENS_POR_PARTE), atualizacoes: Math.ceil(4000 / ITENS_POR_PARTE) });
  // Cada parte fica bem abaixo de 1 MiB (o limite do documento do Firestore).
  const maior = Math.max(...[...banco.docs.entries()].filter(([caminho]) => caminho.includes('/partes/')).map(([, dados]) => Buffer.byteLength(JSON.stringify(dados))));
  assert.ok(maior < 600 * 1024, `${maior} bytes`);
  const tela = new BancoDeFotos({ firestore: banco, bucket, agora: () => AGORA });
  let inicio = performance.now();
  const fora = await tela.fora({});
  const abrirFora = performance.now() - inicio;
  inicio = performance.now();
  const trocas = await tela.atualizacoes({ lojaId: 'l3', venda: 1 });
  const abrirTrocas = performance.now() - inicio;
  t.diagnostic(`montagem ${montada.ms} ms; abrir aba 1 (le estado e partes) ${abrirFora.toFixed(0)} ms; aba 2 filtrada ${abrirTrocas.toFixed(0)} ms; maior parte ${maior} bytes`);
  assert.equal(fora.itens.length, 48);
  assert.equal(fora.codigos.length, 700);
  assert.ok(trocas.total > 0);
  assert.equal(tela.varreduras, 0);
  assert.ok(abrirFora < 5000 && abrirTrocas < 5000);
});

test('B57-28 10: rota manual do Admin e rota interna da agenda (token OIDC); sem configuracao, a interna nao existe', async () => {
  const { fotos } = await cenario();
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.auth = request.headers['x-uid'] ? { uid: request.headers['x-uid'] } : undefined; next(); });
  const { requirePlatformAdmin } = createPlatformAdminGuard({ platformAdminRepository: { isPlatformAdmin: async (uid) => uid === 'admin-1' } });
  app.use('/interno', createInternoRoutes({ bancoDeFotos: fotos, conferirAgenda: async (token) => token === 'bom' }));
  app.use('/semagenda', createInternoRoutes({ bancoDeFotos: fotos, conferirAgenda: null }));
  app.use('/api/admin', requirePlatformAdmin, createAdminRoutes({ bancoDeFotos: fotos }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const chamar = async (caminho, cabecalhos = {}) => {
    const resposta = await fetch(`http://127.0.0.1:${servidor.address().port}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cabecalhos }, body: '{}' });
    return { status: resposta.status, corpo: await resposta.json().catch(() => null) };
  };
  try {
    assert.equal((await chamar('/semagenda/banco-de-fotos/montar', { authorization: 'Bearer bom' })).status, 404);
    assert.equal((await chamar('/interno/banco-de-fotos/montar')).status, 403);
    assert.equal((await chamar('/interno/banco-de-fotos/montar', { authorization: 'Bearer ruim' })).status, 403);
    const agenda = await chamar('/interno/banco-de-fotos/montar', { authorization: 'Bearer bom' });
    assert.equal(agenda.status, 200);
    assert.deepEqual(agenda.corpo.data.totais, { fora: 3, atualizacoes: 2 });
    assert.equal((await chamar('/api/admin/banco-de-fotos/montar', { 'x-uid': 'lojista' })).status, 403);
    const admin = await chamar('/api/admin/banco-de-fotos/montar', { 'x-uid': 'admin-1' });
    assert.equal(admin.status, 200);
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
});

test('B57-28 10: conferencia do token da agenda (emissor, publico, conta, e-mail verificado, validade)', async () => {
  const AGORA_MS = Date.parse('2026-11-29T03:00:00Z');
  const bom = { iss: 'https://accounts.google.com', aud: 'https://core.exemplo.test', email: 'agenda@demo.iam.gserviceaccount.com', email_verified: 'true', exp: String(AGORA_MS / 1000 + 600) };
  const pedidos = [];
  const comResposta = (dados, ok = true) => async (url, opcoes) => { pedidos.push([url, opcoes]); return { ok, json: async () => dados }; };
  const conferir = (dados, ok) => criarConferenciaDaAgenda({ conta: bom.email, publico: bom.aud, buscar: comResposta(dados, ok), agora: () => AGORA_MS });
  assert.equal(criarConferenciaDaAgenda({ conta: '', publico: bom.aud }), null);
  assert.equal(await conferir(bom)('t'), true);
  // O token vai no corpo, nunca na URL.
  assert.equal(pedidos[0][0], 'https://oauth2.googleapis.com/tokeninfo');
  assert.equal(pedidos[0][1].method, 'POST');
  assert.equal(await conferir(bom)(''), false);
  assert.equal(await conferir(bom, false)('t'), false);
  assert.equal(await conferir({ ...bom, aud: 'outro' })('t'), false);
  assert.equal(await conferir({ ...bom, email: 'outra@demo.iam.gserviceaccount.com' })('t'), false);
  assert.equal(await conferir({ ...bom, email_verified: 'false' })('t'), false);
  assert.equal(await conferir({ ...bom, iss: 'https://outro.test' })('t'), false);
  assert.equal(await conferir({ ...bom, exp: String(AGORA_MS / 1000 - 1) })('t'), false);
});
