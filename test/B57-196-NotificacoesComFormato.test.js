import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';
import { PublicoDasNotificacoes } from '../src/application/loja/PublicoDasNotificacoes.js';
import {
  EnvioDasNotificacoes, mensagemDoFcm, mensagemNova, separarTokens, validarFormato, validarNotificacao,
} from '../src/application/loja/EnvioDasNotificacoes.js';
import { MidiaDasNotificacoes } from '../src/application/loja/MidiaDasNotificacoes.js';
import {
  cafDePcm16, duracaoDoMp3, lerWav, prepararSom,
} from '../src/domain/notificacoes/audioDaNotificacao.js';
import { createNotificacoesDaLojaRoutes } from '../src/http/routes/notificacoesDaLojaRoutes.js';
import { errorHandler } from '../src/http/middlewares/errorHandler.js';

// Cola B57-196b (12/12): notificações com formato (A Simples, B Com foto, C Com botões, D Completa), em
// dois envios: o app antigo recebe exatamente a mensagem de hoje; o app 1.0.45 (notificacao: 2 no token)
// recebe a mensagem nova. Foto e som da loja pelo Core. Falham com o código de antes (as funções novas e
// o caso de uso de mídia não existiam).

const LOJA = 'marca';
const FOTO = `https://firebasestorage.googleapis.com/v0/b/balde/o/${encodeURIComponent(`appMobile/companyImages/${LOJA}/notificacoes/foto_1.jpg`)}?alt=media&token=t`;
const SOM = { nome: 'notificacao_1734000000000', arquivo: 'sininho.mp3', android: 'https://exemplo/som.mp3', ios: 'https://exemplo/som.caf' };

function montar({ tokens = {}, som = null, produto = true } = {}) {
  const docs = {
    [`estabelecimentos/${LOJA}`]: { whitelabelId: 'br.com.zero.grau', ...(som ? { somDaNotificacao: som } : {}) },
    ...(produto ? { [`estabelecimentos/${LOJA}/Products/p1`]: { name: 'Arroz' } } : {}),
    ...Object.fromEntries(Object.entries(tokens).map(([id, dados]) => [`FcmTokens/${id}`, { marca: 'br.com.zero.grau', ...dados }])),
  };
  const banco = new FirestoreEmMemoria(docs);
  const enviadas = [];
  const push = { async enviar(mensagem) { enviadas.push(mensagem); return { successCount: mensagem.tokens.length, failures: [] }; } };
  const servico = new EnvioDasNotificacoes({ firestore: banco, publico: new PublicoDasNotificacoes({ firestore: banco }), push, serverTimestamp: () => 'agora' });
  return { banco, servico, enviadas };
}
const conta = { uid: 'u1', userDocument: { nome: 'Thayronne Matos', email: 'thay@exemplo.com' } };
const base = { envioId: 'envio-0001', tipo: 'promocao', titulo: 'Oferta de hoje', texto: 'Arroz com desconto só hoje.', publico: { tipo: 'todos' } };

// A mensagem de hoje, escrita à mão (EnvioDasNotificacoes.js @ f352976, linhas 69-84).
const MENSAGEM_DE_HOJE = (tokens) => ({
  tokens,
  data: { kind: 'promocao', tipo: 'promocao', envioId: 'envio-0001', lojaId: LOJA, destino: 'inicio', destinoId: '' },
  notification: { title: 'Oferta de hoje', body: 'Arroz com desconto só hoje.' },
  android: {
    notification: {
      tag: 'envio-0001', notificationCount: 1, title: 'Oferta de hoje', body: 'Arroz com desconto só hoje.', color: '#0B0CF2',
      channelId: 'pedidos_sem_som', defaultSound: false, priority: 'max', visibility: 'public',
    },
    data: { kind: 'promocao', tipo: 'promocao', envioId: 'envio-0001', lojaId: LOJA, destino: 'inicio', destinoId: '' },
  },
  apns: { payload: { aps: {} } },
});

test('B57-196b: app antigo recebe exatamente a mensagem de hoje, em qualquer formato', async () => {
  for (const formato of [undefined, 'A', 'B', 'C', 'D']) {
    const { servico, enviadas } = montar({ tokens: { a: { clientID: 'c1', token: 'tok-1' }, b: { clientID: 'c2', token: 'tok-2', notificacao: 1 } } });
    const entrada = { ...base, ...(formato ? { formato } : {}), ...(formato === 'B' || formato === 'D' ? { imagem: FOTO } : {}) };
    await servico.enviar(LOJA, entrada, { conta });
    assert.equal(enviadas.length, 1, String(formato));
    assert.deepEqual(enviadas[0], MENSAGEM_DE_HOJE(['tok-1', 'tok-2']), String(formato));
  }
  // A mesma função de antes, sem mudança.
  assert.deepEqual(mensagemDoFcm(['t'], { ...validarNotificacao(base), lojaId: LOJA, destino: 'inicio', destinoId: '', formato: 'D', imagem: FOTO, botoes: ['ver'] }), MENSAGEM_DE_HOJE(['t']));
});

test('B57-196b, decisão 8: cada aparelho recebe um envio só, nunca os dois', async () => {
  const { servico, enviadas } = montar({
    som: SOM,
    tokens: {
      a: { clientID: 'c1', token: 'tok-1' },
      b: { clientID: 'c2', token: 'tok-2', notificacao: 2 },
      b2: { clientID: 'c2', token: 'tok-2' }, // o mesmo aparelho em outro documento, sem o campo
      c: { clientID: 'c3', token: 'tok-3', notificacao: 3 },
      d: { clientID: 'c4', token: 'tok-4', notificacao: '2' },
    },
  });
  const resultado = await servico.enviar(LOJA, { ...base, formato: 'C', destino: 'produto', destinoId: 'p1', botoes: ['ver', 'adicionar'] }, { conta });
  const antigos = enviadas.filter((m) => m.notification).flatMap((m) => m.tokens);
  const novos = enviadas.filter((m) => !m.notification).flatMap((m) => m.tokens);
  assert.deepEqual(antigos, ['tok-1']);
  assert.deepEqual(novos.sort(), ['tok-2', 'tok-3', 'tok-4']);
  assert.equal(antigos.filter((t) => novos.includes(t)).length, 0);
  assert.equal(resultado.aparelhos, 4);
  assert.equal(resultado.entregues, 4);
  assert.deepEqual(separarTokens([{ token: 'x', notificacao: 2 }, { token: 'x' }, { token: 'y' }]), { antigos: ['y'], novos: ['x'] });
});

test('B57-196b: mensagem nova no Android só com dados e prioridade alta; no iPhone alerta, botões, som e foto', () => {
  const notificacao = { ...validarNotificacao(base), lojaId: LOJA, destino: 'produto', destinoId: 'p1', formato: 'D', imagem: FOTO, botoes: ['ver', 'adicionar'] };
  const m = mensagemNova(['t'], notificacao, SOM);
  assert.equal(m.notification, undefined);
  assert.equal(m.android.priority, 'high');
  assert.equal(m.android.notification, undefined);
  assert.deepEqual(m.data, {
    kind: 'promocao', tipo: 'promocao', envioId: 'envio-0001', lojaId: LOJA, destino: 'produto', destinoId: 'p1',
    formato: 'D', titulo: 'Oferta de hoje', texto: 'Arroz com desconto só hoje.', imagem: FOTO, botoes: 'ver,adicionar',
    som: SOM.nome, somUrl: SOM.android,
  });
  assert.ok(Object.values(m.data).every((v) => typeof v === 'string'));
  assert.deepEqual(m.apns.payload.aps, {
    alert: { title: 'Oferta de hoje', body: 'Arroz com desconto só hoje.' }, category: 'promo_ver_adicionar', sound: `${SOM.nome}.caf`, 'mutable-content': 1,
  });
  assert.deepEqual(m.apns.fcmOptions, { imageUrl: FOTO });
  assert.equal(JSON.stringify(m).includes('click_action'), false);
  assert.equal(JSON.stringify(m).includes('pedidos_'), false); // canal de pedido nunca
  // Sem som salvo: nada de som; formato A sem foto nem botões.
  const a = mensagemNova(['t'], { ...validarNotificacao(base), lojaId: LOJA, formato: 'A', imagem: '', botoes: [] }, null);
  assert.deepEqual(a.apns.payload.aps, { alert: { title: 'Oferta de hoje', body: 'Arroz com desconto só hoje.' } });
  assert.equal(a.data.som, '');
  assert.equal(a.data.somUrl, '');
  assert.equal(a.apns.fcmOptions, undefined);
  assert.equal(mensagemNova(['t'], { ...validarNotificacao(base), lojaId: LOJA, formato: 'C', imagem: '', botoes: ['ver'] }).apns.payload.aps.category, 'promo_ver');
});

test('B57-196c, item 2: no Android, Simples e Com foto vão com bloco de notificação no canal de promoção; Com botões e Completa, só dados', () => {
  const comum = { ...validarNotificacao(base), lojaId: LOJA, destino: 'produto', destinoId: 'p1' };
  // A, sem som salvo: canal de promoção sem som, prioridade alta, sem foto.
  const a = mensagemNova(['t'], { ...comum, formato: 'A', imagem: '', botoes: [] }, null);
  assert.deepEqual(a.android.notification, {
    tag: 'envio-0001', title: 'Oferta de hoje', body: 'Arroz com desconto só hoje.', color: '#0B0CF2',
    channelId: 'promocoes_sem_som', priority: 'high', visibility: 'public',
  });
  assert.equal(a.android.priority, 'high');
  // B, com som salvo: canal do som da loja e a foto.
  const b = mensagemNova(['t'], { ...comum, formato: 'B', imagem: FOTO, botoes: [] }, SOM);
  assert.equal(b.android.notification.channelId, `promocoes_som_${SOM.nome}`);
  assert.equal(b.android.notification.imageUrl, FOTO);
  assert.equal(b.android.notification.sound, undefined); // o som vem do canal
  assert.equal(b.data.formato, 'B');
  // Nenhum canal de pedido, nunca.
  for (const m of [a, b]) assert.equal(/pedidos_/.test(JSON.stringify(m)), false);
  // C e D: só dados.
  for (const [formato, imagem] of [['C', ''], ['D', FOTO]]) {
    const m = mensagemNova(['t'], { ...comum, formato, imagem, botoes: ['ver', 'adicionar'] }, SOM);
    assert.equal(m.android.notification, undefined, formato);
    assert.equal(m.notification, undefined, formato);
    assert.equal(m.android.priority, 'high', formato);
  }
});

test('B57-196b: regras do formato, da foto e dos botões', () => {
  assert.deepEqual(validarFormato({}, { destino: 'inicio' }, LOJA), { formato: 'A', imagem: '', botoes: [] });
  assert.throws(() => validarFormato({ formato: 'E' }, {}, LOJA), { code: 'notificacao_formato' });
  assert.throws(() => validarFormato({ formato: 'B' }, {}, LOJA), { code: 'notificacao_sem_foto' });
  assert.throws(() => validarFormato({ formato: 'B', imagem: 'https://outro.site/foto.jpg' }, {}, LOJA), { code: 'notificacao_foto_invalida' });
  assert.throws(() => validarFormato({ formato: 'B', imagem: FOTO.replace(LOJA, 'outra-loja') }, {}, LOJA), { code: 'notificacao_foto_invalida' });
  assert.deepEqual(validarFormato({ formato: 'b', imagem: FOTO }, {}, LOJA), { formato: 'B', imagem: FOTO, botoes: [] });
  assert.deepEqual(validarFormato({ formato: 'C' }, { destino: 'inicio' }, LOJA), { formato: 'C', imagem: '', botoes: ['ver'] });
  assert.throws(() => validarFormato({ formato: 'C', botoes: ['ver', 'adicionar'] }, { destino: 'ofertas' }, LOJA), { code: 'notificacao_botao_sem_produto' });
  assert.throws(() => validarFormato({ formato: 'C', botoes: ['comprar'] }, { destino: 'produto' }, LOJA), { code: 'notificacao_botao' });
  assert.deepEqual(validarFormato({ formato: 'D', imagem: FOTO, botoes: ['adicionar'] }, { destino: 'produto' }, LOJA), { formato: 'D', imagem: FOTO, botoes: ['ver', 'adicionar'] });
  // Foto e botões fora de B, C e D são ignorados.
  assert.deepEqual(validarFormato({ formato: 'A', imagem: FOTO, botoes: ['ver'] }, {}, LOJA), { formato: 'A', imagem: '', botoes: [] });
});

test('B57-196b: histórico guarda o formato novo; sem formato fica como antes', async () => {
  const { banco, servico } = montar({ tokens: { a: { clientID: 'c1', token: 'tok-1' } } });
  await servico.enviar(LOJA, { ...base, formato: 'D', imagem: FOTO, destino: 'produto', destinoId: 'p1', botoes: ['ver', 'adicionar'] }, { conta });
  const doc = banco.docs.get(`estabelecimentos/${LOJA}/NotificacoesClientes/envio-0001`);
  assert.equal(doc.formato, 'D');
  assert.deepEqual(doc.botoes, ['ver', 'adicionar']);
  const outro = montar({ tokens: { a: { clientID: 'c1', token: 'tok-1' } } });
  await outro.servico.enviar(LOJA, base, { conta });
  assert.equal('formato' in outro.banco.docs.get(`estabelecimentos/${LOJA}/NotificacoesClientes/envio-0001`), false);
});

// --- Som ---
function wav({ segundos = 1, taxa = 22050, canais = 1, bits = 16 } = {}) {
  const quadros = Math.round(segundos * taxa);
  const dados = Buffer.alloc(quadros * canais * (bits / 8));
  for (let i = 0; i < quadros * canais; i += 1) if (bits === 16) dados.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + dados.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(canais, 22);
  h.writeUInt32LE(taxa, 24); h.writeUInt32LE(taxa * canais * (bits / 8), 28); h.writeUInt16LE(canais * (bits / 8), 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(dados.length, 40);
  return Buffer.concat([h, dados]);
}
// MP3 de mentira com quadros MPEG1 camada III, 128 kbit/s, 44,1 kHz (1152 amostras e 417 bytes por quadro).
function mp3({ quadros = 40, id3 = true } = {}) {
  const quadro = Buffer.alloc(417);
  quadro[0] = 0xff; quadro[1] = 0xfb; quadro[2] = 0x90; quadro[3] = 0x00;
  const etiqueta = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10, ...Buffer.alloc(10)]);
  return Buffer.concat([...(id3 ? [etiqueta] : []), ...Array.from({ length: quadros }, () => quadro)]);
}

test('B57-196b: som em WAV vira CAF (LPCM 16 bits) para o iPhone; limites de 5 s e 500 KB', () => {
  const pronto = prepararSom(wav({ segundos: 1.2 }));
  assert.equal(pronto.tipo, 'wav');
  assert.equal(pronto.duracaoMs, 1200);
  assert.equal(pronto.caf.toString('ascii', 0, 4), 'caff');
  assert.equal(pronto.caf.toString('ascii', 8, 12), 'desc');
  assert.equal(pronto.caf.readDoubleBE(20), 22050);
  assert.equal(pronto.caf.toString('ascii', 28, 32), 'lpcm');
  assert.equal(pronto.caf.readUInt32BE(48), 16); // bits por canal
  assert.equal(pronto.caf.toString('ascii', 52, 56), 'data');
  assert.equal(pronto.caf.length, 52 + 12 + 4 + Math.round(1.2 * 22050) * 2);
  assert.throws(() => prepararSom(wav({ segundos: 5.2 })), { code: 'som_longo' });
  assert.throws(() => prepararSom(wav({ segundos: 6, taxa: 44100, canais: 1 })), { code: 'som_grande' });
  assert.throws(() => prepararSom(Buffer.from('não é som nenhum')), { code: 'som_formato' });
  assert.equal(lerWav(wav({ segundos: 2, canais: 2 })).duracaoMs, 2000);
  assert.equal(cafDePcm16(Buffer.alloc(4), { taxa: 8000, canais: 1 }).length, 52 + 16 + 4);
});

test('B57-196b: som em MP3 mede a duração pelos quadros e usa o WAV do navegador, que tem de bater', () => {
  assert.equal(duracaoDoMp3(mp3({ quadros: 40 })), 1045); // 40 × 1152 / 44100
  assert.equal(duracaoDoMp3(mp3({ quadros: 40, id3: false })), 1045);
  const pronto = prepararSom(mp3({ quadros: 40 }), { pcm: wav({ segundos: 1.045, taxa: 44100 }) });
  assert.equal(pronto.tipo, 'mp3');
  assert.equal(pronto.contentType, 'audio/mpeg');
  assert.equal(pronto.duracaoMs, 1045);
  assert.throws(() => prepararSom(mp3({ quadros: 40 })), { code: 'som_sem_pcm' });
  assert.throws(() => prepararSom(mp3({ quadros: 40 }), { pcm: wav({ segundos: 2 }) }), { code: 'som_pcm_diferente' });
  assert.throws(() => prepararSom(mp3({ quadros: 200 }), { pcm: wav({ segundos: 5.224 }) }), { code: 'som_longo' });
});

// --- Foto e som da loja no Storage e na loja ---
function bucketFalso() {
  const gravados = [];
  return {
    name: 'balde',
    gravados,
    file(caminho) { return { save: async (conteudo, opcoes) => { gravados.push({ caminho, bytes: conteudo.length, contentType: opcoes.contentType }); } }; },
  };
}
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);

test('B57-196b: foto da notificação só JPG ou PNG até 1 MB, na pasta da loja', async () => {
  const bucket = bucketFalso();
  const midia = new MidiaDasNotificacoes({ firestore: new FirestoreEmMemoria({}), bucket, agora: () => 7 });
  const { url } = await midia.gravarFoto(LOJA, JPG);
  assert.equal(bucket.gravados[0].caminho, `appMobile/companyImages/${LOJA}/notificacoes/foto_7.jpg`);
  assert.equal(bucket.gravados[0].contentType, 'image/jpeg');
  assert.deepEqual(validarFormato({ formato: 'B', imagem: url }, {}, LOJA).imagem, url); // a foto gravada passa no envio
  await assert.rejects(midia.gravarFoto(LOJA, Buffer.from('GIF89a........')), { code: 'notificacao_foto_formato' });
  await assert.rejects(midia.gravarFoto(LOJA, Buffer.concat([JPG, Buffer.alloc(1024 * 1024)])), { code: 'notificacao_foto_grande' });
});

test('B57-196b: som da loja grava o original e o CAF, o campo somDaNotificacao e o Log; remover tira só o campo', async () => {
  const bucket = bucketFalso();
  const banco = new FirestoreEmMemoria({ [`estabelecimentos/${LOJA}`]: { name: 'Loja' } });
  const midia = new MidiaDasNotificacoes({ firestore: banco, bucket, agora: () => 1734000000000 });
  const som = await midia.gravarSom(LOJA, { arquivo: wav({ segundos: 1 }), nomeDoArquivo: 'sininho.wav' }, { conta });
  assert.deepEqual(bucket.gravados.map((g) => g.caminho), [`appMobile/companyImages/${LOJA}/som/notificacao_1734000000000.wav`, `appMobile/companyImages/${LOJA}/som/notificacao_1734000000000.caf`]);
  assert.equal(som.nome, 'notificacao_1734000000000');
  const loja = banco.docs.get(`estabelecimentos/${LOJA}`);
  assert.equal(loja.somDaNotificacao.arquivo, 'sininho.wav');
  assert.equal(loja.somDaNotificacao.duracaoMs, 1000);
  assert.ok(loja.somDaNotificacao.ios.includes(encodeURIComponent('.caf')));
  assert.equal(loja.name, 'Loja'); // o resto da loja não muda
  const log = [...banco.docs.entries()].find(([c]) => c.startsWith(`estabelecimentos/${LOJA}/AcoesEquipe/`))[1];
  assert.equal(log.acao, 'loja.somDaNotificacao');
  assert.deepEqual(log.depois, { arquivo: 'sininho.wav' });
  assert.deepEqual(await midia.removerSom(LOJA, { conta }), { removido: true });
  assert.equal('somDaNotificacao' in banco.docs.get(`estabelecimentos/${LOJA}`), false);
  assert.equal(bucket.gravados.length, 2); // nada apagado do Storage
  await assert.rejects(midia.gravarSom(LOJA, { arquivo: mp3({ quadros: 40 }), nomeDoArquivo: 'x.mp3' }, { conta }), { code: 'som_sem_pcm', statusCode: 400 });
});

test('B57-196b: rotas de foto e som só para a equipe da loja da conta, com a permissão', async () => {
  const bucket = bucketFalso();
  const banco = new FirestoreEmMemoria({ [`estabelecimentos/${LOJA}`]: { name: 'Loja' }, 'estabelecimentos/outra': { name: 'Outra' } });
  const midia = new MidiaDasNotificacoes({ firestore: banco, bucket, agora: () => 5 });
  let permitido = true;
  const pedidas = [];
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/loja/notificacoes', createNotificacoesDaLojaRoutes({
    publicoDasNotificacoes: {}, midiaDasNotificacoes: midia,
    requirePermission: (chave) => (request, response, next) => { pedidas.push(chave); return permitido ? next() : response.status(403).json({ erro: chave }); },
    accountForRequest: async () => ({ establishmentId: LOJA, uid: 'u1' }),
  }));
  app.use(errorHandler);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const url = `http://127.0.0.1:${servidor.address().port}/api/loja/notificacoes`;
  try {
    const foto = await fetch(`${url}/foto`, { method: 'POST', body: JPG, headers: { 'content-type': 'image/jpeg' } });
    assert.equal(foto.status, 200);
    assert.ok(bucket.gravados[0].caminho.startsWith(`appMobile/companyImages/${LOJA}/`));
    const grande = await fetch(`${url}/foto`, { method: 'POST', body: Buffer.alloc(1024 * 1024 + 4096), headers: { 'content-type': 'image/jpeg' } });
    assert.equal(grande.status, 413);
    const som = await fetch(`${url}/som`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ arquivo: wav({ segundos: 1 }).toString('base64'), nomeDoArquivo: 'sininho.wav', lojaId: 'outra' }) });
    assert.equal(som.status, 200);
    assert.ok(banco.docs.get(`estabelecimentos/${LOJA}`).somDaNotificacao); // a loja da conta, nunca a do pedido
    assert.equal('somDaNotificacao' in banco.docs.get('estabelecimentos/outra'), false);
    assert.equal((await (await fetch(`${url}/som`)).json()).data.arquivo, 'sininho.wav');
    assert.ok(pedidas.includes('notifications.send') && pedidas.includes('settings.edit'));
    permitido = false;
    assert.equal((await fetch(`${url}/som`, { method: 'DELETE' })).status, 403);
    assert.equal((await fetch(`${url}/foto`, { method: 'POST', body: JPG })).status, 403);
  } finally {
    await new Promise((resolve) => servidor.close(resolve));
  }
});
