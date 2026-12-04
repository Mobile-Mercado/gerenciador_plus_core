import test from 'node:test';
import assert from 'node:assert/strict';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';
import { PublicoDasNotificacoes } from '../src/application/loja/PublicoDasNotificacoes.js';
import { EnvioDasNotificacoes, contarFrases, mensagemDoFcm, validarDestino, validarNotificacao } from '../src/application/loja/EnvioDasNotificacoes.js';

// Dados fictícios: loja de marca com três aparelhos; um token morto e um inválido.
function montar({ falhas = {} } = {}) {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/marca': { whitelabelId: 'br.com.zero.grau' },
    'FcmTokens/a': { clientID: 'c1', token: 'tok-1', marca: 'br.com.zero.grau' },
    'FcmTokens/b': { clientID: 'c2', token: 'tok-2', marca: 'br.com.zero.grau' },
    'FcmTokens/c': { clientID: 'c3', token: 'tok-3', marca: 'br.com.zero.grau' },
    'FcmTokens/outra': { clientID: 'x', token: 'tok-uau', marca: 'br.com.uaumart' },
  });
  const enviadas = [];
  const push = {
    async enviar(mensagem) {
      enviadas.push(mensagem);
      const erradas = mensagem.tokens.filter((t) => falhas[t]).map((t) => ({ token: t, success: false, code: falhas[t] }));
      return { successCount: mensagem.tokens.length - erradas.length, failures: erradas };
    },
  };
  const servico = new EnvioDasNotificacoes({ firestore: banco, publico: new PublicoDasNotificacoes({ firestore: banco }), push, serverTimestamp: () => 'agora' });
  return { banco, servico, enviadas };
}
const conta = { uid: 'u1', userDocument: { nome: 'Thayronne Matos', email: 'thay@exemplo.com' } };
const entrada = { envioId: 'envio-0001', tipo: 'promocao', titulo: 'Hortifrúti em oferta', texto: 'Banana e maçã com 20% até domingo. Corra!', publico: { tipo: 'todos' } };

test('Regras de título e texto', () => {
  assert.equal(contarFrases('Uma frase só'), 1);
  assert.equal(contarFrases('Uma. Duas! Três? Quatro'), 4);
  assert.equal(contarFrases('R$ 9,90 o quilo.'), 1);
  assert.throws(() => validarNotificacao({ ...entrada, titulo: 'x'.repeat(31) }), { code: 'notificacao_titulo_longo' });
  assert.throws(() => validarNotificacao({ ...entrada, titulo: 'Oferta. Hoje' }), { code: 'notificacao_titulo_frases' });
  assert.throws(() => validarNotificacao({ ...entrada, texto: 'y'.repeat(121) }), { code: 'notificacao_texto_longo' });
  assert.throws(() => validarNotificacao({ ...entrada, texto: 'Um. Dois. Três. Quatro.' }), { code: 'notificacao_texto_frases' });
  assert.throws(() => validarNotificacao({ ...entrada, tipo: 'outro' }), { code: 'notificacao_tipo' });
  assert.throws(() => validarNotificacao({ ...entrada, envioId: '1' }), { code: 'notificacao_envio' });
  assert.equal(validarNotificacao({ ...entrada, titulo: '🍌'.repeat(30) }).titulo.length, 60);
});

test('Mensagem: kind promocao, canal sem som, sem click_action e sem som no iPhone', () => {
  const mensagem = mensagemDoFcm(['t'], { ...validarNotificacao(entrada), lojaId: 'marca' });
  assert.equal(mensagem.data.kind, 'promocao');
  assert.equal(mensagem.android.notification.channelId, 'pedidos_sem_som');
  assert.equal(mensagem.android.notification.defaultSound, false);
  assert.equal(mensagem.android.notification.sound, undefined);
  assert.equal(JSON.stringify(mensagem).includes('click_action'), false);
  assert.deepEqual(mensagem.apns.payload.aps, {});
  assert.deepEqual(mensagem.notification, { title: 'Hortifrúti em oferta', body: 'Banana e maçã com 20% até domingo. Corra!' });
});

test('Envio: só tokens da marca, apaga os mortos, grava histórico e Log da equipe', async () => {
  const { banco, servico, enviadas } = montar({ falhas: { 'tok-2': 'messaging/registration-token-not-registered', 'tok-3': 'messaging/internal-error' } });
  const resultado = await servico.enviar('marca', entrada, { conta });
  assert.deepEqual(enviadas.flatMap((m) => m.tokens).sort(), ['tok-1', 'tok-2', 'tok-3']);
  assert.deepEqual(resultado, { envioId: 'envio-0001', clientes: 3, aparelhos: 3, entregues: 1, naoEntregues: 2, tokensRemovidos: 1 });
  assert.equal(banco.docs.has('FcmTokens/b'), false);
  assert.equal(banco.docs.has('FcmTokens/c'), true);
  const historico = banco.docs.get('estabelecimentos/marca/NotificacoesClientes/envio-0001');
  assert.equal(historico.situacao, 'enviada');
  assert.equal(historico.titulo, 'Hortifrúti em oferta');
  assert.equal(historico.entregues, 1);
  assert.equal(historico.autor.nome, 'Thayronne Matos');
  const log = [...banco.docs.entries()].find(([caminho]) => caminho.startsWith('estabelecimentos/marca/AcoesEquipe/'))[1];
  assert.equal(log.acao, 'notificacao_enviada');
  assert.deepEqual(log.alvo, { tipo: 'notificacaoClientes', id: 'envio-0001', rotulo: 'Hortifrúti em oferta' });
});

test('Mesmo envio duas vezes: o segundo é recusado e nada sai de novo', async () => {
  const { servico, enviadas } = montar();
  await servico.enviar('marca', entrada, { conta });
  await assert.rejects(servico.enviar('marca', entrada, { conta }), { code: 'notificacao_repetida' });
  assert.equal(enviadas.length, 1);
});

test('Público vazio: recusa sem gravar', async () => {
  const { banco, servico } = montar();
  await assert.rejects(servico.enviar('marca', { ...entrada, publico: { tipo: 'clientes', clientes: ['ninguem'] } }, { conta }), { code: 'notificacao_sem_publico' });
  assert.equal([...banco.docs.keys()].some((c) => c.includes('NotificacoesClientes')), false);
});

test('Falha do FCM no meio: histórico fica como falhou', async () => {
  const { banco } = montar();
  const servico = new EnvioDasNotificacoes({ firestore: banco, publico: new PublicoDasNotificacoes({ firestore: banco }), push: { enviar: async () => { throw new Error('fora do ar'); } }, serverTimestamp: () => 'agora' });
  await assert.rejects(servico.enviar('marca', entrada, { conta }), /fora do ar/);
  assert.equal(banco.docs.get('estabelecimentos/marca/NotificacoesClientes/envio-0001').situacao, 'falhou');
});

test('Histórico: envios da loja do mais novo ao mais antigo, sem tokens', async () => {
  const { banco, servico } = montar();
  banco.docs.set('estabelecimentos/marca/NotificacoesClientes/antigo', { tipo: 'aviso', titulo: 'Horário', texto: 'Abrimos às 8h.', publico: { tipo: 'todos' }, clientes: 9, aparelhos: 10, entregues: 8, situacao: 'enviada', criadoEm: new Date('2026-11-01T10:00:00Z') });
  banco.docs.set('estabelecimentos/marca/NotificacoesClientes/novo', { tipo: 'promocao', titulo: 'Oferta', texto: 'Só hoje.', publico: { tipo: 'segmento', filtros: [{ tipo: 'comprou', dias: 30 }] }, clientes: 3, aparelhos: 3, entregues: 3, situacao: 'enviada', criadoEm: new Date('2026-12-01T10:00:00Z') });
  const lista = await servico.historico('marca');
  assert.deepEqual(lista.map((e) => e.id), ['novo', 'antigo']);
  assert.equal(lista[0].criadoEm, '2026-12-01T10:00:00.000Z');
  assert.deepEqual(lista[0].publico, { tipo: 'segmento', filtros: [{ tipo: 'comprou', dias: 30 }] });
  assert.equal(JSON.stringify(lista).includes('tok-'), false);
});

test('Destino: Início por padrão; lista fechada; produto e categoria pedem item; link só https', () => {
  assert.deepEqual(validarDestino({}), { destino: 'inicio', destinoId: '' });
  assert.deepEqual(validarDestino({ destino: 'ofertas', destinoId: 'ignorado' }), { destino: 'ofertas', destinoId: '' });
  assert.deepEqual(validarDestino({ destino: 'produto', destinoId: ' p1 ' }), { destino: 'produto', destinoId: 'p1' });
  assert.deepEqual(validarDestino({ destino: 'link', destinoId: 'https://exemplo.com/oferta' }), { destino: 'link', destinoId: 'https://exemplo.com/oferta' });
  assert.throws(() => validarDestino({ destino: 'outra' }), { code: 'notificacao_destino' });
  assert.throws(() => validarDestino({ destino: 'categoria' }), { code: 'notificacao_destino_sem_item' });
  assert.throws(() => validarDestino({ destino: 'produto', destinoId: 'a/b' }), { code: 'notificacao_destino_sem_item' });
  assert.throws(() => validarDestino({ destino: 'link', destinoId: 'http://exemplo.com' }), { code: 'notificacao_destino_link' });
  assert.throws(() => validarDestino({ destino: 'link', destinoId: 'javascript:alert(1)' }), { code: 'notificacao_destino_link' });
});

test('Destino vai em data.destino e data.destinoId, nunca em click_action, e fica no histórico', async () => {
  const { banco, servico, enviadas } = montar();
  banco.docs.set('estabelecimentos/marca/ProductCategories/frios', { name: 'Frios' });
  await servico.enviar('marca', { ...entrada, envioId: 'envio-dest-1', destino: 'categoria', destinoId: 'frios' }, { conta });
  assert.equal(enviadas[0].data.destino, 'categoria');
  assert.equal(enviadas[0].data.destinoId, 'frios');
  assert.equal(enviadas[0].android.data.destino, 'categoria');
  assert.equal(JSON.stringify(enviadas[0]).includes('click_action'), false);
  const [registro] = await servico.historico('marca');
  assert.deepEqual(registro.destino, { tipo: 'categoria', id: 'frios' });
  // Sem destino: Início, como antes.
  await servico.enviar('marca', { ...entrada, envioId: 'envio-dest-2' }, { conta });
  assert.equal(enviadas.at(-1).data.destino, 'inicio');
  assert.equal(enviadas.at(-1).data.destinoId, '');
});

test('Destino com produto ou categoria de outra loja é recusado sem enviar nada', async () => {
  const { banco, servico, enviadas } = montar();
  banco.docs.set('estabelecimentos/outra/Products/p9', { name: 'Café' });
  await assert.rejects(servico.enviar('marca', { ...entrada, envioId: 'envio-dest-3', destino: 'produto', destinoId: 'p9' }, { conta }), { code: 'notificacao_destino_item' });
  await assert.rejects(servico.enviar('marca', { ...entrada, envioId: 'envio-dest-4', destino: 'categoria', destinoId: 'nada' }, { conta }), { code: 'notificacao_destino_item' });
  assert.equal(enviadas.length, 0);
  assert.equal(banco.docs.has('estabelecimentos/marca/NotificacoesClientes/envio-dest-3'), false);
});
