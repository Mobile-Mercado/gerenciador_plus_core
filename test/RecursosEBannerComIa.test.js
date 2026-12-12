import assert from 'node:assert/strict';
import test from 'node:test';
import { RECURSOS, RecursosDaLoja, primeiroDoMesSeguinte, situacaoDoRecurso } from '../src/application/loja/RecursosDaLoja.js';
import { BannerComIa, PRECO_DA_GERACAO, areaDoBanner, layoutComLogo, pedidoDoBanner, precoDoProdutoNoApp, temConteudoFora } from '../src/application/loja/BannerComIa.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Recursos contratados e banners com IA (Thay, 03/12).
const AGORA = new Date('2026-12-03T15:00:00Z');

test('recursos: lista com "em breve"; preco padrao R$ 1,00', async () => {
  assert.deepEqual(RECURSOS.filter((r) => r.emBreve).map((r) => r.id), ['listaDeCompras', 'notificacoesClientes', 'relatorioParaClientes']);
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1' } });
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  const precos = await recursos.precos();
  assert.ok(Object.values(precos).every((preco) => preco === 1));
});

test('situacao: bonus vale ate o dia e volta a cobrar no dia seguinte; virada; livre; em breve', () => {
  const popup = RECURSOS.find((r) => r.id === 'popup');
  assert.equal(situacaoDoRecurso(popup, { bonusAte: '2027-03-02T12:00:00Z' }, { agora: AGORA }).situacao, 'bonus');
  const vencido = situacaoDoRecurso(popup, { bonusAte: '2026-12-01T12:00:00Z' }, { agora: AGORA });
  assert.equal(vencido.situacao, 'contratado');
  assert.equal(vencido.cobrancaDesde, '2026-12-02T00:00:00.000Z');
  assert.equal(situacaoDoRecurso(popup, null, { usaHoje: true, agora: AGORA }).virada, true);
  assert.equal(situacaoDoRecurso(popup, null, { agora: AGORA }).situacao, 'livre');
  assert.equal(situacaoDoRecurso(popup, { situacao: 'desligado', bonusAte: '2027-03-02T12:00:00Z' }, { agora: AGORA }).ligado, false);
  assert.equal(situacaoDoRecurso(RECURSOS.find((r) => r.emBreve), null, { agora: AGORA }).situacao, 'emBreve');
  assert.equal(primeiroDoMesSeguinte(AGORA).toISOString(), '2027-01-01T00:00:00.000Z');
});

test('contratar liga na hora com cobranca no mes seguinte; agenda grava scheduling.contracted; em breve recusa', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1' } });
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  await assert.rejects(recursos.exigir('l1', 'popup'), (falha) => falha.statusCode === 409);
  const popup = await recursos.contratar('l1', 'popup', { email: 'dono@loja' });
  assert.equal(popup.situacao, 'contratado');
  assert.equal(popup.cobrancaDesde, '2027-01-01T00:00:00.000Z');
  await recursos.exigir('l1', 'popup');
  await recursos.contratar('l1', 'agendamento');
  const loja = (await banco.collection('estabelecimentos').doc('l1').get()).data();
  assert.equal(loja.scheduling.contracted, true);
  await assert.rejects(recursos.contratar('l1', 'listaDeCompras'), (falha) => falha.statusCode === 409);
});

test('Admin: bonus ate 02/03/2027, desligar e virada, com historico so no Admin', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1' } });
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  const bonus = await recursos.alterarNoAdmin('l1', 'cupons', { bonusAte: '2027-03-02' }, { email: 'thay@mobile' });
  assert.equal(bonus.situacao, 'bonus');
  assert.equal(bonus.historico[0].acao, 'bônus grátis até 2027-03-02');
  const daLoja = (await recursos.listar('l1')).find((r) => r.id === 'cupons');
  assert.equal(daLoja.historico, undefined, 'a loja nao ve o historico');
  const desligado = await recursos.alterarNoAdmin('l1', 'cupons', { ligado: false });
  assert.equal(desligado.ligado, false);
  const virada = await recursos.alterarNoAdmin('l1', 'popup', { virada: 'contratado' });
  assert.equal(virada.situacao, 'contratado');
  await assert.rejects(recursos.salvarPrecos({ popup: -1 }), (falha) => falha.statusCode === 400);
  assert.equal((await recursos.salvarPrecos({ popup: 29.9 })).popup, 29.9);
});

// Thay, 03/12: Notificacoes para clientes continua "em breve", mas o Admin libera antes so na Zero Grau,
// com bonus ate 31/03/2027. Falha com o codigo de antes: o Admin recebia recurso_em_breve.
test('em breve: o Admin libera antes so numa loja, com bonus; o lojista continua sem contratar', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/zg': { name: 'ZG' }, 'estabelecimentos/outra': { name: 'Outra' } });
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  const liberado = await recursos.alterarNoAdmin('zg', 'notificacoesClientes', { bonusAte: '2027-03-31' }, { email: 'thay@mobile' });
  assert.equal(liberado.situacao, 'bonus');
  assert.equal(liberado.bonusAte, '2027-03-31T12:00:00.000Z');
  await recursos.exigir('zg', 'notificacoesClientes');
  const gravado = (await banco.collection('estabelecimentos').doc('zg').get()).data().recursos.notificacoesClientes;
  assert.equal(gravado.liberadoAntes, true);
  assert.equal(gravado.situacao, 'contratado');
  assert.equal(gravado.historico[0].acao, 'bônus grátis até 2027-03-31');
  // Outra loja: continua em breve e o lojista nao contrata.
  assert.equal((await recursos.listar('outra')).find((r) => r.id === 'notificacoesClientes').situacao, 'emBreve');
  await assert.rejects(recursos.exigir('outra', 'notificacoesClientes'), (falha) => falha.code === 'recurso_nao_contratado');
  await assert.rejects(recursos.contratar('zg', 'notificacoesClientes'), (falha) => falha.code === 'recurso_em_breve');
  // Em breve sem liberacao antes (Lista de compras): o Admin continua recusado.
  await assert.rejects(recursos.alterarNoAdmin('zg', 'listaDeCompras', { ligado: true }), (falha) => falha.code === 'recurso_em_breve');
  // Desligar no Admin: volta a nao valer na loja.
  assert.equal((await recursos.alterarNoAdmin('zg', 'notificacoesClientes', { ligado: false })).ligado, false);
  await assert.rejects(recursos.exigir('zg', 'notificacoesClientes'), (falha) => falha.code === 'recurso_nao_contratado');
});

test('banner com IA: precos 1/2/3, pedido com o preco do cadastro e sem inventar texto', () => {
  assert.deepEqual(PRECO_DA_GERACAO, { low: 1, medium: 2, high: 3 });
  assert.equal(precoDoProdutoNoApp({ currentPrice: 9.9, promotionalPrice: 7.5 }, AGORA.getTime()), 7.5);
  const criar = pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto: { nome: 'Creme de Leite 200 g', preco: 2.69 }, comLogo: true });
  assert.match(criar, /"R\$ 2,69"/);
  assert.match(criar, /logo da loja/);
  assert.match(pedidoDoBanner({ modo: 'ajustar', tipo: 'principal' }), /Não invente nem altere nenhum texto/);
  assert.match(pedidoDoBanner({ modo: 'completar', tipo: 'principal' }), /Complete apenas o fundo/);
  // Revisao de 03/12: sem pedir fundo livre (virava faixa branca), fundo ate as bordas, posicao do produto.
  const principal = pedidoDoBanner({ modo: 'ajustar', tipo: 'principal' });
  assert.doesNotMatch(principal, /fundo livre/);
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal' }), /continua até todas as bordas/);
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto: { nome: 'Café', preco: 18.9 }, posicao: 'direita' }), /produto à direita do banner/);
  assert.match(pedidoDoBanner({ modo: 'ajustar', tipo: 'principal', direcao: 'Layout desta opção: X.' }), /Layout desta opção: X\./);
});

test('banner com IA: gera 3 opcoes, grava na galeria e lanca o uso do mes (custo so para o Admin)', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1' } });
  const salvos = [];
  const bucket = { name: 'b', file: (caminho) => ({ save: async () => { salvos.push(caminho); } }) };
  const corpos = [];
  const fetcher = async (url, opcoes) => {
    corpos.push(JSON.parse(opcoes.body));
    return { ok: true, json: async () => ({ data: [1, 2, 3].map(() => ({ b64_json: Buffer.from('png').toString('base64') })), usage: { output_tokens: 1000 } }) };
  };
  const sharp = () => {
    const cadeia = { resize: () => cadeia, png: () => cadeia, jpeg: () => cadeia, composite: () => cadeia, greyscale: () => cadeia, raw: () => cadeia, toBuffer: async (o) => (o?.resolveWithObject ? { data: Buffer.alloc(16), info: { width: 4, height: 4, channels: 1 } } : Buffer.from('jpg')) };
    return cadeia;
  };
  const ia = new BannerComIa({ apiKey: 'k', firestore: banco, bucket, fetcher, sharp, serverTimestamp: () => AGORA });
  const resultado = await ia.gerar('l1', { modo: 'criar', tipo: 'principal', qualidade: 'medium', tema: 'semana do hortifrúti' }, { email: 'dono@loja', nome: 'Dono' });
  assert.equal(resultado.opcoes.length, 3);
  assert.equal(resultado.valor, 2);
  // Revisao de 03/12: uma chamada por opcao, cada uma com a sua direcao.
  assert.equal(corpos.length, 3);
  assert.ok(corpos.every((corpo) => corpo.n === 1));
  assert.equal(new Set(corpos.map((corpo) => corpo.prompt)).size, 3);
  assert.equal(salvos.length, 3);
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  const daLoja = await recursos.usoDoMes('l1');
  assert.equal(daLoja.total, 2);
  assert.equal(daLoja.itens[0].custoUsd, undefined);
  assert.ok('custoUsd' in (await recursos.usoDoMes('l1', { paraAdmin: true })).itens[0]);
  await assert.rejects(ia.gerar('l1', { modo: 'criar', qualidade: 'low' }), (falha) => falha.code === 'banner_ia_sem_base');
  // So a descricao, sem epoca: vale.
  assert.equal((await ia.gerar('l1', { modo: 'criar', qualidade: 'low', detalhes: 'fundo verde, frete grátis' })).opcoes.length, 3);
});

// Mockup aprovado em 03/12: lugar da logo, referencia e "melhorar".
test('banner com IA: lugar da logo, produto empurrado pela logo, sem logo e referencia', () => {
  const produto = { nome: 'Café', preco: 18.9 };
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal', comLogo: true, logo: 'grandeCentro' }), /80% da altura do banner, no centro do banner, centralizada na horizontal e na vertical/);
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal', comLogo: true, logo: 'cantoEsquerdo' }), /canto superior esquerdo, com metade da altura/);
  // Logo grande a esquerda leva o produto para a direita, e vice-versa.
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto, comLogo: true, logo: 'grandeEsquerda', posicao: 'esquerda' }), /produto à direita do banner/);
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto, comLogo: true, logo: 'grandeDireita', posicao: 'direita' }), /produto à esquerda do banner/);
  // Logo no canto do mesmo lado: o produto fica ao lado dela.
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto, comLogo: true, logo: 'cantoDireito', posicao: 'direita' }), /à direita do banner, ao lado da logo/);
  assert.throws(() => layoutComLogo({ logo: 'grandeCentro', comProduto: true }), (falha) => falha.code === 'banner_ia_logo_produto');
  const semLogo = pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal', comLogo: false, logo: 'sem' });
  assert.match(semLogo, /Não coloque logo/);
  const comReferencia = pedidoDoBanner({ modo: 'criar', tipo: 'principal', produto, comLogo: true, comReferencia: true });
  assert.match(comReferencia, /nesta ordem: a logo da loja, a foto do produto, uma referência de estilo/);
  assert.match(comReferencia, /Não copie textos, logos, marcas nem produtos da referência/);
  assert.match(pedidoDoBanner({ modo: 'melhorar', tipo: 'principal' }), /Melhore este banner/);
  // Popup: a logo so num canto, sem as medidas do Principal.
  const popup = pedidoDoBanner({ modo: 'criar', tipo: 'popup', tema: 'Natal', comLogo: true, logo: 'cantoDireito' });
  assert.match(popup, /logo da loja no canto superior direito do banner\./);
  assert.doesNotMatch(popup, /metade da altura/);
});

test('banner com IA: sem logo nao baixa a logo; referencia vai junto; melhorar usa a imagem do banner', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1', chatProfileImageUrl: 'https://x/logo.png' } });
  const bucket = { name: 'b', file: () => ({ save: async () => {} }) };
  const baixados = [];
  const enviadas = [];
  const fetcher = async (url, opcoes) => {
    if (!opcoes) { baixados.push(url); return { ok: true, arrayBuffer: async () => new TextEncoder().encode('img').buffer }; }
    if (opcoes.body instanceof FormData) enviadas.push(opcoes.body.getAll('image[]').length);
    return { ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('png').toString('base64') }], usage: { output_tokens: 10 } }) };
  };
  const sharp = () => {
    const cadeia = { resize: () => cadeia, png: () => cadeia, jpeg: () => cadeia, composite: () => cadeia, greyscale: () => cadeia, raw: () => cadeia, toBuffer: async (o) => (o?.resolveWithObject ? { data: Buffer.alloc(16), info: { width: 4, height: 4, channels: 1 } } : Buffer.from('jpg')) };
    return cadeia;
  };
  const ia = new BannerComIa({ apiKey: 'k', firestore: banco, bucket, fetcher, sharp, serverTimestamp: () => AGORA });
  await ia.gerar('l1', { modo: 'criar', qualidade: 'low', tema: 'Natal', logo: 'sem' });
  assert.deepEqual(baixados, []);
  await ia.gerar('l1', { modo: 'criar', qualidade: 'low', tema: 'Natal', logo: 'cantoDireito', referenciaBase64: Buffer.from('ref').toString('base64') });
  assert.deepEqual(baixados, ['https://x/logo.png']);
  assert.deepEqual(enviadas.slice(-3), [2, 2, 2]);
  await ia.gerar('l1', { modo: 'melhorar', tipo: 'principal', qualidade: 'low', imagemUrl: 'https://x/banner.jpg' });
  assert.equal(baixados.at(-1), 'https://x/banner.jpg');
  await assert.rejects(ia.gerar('l1', { modo: 'melhorar', qualidade: 'low' }), (falha) => falha.code === 'banner_ia_sem_imagem');
  await assert.rejects(ia.gerar('l1', { modo: 'criar', qualidade: 'low', produtoId: 'p1', logo: 'grandeCentro' }), (falha) => falha.code === 'banner_ia_logo_produto');
  await assert.rejects(ia.gerar('l1', { modo: 'criar', qualidade: 'low', tema: 'x', logo: 'meio' }), (falha) => falha.code === 'banner_ia_logo');
  await assert.rejects(ia.gerar('l1', { modo: 'criar', tipo: 'popup', qualidade: 'low', tema: 'x', logo: 'grandeEsquerda' }), (falha) => falha.code === 'banner_ia_logo');
});

test('banner com IA: com a logo para fundo escuro, as duas versoes vao para a IA', async () => {
  const comEscura = pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal', comLogo: true, comLogoEscura: true, comReferencia: true });
  assert.match(comEscura, /nesta ordem: a logo da loja, a logo da loja para fundo escuro, uma referência de estilo/);
  assert.match(comEscura, /use a versão para fundo escuro se o fundo atrás da logo for escuro/);
  assert.doesNotMatch(pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal', comLogo: true }), /fundo escuro/);
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1', chatProfileImageUrl: 'https://x/logo.png', logoFundoEscuroUrl: 'https://x/escura.png' } });
  const baixados = [];
  const enviadas = [];
  const fetcher = async (url, opcoes) => {
    if (!opcoes) { baixados.push(url); return { ok: true, arrayBuffer: async () => new TextEncoder().encode('img').buffer }; }
    if (opcoes.body instanceof FormData) enviadas.push(opcoes.body.getAll('image[]').length);
    return { ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('png').toString('base64') }], usage: { output_tokens: 10 } }) };
  };
  const sharp = () => { const cadeia = { resize: () => cadeia, png: () => cadeia, jpeg: () => cadeia, composite: () => cadeia, greyscale: () => cadeia, raw: () => cadeia, toBuffer: async (o) => (o?.resolveWithObject ? { data: Buffer.alloc(16), info: { width: 4, height: 4, channels: 1 } } : Buffer.from('jpg')) }; return cadeia; };
  const ia = new BannerComIa({ apiKey: 'k', firestore: banco, bucket: { name: 'b', file: () => ({ save: async () => {} }) }, fetcher, sharp, serverTimestamp: () => AGORA });
  await ia.gerar('l1', { modo: 'criar', qualidade: 'low', tema: 'Natal' });
  assert.deepEqual(baixados, ['https://x/logo.png', 'https://x/escura.png']);
  assert.deepEqual(enviadas, [2, 2, 2]);
  // "Sem logo": nenhuma das duas vai.
  baixados.length = 0;
  await ia.gerar('l1', { modo: 'criar', qualidade: 'low', tema: 'Natal', logo: 'sem' });
  assert.deepEqual(baixados, []);
});

test('logo para fundo escuro: tipo de imagem proprio, no campo logoFundoEscuroUrl, sem mexer na logo de hoje', async () => {
  const { TIPOS_DE_IMAGEM, ImagensDaLoja } = await import('../src/application/cadastro/ImagensDaLoja.js');
  assert.deepEqual(TIPOS_DE_IMAGEM.logoEscura, { campo: 'logoFundoEscuroUrl', largura: 512, altura: 512 });
  assert.equal(TIPOS_DE_IMAGEM.logo.campo, 'chatProfileImageUrl');
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/l1': { name: 'L1', chatProfileImageUrl: 'https://x/logo.png' } });
  const imagens = new ImagensDaLoja({ firestore: banco, bucket: { name: 'b', file: () => ({ save: async () => {} }) }, converter: async () => Buffer.from('webp'), agora: () => 1 });
  const { campo } = await imagens.trocar('l1', 'logoEscura', Buffer.from('png'));
  assert.equal(campo, 'logoFundoEscuroUrl');
  const loja = banco.dados('estabelecimentos/l1');
  assert.match(loja.logoFundoEscuroUrl, /logoEscura_1\.webp/);
  assert.equal(loja.chatProfileImageUrl, 'https://x/logo.png');
});

// Thay, 03/12: a IA nunca entrega banner cortado. A IA recebe a area do banner e o Core so recorta quando
// nada foi desenhado fora dela; senao, a imagem entra inteira. Falha com o codigo de antes: o Core recortava
// 30% da altura do Principal (17% do popup) sem olhar o que havia ali.
test('banner com IA: area do banner, faixas cinza no ajustar e no melhorar, e nada desenhado fora', () => {
  assert.deepEqual(areaDoBanner('principal'), { largura: 1536, altura: 1024, x: 0, y: 157, w: 1536, h: 711 });
  assert.deepEqual(areaDoBanner('popup'), { largura: 1024, altura: 1536, x: 0, y: 128, w: 1024, h: 1280 });
  assert.match(pedidoDoBanner({ modo: 'criar', tipo: 'principal', tema: 'Natal' }), /de 157 px a 868 px de altura/);
  assert.match(pedidoDoBanner({ modo: 'melhorar', tipo: 'principal' }), /faixas cinza lisas ficam fora do banner/);
  assert.match(pedidoDoBanner({ modo: 'melhorar', tipo: 'principal' }), /redesenhe inteiro e menor, dentro da área/);
  assert.match(pedidoDoBanner({ modo: 'ajustar', tipo: 'popup' }), /faixas cinza lisas/);
  // Leitura em tons de cinza: 64 x 64, area de 16 a 48 de altura.
  const area = { largura: 64, altura: 64, x: 0, y: 16, w: 64, h: 32 };
  const imagem = (desenhar) => {
    const data = Buffer.alloc(64 * 64, 128);
    desenhar((x, y, v) => { data[y * 64 + x] = v; });
    return { data, info: { width: 64, height: 64, channels: 1 } };
  };
  const listras = (y0, y1) => (pintar) => { for (let y = y0; y < y1; y += 1) for (let x = 0; x < 64; x += 1) pintar(x, y, (x + y) % 2 ? 255 : 0); };
  assert.equal(temConteudoFora(imagem(listras(20, 40)), area), false);
  assert.equal(temConteudoFora(imagem(listras(2, 12)), area), true);
  assert.equal(temConteudoFora(imagem(listras(50, 60)), area), true);
  // Borda da area (fora contra dentro) nao conta como desenho.
  assert.equal(temConteudoFora(imagem((pintar) => { for (let y = 16; y < 48; y += 1) for (let x = 0; x < 64; x += 1) pintar(x, y, 255); }), area), false);
  // Sem leitura, nao arrisca o recorte.
  assert.equal(temConteudoFora({}, area), true);
});

test('Solucoes e receitas: lojas com cada recurso ligado e a chave do Agendamento de cada loja', async () => {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/l1': { name: 'Loja B', scheduling: { contracted: true, enabled: true } },
    'estabelecimentos/l2': { fantasyName: 'Loja A', recursos: { cupons: { situacao: 'contratado' } } },
    'estabelecimentos/l3': { name: 'Loja C', recursos: { agendamento: { situacao: 'desligado' } }, scheduling: { contracted: false } },
  });
  const recursos = new RecursosDaLoja({ firestore: banco, agora: () => AGORA });
  const uso = await recursos.usoEmTodasAsLojas();
  assert.equal(uso.lojasLidas, 3);
  assert.equal(uso.lojas.agendamento, 1);
  assert.equal(uso.lojas.cupons, 1);
  assert.equal(uso.lojas.listaDeCompras, 0);
  assert.deepEqual(uso.agendamento.map((loja) => [loja.nome, loja.contratado, loja.ligadoPelaLoja]), [['Loja A', false, false], ['Loja B', true, true], ['Loja C', false, false]]);
});
