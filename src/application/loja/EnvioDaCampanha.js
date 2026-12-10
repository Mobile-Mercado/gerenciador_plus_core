import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { logger } from '../../infra/logger/logger.js';

// AUD-01 A7 e A8: a campanha do Marketing e enviada pelo Core, no lugar do laco no navegador
// (web useCampaignsRealtimeBridge.js). O painel grava a campanha (estabelecimentos/{loja}/Campaigns/{id})
// e chama POST /api/loja/campanhas/{id}/enviar com o modelo do cupom; o Core escolhe quem recebe, cria
// o cupom pessoal de cada um (o mesmo createCoupon de /api/coupons) e a mensagem no chat, e grava o
// progresso na campanha: audienceCount (alcance) logo que a lista sai e sentCount (enviados) a cada
// cliente que recebeu.
//
// Quem recebe vem do resumo do cliente desta loja (estabelecimentos/{loja}/ResumoClientes, o mesmo da
// tela Clientes), nunca de Users: o segmento e o da loja (A8), e nenhuma loja ve o que o cliente faz em
// outra. "Todos" sao os clientes desta loja.

export const MAXIMO_DE_DESTINATARIOS = 200;

// Posicao no <select id="campaignAudience"> do painel -> segmento do resumo (a regua da tela Clientes).
export const SEGMENTO_DA_AUDIENCIA = Object.freeze({
  1: 'VIP',
  2: 'Fiel',
  3: 'Novo',
  4: 'Inativo',
  5: 'Em risco',
});

// Mesmo texto que o painel mostrava para "Por busca" e "Custom".
export const MENSAGEM_AUDIENCIA_SEM_DADO = 'Essa opção de audiência ainda não está disponível. Escolha um segmento da lista.';

function sortearCodigoPadrao() {
  return `CAMP${Math.floor(Math.random() * 900 + 100)}`;
}

// Clientes do resumo da loja que recebem a campanha: [{ userId, nome }], um por userId, ate o maximo.
// Sem userId (cliente so do pedido, sem cadastro) nao entra: nao ha a quem mandar.
export function audienciaDoResumo(blocos = [], audienceIndex = 0, maximo = MAXIMO_DE_DESTINATARIOS) {
  const indice = Number(audienceIndex);
  const segmento = SEGMENTO_DA_AUDIENCIA[indice];
  if (!segmento && indice !== 0) {
    throw new AppError(MENSAGEM_AUDIENCIA_SEM_DADO, { statusCode: 400, code: 'campanha_audiencia_sem_dado' });
  }
  const porId = new Map();
  blocos
    .flatMap((bloco) => Object.entries(bloco?.clientes || {}))
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([, cliente]) => {
      const userId = String(cliente?.userId || '').trim();
      if (!userId || porId.has(userId)) return;
      if (segmento && cliente?.segmento !== segmento) return;
      porId.set(userId, { userId, nome: String(cliente?.nome || cliente?.email || cliente?.telefone || '').trim() || 'cliente' });
    });
  return [...porId.values()].slice(0, maximo);
}

// Mesmo texto do laco do painel.
export function mensagemDaCampanha(campanha, codigo) {
  const sufixo = campanha?.offerValue ? ` (${campanha.offerValue})` : '';
  return `🎉 ${String(campanha?.message || '').trim()} Use o código ${codigo}${sufixo} no seu próximo pedido.`;
}

export class EnvioDaCampanha {
  constructor({ firestore, manageCoupons, sortearCodigo = sortearCodigoPadrao, tentativasDeCodigo = 5 }) {
    this.firestore = firestore;
    this.manageCoupons = manageCoupons;
    this.sortearCodigo = sortearCodigo;
    this.tentativasDeCodigo = tentativasDeCodigo;
  }

  // cupom: o modelo do cupom (formato de POST /api/coupons, sem code, targetClientId e campaignId).
  async enviar({ lojaId, campanhaId, cupom, actorUid = null, actorNome = null, origem = null }) {
    const loja = this.firestore.collection('estabelecimentos').doc(String(lojaId));
    const campanhaRef = loja.collection('Campaigns').doc(String(campanhaId));

    // Uma vez so: a marca do envio entra em transacao, e a segunda chamada e recusada.
    const campanha = await this.firestore.runTransaction(async (transacao) => {
      const atual = await transacao.get(campanhaRef);
      if (!atual.exists) throw new AppError('Campanha não encontrada.', { statusCode: 404, code: 'campanha_nao_encontrada' });
      const dados = atual.data() || {};
      if (dados.status !== 'active') throw new AppError('Campanha não está ativa.', { statusCode: 409, code: 'campanha_nao_ativa' });
      if (dados.envio) throw new AppError('Campanha já enviada.', { statusCode: 409, code: 'campanha_ja_enviada' });
      transacao.update(campanhaRef, { envio: { situacao: 'enviando', inicioEm: FieldValue.serverTimestamp() } });
      return dados;
    });

    let clientes;
    try {
      const blocos = await loja.collection('ResumoClientes').get();
      clientes = audienciaDoResumo(blocos.docs.map((bloco) => bloco.data()), campanha.audienceIndex);
    } catch (erro) {
      await campanhaRef.update({ envio: FieldValue.delete() });
      throw erro;
    }
    await campanhaRef.update({ audienceCount: clientes.length, sentCount: 0 });

    let enviados = 0;
    let falhas = 0;
    for (const cliente of clientes) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const codigo = await this.criarCupom({ cupom, lojaId, campanhaId, clienteId: cliente.userId, actorUid, actorNome, origem });
        // eslint-disable-next-line no-await-in-loop
        await this.mandarMensagem({ lojaId: String(lojaId), cliente, texto: mensagemDaCampanha(campanha, codigo) });
        enviados += 1;
        // eslint-disable-next-line no-await-in-loop
        await campanhaRef.update({ sentCount: FieldValue.increment(1) });
      } catch (erro) {
        falhas += 1;
        logger.warn('campanha_cliente_falhou', { lojaId, campanhaId, clienteId: cliente.userId, code: erro?.code || null });
      }
    }

    await campanhaRef.update({
      'envio.situacao': 'enviada',
      'envio.fimEm': FieldValue.serverTimestamp(),
      'envio.falhas': falhas,
    });
    logger.info('campanha_enviada', { lojaId, campanhaId, alcance: clientes.length, enviados, falhas });
    return { audienceCount: clientes.length, sentCount: enviados };
  }

  // Cupom pessoal do cliente, com codigo sorteado; codigo ja ativo na loja sorteia de novo.
  async criarCupom({ cupom, lojaId, campanhaId, clienteId, actorUid, actorNome, origem }) {
    let ultimoErro = null;
    for (let tentativa = 0; tentativa < this.tentativasDeCodigo; tentativa += 1) {
      const codigo = this.sortearCodigo();
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.manageCoupons.createCoupon({
          ...cupom,
          code: codigo,
          targetClientId: clienteId,
          campaignId: String(campanhaId),
          actorUid,
          actorNome,
          establishmentId: String(lojaId),
          origem,
        });
        return codigo;
      } catch (erro) {
        if (erro?.code !== 'coupon_code_already_exists') throw erro;
        ultimoErro = erro;
      }
    }
    throw ultimoErro;
  }

  // Mesmo formato do notifyClientByChat do painel: a conversa da loja com o cliente (nas duas direcoes),
  // criada se nao existir, a mensagem em Messages e a ultima mensagem na conversa.
  async mandarMensagem({ lojaId, cliente, texto }) {
    const chats = this.firestore.collection('Chats');
    const [comoRemetente, comoDestinatario] = await Promise.all([
      chats.where('senderId', '==', lojaId).where('receiverId', '==', cliente.userId).limit(1).get(),
      chats.where('senderId', '==', cliente.userId).where('receiverId', '==', lojaId).limit(1).get(),
    ]);
    let chatRef = (comoRemetente.docs[0] || comoDestinatario.docs[0])?.ref || null;
    if (!chatRef) {
      chatRef = await chats.add({
        senderId: lojaId,
        receiverId: cliente.userId,
        receiverName: cliente.nome,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        lastMessage: null,
      });
    }
    await chatRef.collection('Messages').add({
      mensage: texto,
      senderId: lojaId,
      createdAt: FieldValue.serverTimestamp(),
      audioUrls: null,
      filesUrls: null,
    });
    await chatRef.update({
      lastMessage: { mensage: texto, senderId: lojaId, createdAt: FieldValue.serverTimestamp() },
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
}
