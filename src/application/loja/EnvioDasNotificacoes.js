import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { autorDaAcao } from '../../domain/logs/autorDaAcao.js';

// Notificações para clientes, passo 3 (plano aprovado pelo Thay em 03/12): o envio.
// - Um envio por vez, escolhido pelo lojista; nunca automático. O id do envio vem da tela e o documento é
//   criado com create: o segundo clique com o mesmo id é recusado.
// - Título até 30 caracteres e 1 frase; texto até 120 caracteres e até 3 frases.
// - FCM com data.kind "promocao" no canal sem som do app do cliente (pedidos_sem_som), sem click_action:
//   o app de hoje só trata pedido e conversa ao tocar. O canal promocoes_da_loja e os destinos ficam para
//   o app novo.
// - Só os tokens do público (PublicoDasNotificacoes: a marca da loja ou, no app Móbile, quem comprou).
// - Token que o FCM devolve como não registrado ou inválido é apagado de FcmTokens.
// - Registro em estabelecimentos/{loja}/NotificacoesClientes/{envio} (histórico da tela) e no Log da equipe.
export const COLECAO_DOS_ENVIOS = 'NotificacoesClientes';
export const TIPOS_DA_NOTIFICACAO = Object.freeze(['promocao', 'aviso', 'novidade']);
export const LIMITES = Object.freeze({ titulo: { caracteres: 30, frases: 1 }, texto: { caracteres: 120, frases: 3 } });
export const CANAL_DO_CLIENTE_SEM_SOM = 'pedidos_sem_som';
export const CODIGOS_DE_TOKEN_MORTO = Object.freeze(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
// "Ao tocar, abre" (cola do Thay, 04/12): os mesmos ids da lista do Gerenciador web (regrasDaNotificacao.js).
// Vão em data.destino e data.destinoId, nunca em click_action: a versão antiga do app chama o mapa de
// click_action com a chave e quebra com uma desconhecida; com campos novos, ela os ignora e abre a Início.
export const DESTINOS_DA_NOTIFICACAO = Object.freeze(['inicio', 'produto', 'ofertas', 'categoria', 'carrinho', 'compras', 'conversa', 'link']);
const DESTINOS_COM_ID = Object.freeze(['produto', 'categoria', 'link']);
const COR = '#0B0CF2';
const LOTE_DO_FCM = 500;

const recusa = (mensagem, code, statusCode = 400) => new AppError(mensagem, { statusCode, code });
const caracteres = (texto) => [...texto].length;

// Frases: trechos que terminam em . ! ? ou reticências seguidos de espaço ou do fim.
export function contarFrases(texto) {
  return String(texto || '').split(/[.!?…]+(?:\s+|$)/).filter((trecho) => trecho.trim()).length;
}

export function validarNotificacao({ envioId, tipo, titulo, texto } = {}) {
  const id = String(envioId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw recusa('Envio inválido.', 'notificacao_envio');
  if (!TIPOS_DA_NOTIFICACAO.includes(tipo)) throw recusa('Escolha o tipo.', 'notificacao_tipo');
  const t = String(titulo || '').replace(/\s+/g, ' ').trim();
  const x = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!t) throw recusa('Escreva o título.', 'notificacao_sem_titulo');
  if (!x) throw recusa('Escreva o texto.', 'notificacao_sem_texto');
  if (caracteres(t) > LIMITES.titulo.caracteres) throw recusa('O título pode ter até 30 caracteres.', 'notificacao_titulo_longo');
  if (contarFrases(t) > LIMITES.titulo.frases) throw recusa('O título pode ter 1 frase.', 'notificacao_titulo_frases');
  if (caracteres(x) > LIMITES.texto.caracteres) throw recusa('O texto pode ter até 120 caracteres.', 'notificacao_texto_longo');
  if (contarFrases(x) > LIMITES.texto.frases) throw recusa('O texto pode ter até 3 frases.', 'notificacao_texto_frases');
  return { envioId: id, tipo, titulo: t, texto: x };
}

// { destino, destinoId } -> o destino conferido. Sem destino: Início. produto e categoria pedem o id (a loja
// confere em `enviar`); link pede endereço https://. Os outros destinos não levam id.
export function validarDestino({ destino, destinoId } = {}) {
  const tipo = String(destino || 'inicio').trim();
  if (!DESTINOS_DA_NOTIFICACAO.includes(tipo)) throw recusa('Destino inválido.', 'notificacao_destino');
  if (!DESTINOS_COM_ID.includes(tipo)) return { destino: tipo, destinoId: '' };
  const id = String(destinoId || '').trim();
  if (tipo === 'link') {
    let endereco = null;
    try { endereco = new URL(id); } catch { endereco = null; }
    if (!endereco || endereco.protocol !== 'https:' || id.length > 500) throw recusa('O link precisa começar com https://.', 'notificacao_destino_link');
    return { destino: tipo, destinoId: id };
  }
  if (!id || id.includes('/') || id.length > 200) throw recusa(tipo === 'produto' ? 'Escolha o produto.' : 'Escolha a categoria.', 'notificacao_destino_sem_item');
  return { destino: tipo, destinoId: id };
}

// Mensagem do FCM, no formato das notificações sem som do app do cliente (push-message.ts, versão 55).
export function mensagemDoFcm(tokens, { envioId, tipo, titulo, texto, lojaId, destino = 'inicio', destinoId = '' }) {
  const data = { kind: 'promocao', tipo, envioId, lojaId, destino, destinoId };
  return {
    tokens,
    data,
    notification: { title: titulo, body: texto },
    android: {
      notification: {
        tag: envioId, notificationCount: 1, title: titulo, body: texto, color: COR,
        channelId: CANAL_DO_CLIENTE_SEM_SOM, defaultSound: false, priority: 'max', visibility: 'public',
      },
      data,
    },
    apns: { payload: { aps: {} } },
  };
}

export class EnvioDasNotificacoes {
  constructor({ firestore, publico, push, serverTimestamp = () => FieldValue.serverTimestamp() }) {
    this.firestore = firestore;
    this.publico = publico;
    this.push = push;
    this.serverTimestamp = serverTimestamp;
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  // Entrada: { envioId, tipo, titulo, texto, destino?, destinoId?, publico: { tipo, filtros?, clientes? } }.
  async enviar(lojaId, entrada, { conta = null, computador = null } = {}) {
    const notificacao = { ...validarNotificacao(entrada), ...validarDestino(entrada) };
    await this.conferirItemDoDestino(lojaId, notificacao);
    const pedidoDoPublico = entrada?.publico || {};
    const { tokens, clientes, aparelhos } = await this.publico.publico(lojaId, pedidoDoPublico);
    if (!aparelhos) throw recusa('Nenhum aparelho para receber.', 'notificacao_sem_publico', 409);

    const referencia = this.loja(lojaId).collection(COLECAO_DOS_ENVIOS).doc(notificacao.envioId);
    const autor = autorDaAcao(conta, computador);
    const resumoDoPublico = { tipo: String(pedidoDoPublico.tipo || 'todos'), ...(Array.isArray(pedidoDoPublico.filtros) ? { filtros: pedidoDoPublico.filtros } : {}),
      ...(Array.isArray(pedidoDoPublico.clientes) ? { escolhidos: pedidoDoPublico.clientes.length } : {}) };
    try {
      await referencia.create({
        tipo: notificacao.tipo, titulo: notificacao.titulo, texto: notificacao.texto, publico: resumoDoPublico,
        destino: { tipo: notificacao.destino, id: notificacao.destinoId },
        clientes, aparelhos, situacao: 'enviando', criadoEm: this.serverTimestamp(), ...(autor ? { autor } : {}),
      });
    } catch (erro) {
      if (erro?.code === 6 || /ALREADY_EXISTS/.test(String(erro?.message))) throw recusa('Esta notificação já foi enviada.', 'notificacao_repetida', 409);
      throw erro;
    }

    let entregues = 0;
    const mortos = [];
    let outrasFalhas = 0;
    const lista = tokens.map((t) => t.token);
    try {
      for (let i = 0; i < lista.length; i += LOTE_DO_FCM) {
        const lote = lista.slice(i, i + LOTE_DO_FCM);
        const resposta = await this.push.enviar(mensagemDoFcm(lote, { ...notificacao, lojaId }));
        entregues += resposta.successCount;
        resposta.failures.forEach((falha) => {
          if (CODIGOS_DE_TOKEN_MORTO.includes(falha.code)) mortos.push(falha.token);
          else outrasFalhas += 1;
        });
      }
    } catch (erro) {
      // Falha do FCM no meio: o histórico mostra o que saiu até ali.
      await referencia.set({ entregues, situacao: 'falhou' }, { merge: true });
      throw erro;
    }
    const removidos = await this.apagarTokens(mortos);

    const depois = { entregues, naoEntregues: mortos.length + outrasFalhas, tokensRemovidos: removidos };
    await referencia.set({ ...depois, situacao: 'enviada', enviadoEm: this.serverTimestamp() }, { merge: true });
    await this.loja(lojaId).collection('AcoesEquipe').doc().set({
      em: this.serverTimestamp(),
      quem: conta?.userDocument?.email || conta?.uid || '',
      tela: 'marketing',
      acao: 'notificacao_enviada',
      alvo: { tipo: 'notificacaoClientes', id: notificacao.envioId, rotulo: notificacao.titulo },
      antes: null,
      depois: { aparelhos, ...depois },
      origem: 'manual',
      ...(autor ? { autor } : {}),
    });
    return { envioId: notificacao.envioId, clientes, aparelhos, ...depois };
  }

  // Histórico da tela: os 30 envios mais recentes da loja, sem os tokens.
  async historico(lojaId, { maximo = 30 } = {}) {
    const snapshot = await this.loja(lojaId).collection(COLECAO_DOS_ENVIOS).orderBy('criadoEm', 'desc').limit(maximo).get();
    const data = (valor) => (typeof valor?.toDate === 'function' ? valor.toDate().toISOString() : (valor instanceof Date ? valor.toISOString() : null));
    return snapshot.docs.map((documento) => {
      const d = documento.data() || {};
      return {
        id: documento.id, tipo: d.tipo, titulo: d.titulo, texto: d.texto, publico: d.publico || { tipo: 'todos' },
        clientes: d.clientes || 0, aparelhos: d.aparelhos || 0, entregues: d.entregues ?? null,
        destino: d.destino || { tipo: 'inicio', id: '' },
        situacao: d.situacao || 'enviando', criadoEm: data(d.criadoEm),
      };
    });
  }

  // Produto e categoria do destino têm de ser da própria loja.
  async conferirItemDoDestino(lojaId, { destino, destinoId }) {
    const colecao = destino === 'produto' ? 'Products' : (destino === 'categoria' ? 'ProductCategories' : null);
    if (!colecao) return;
    const documento = await this.loja(lojaId).collection(colecao).doc(destinoId).get();
    if (!documento.exists) throw recusa(destino === 'produto' ? 'Produto não encontrado nesta loja.' : 'Categoria não encontrada nesta loja.', 'notificacao_destino_item');
  }

  // Apaga de FcmTokens os documentos dos tokens mortos. Devolve quantos documentos saíram.
  async apagarTokens(tokens) {
    const unicos = [...new Set(tokens)];
    const snapshots = await Promise.all(unicos.map((token) => this.firestore.collection('FcmTokens').where('token', '==', token).get()));
    const referencias = snapshots.flatMap((snapshot) => snapshot.docs.map((documento) => documento.ref));
    for (let i = 0; i < referencias.length; i += 400) {
      const lote = this.firestore.batch();
      referencias.slice(i, i + 400).forEach((ref) => lote.delete(ref));
      await lote.commit();
    }
    return referencias.length;
  }
}
