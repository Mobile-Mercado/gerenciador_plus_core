import { Timestamp } from 'firebase-admin/firestore';
import { pedidoDeTeste } from '../../domain/loja/exclusaoDaLoja.js';

// Painel de Experiencia dentro do Admin (rodada de 13/10/2026), lendo pelo Core. As mesmas leituras
// que o public/painel_experiencia faz direto no Firestore (pedidos do periodo mais 180 dias de
// contexto, conversas com a loja e com o agente, nomes das lojas), ja no formato que as contas do
// painel usam. Filtro de loja opcional; sem ele, todas as lojas.
const LOOKBACK_DAYS = 180;
const PERIODOS = new Set([7, 30, 90, 180, 365]);

const limparStatus = (valor) => String(valor || '').replace('PurchaseStatus.', '');

function paraData(valor) {
  if (!valor) return null;
  if (typeof valor.toDate === 'function') return valor.toDate();
  if (valor instanceof Date) return valor;
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

const iso = (valor) => paraData(valor)?.toISOString() || null;

// Inicio do Admin (Thay, 09/12): o dia em Brasilia (UTC-3, sem horario de verao desde 2019).
const STATUS_SEM_VENDA = new Set(['canceled', 'cancelled', 'cancelado', 'denied', 'rejected', 'negado', 'refused']);

export function inicioDoDiaEmBrasilia(agora = new Date()) {
  const brasilia = new Date(agora.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(brasilia.getUTCFullYear(), brasilia.getUTCMonth(), brasilia.getUTCDate(), 3, 0, 0));
}

// Cartoes da Inicio (Thay, 09/12): a mesma regra da tela Entregas de cada loja (os 50 ultimos
// entregues, sem teste e sem retirada, no prazo quando do aceite a entrega levou ate o tempo maximo
// da loja) e a soma das buscas sem resultado do resumo de buscas (Stats/buscasResumo), 30 dias.
const STATUS_ENTREGUES = ['delivered', 'completed'].flatMap((status) => [status, `PurchaseStatus.${status}`]);
const GUARDA_DA_INICIO_MS = 5 * 60 * 1000;

function momentoDoStatus(pedido, status) {
  const lista = Array.isArray(pedido.statusList) ? pedido.statusList : [];
  const achado = lista.find((item) => status.includes(limparStatus(item?.purchaseStatus || item?.status)));
  return achado ? paraData(achado.createdAt) : null;
}

export function entregasDaLoja(pedidos = [], maximoEmMinutos = 0) {
  const entregues = pedidos
    .filter((pedido) => !pedidoDeTeste(pedido) && pedido.modoRecebimento !== 'retirada')
    .map((pedido) => ({
      aceito: momentoDoStatus(pedido, ['accepted']) || paraData(pedido.createdAt),
      entregue: momentoDoStatus(pedido, ['delivered', 'completed']) || paraData(pedido.updatedAt),
    }))
    .filter((pedido) => pedido.aceito && pedido.entregue)
    .sort((a, b) => b.entregue.getTime() - a.entregue.getTime())
    .slice(0, 50);
  const noPrazo = entregues.filter((pedido) => (pedido.entregue.getTime() - pedido.aceito.getTime()) / 60000 <= maximoEmMinutos).length;
  return { entregues: entregues.length, noPrazo, percentual: entregues.length ? Math.round((noPrazo / entregues.length) * 100) : null };
}

export function diaEmBrasilia(data) {
  const brasilia = new Date(data.getTime() - 3 * 60 * 60 * 1000);
  return brasilia.toISOString().slice(0, 10);
}

// Pedidos de hoje de todas as lojas, sem os de teste; o vendido soma os que nao foram cancelados
// nem negados.
export function resumoDoDia(pedidos = []) {
  const validos = pedidos.filter((pedido) => !pedidoDeTeste(pedido));
  const vendidos = validos.filter((pedido) => !STATUS_SEM_VENDA.has(limparStatus(pedido.currentPurchaseStatus || pedido.purchaseStatus || pedido.status)));
  return {
    pedidosHoje: validos.length,
    vendidoHoje: Math.round(vendidos.reduce((soma, pedido) => soma + (Number(pedido.total) || 0), 0) * 100) / 100,
  };
}

export function pedidoDoPainel(documento) {
  const x = documento.data() || {};
  const statusList = (x.statusList || [])
    .map((s) => ({ s: limparStatus(s.purchaseStatus || s.status), t: iso(s.createdAt) }))
    .filter((s) => s.t);
  const primeiro = (nome) => statusList.find((s) => s.s === nome)?.t || null;
  return {
    id: documento.id,
    created: iso(x.createdAt) || primeiro('pending'),
    orderNumber: x.orderNumber || '',
    company: x.companyReference?.id || 'sem-loja',
    companyName: x.companyName || x.companyReference?.id || 'Sem nome',
    clientId: x.clientId || x.clientReference?.id || '',
    clientName: x.clientName || 'Sem nome',
    clientPhone: x.clientePhoneNumber || x.clientPhoneNumber || '',
    status: limparStatus(x.currentPurchaseStatus || x.purchaseStatus || x.status),
    total: Number(x.total) || 0,
    agent: x.origem === 'agente_ia' || x.agentOrder === true,
    cancelReason: String(x.cancelReason || '').trim(),
    stars: x.review && Number.isFinite(Number(x.review.stars)) ? Number(x.review.stars) : null,
    reviewComment: x.review?.comment || '',
    payment: x.purchasePayment?.paymentType ? limparStatus(String(x.purchasePayment.paymentType).replace('PaymentType.', '')) : '',
    tAccepted: primeiro('accepted'),
    tSep: primeiro('separatingOrder'),
    tWait: primeiro('waitingForDelivery'),
    tRoute: primeiro('deliveryRoute'),
    tDone: primeiro('completed') || primeiro('deliveryConfirmed'),
    statusList,
  };
}

export class DadosDoAdmin {
  constructor({ firestore, clock = () => Date.now() }) {
    this.firestore = firestore;
    this.clock = clock;
  }

  // Linha de baixo da Inicio do Admin: lojas no ar, pedidos e vendido hoje.
  async inicio() {
    const desde = Timestamp.fromDate(inicioDoDiaEmBrasilia(new Date(this.clock())));
    const [pedidos, lojas] = await Promise.all([
      this.firestore.collection('PurchaseRequests').where('createdAt', '>=', desde).get(),
      this.firestore.collection('estabelecimentos').where('isActive', '==', true).count().get(),
    ]);
    return {
      ...resumoDoDia(pedidos.docs.map((documento) => documento.data() || {})),
      lojasNoAr: Number(lojas.data()?.count) || 0,
    };
  }

  async lojasNoAr() {
    const snapshot = await this.firestore.collection('estabelecimentos').where('isActive', '==', true)
      .select('name', 'fantasyName', 'nomeEstabelecimento', 'deliveryInfo').get();
    return snapshot.docs.map((documento) => {
      const x = documento.data() || {};
      return {
        id: documento.id,
        ref: documento.ref,
        nome: x.fantasyName || x.name || x.nomeEstabelecimento || documento.id,
        maximoEmMinutos: Number(x.deliveryInfo?.maximumDeliveryTimeInMinutes) || 0,
      };
    });
  }

  // Entregas e buscas dos cartoes da Inicio, guardadas por 5 minutos (cada leitura passa por todas as lojas).
  async cartoesDaInicio() {
    const agora = Number(this.clock());
    if (this.guardaDaInicio && agora - this.guardaDaInicio.em < GUARDA_DA_INICIO_MS) return this.guardaDaInicio.valor;
    const lojas = await this.lojasNoAr();
    const inicioDasBuscas = new Date(inicioDoDiaEmBrasilia(new Date(agora)).getTime() - 29 * 24 * 60 * 60 * 1000);
    const desdeODia = diaEmBrasilia(new Date(inicioDasBuscas.getTime() + 3 * 60 * 60 * 1000));
    const porLoja = await Promise.all(lojas.map(async (loja) => {
      const [pedidos, resumo] = await Promise.all([
        loja.maximoEmMinutos
          ? this.firestore.collection('PurchaseRequests')
            .where('companyReference', '==', loja.ref)
            .where('currentPurchaseStatus', 'in', STATUS_ENTREGUES)
            .orderBy('createdAt', 'desc')
            .limit(100)
            .get()
            .catch(() => null)
          : Promise.resolve(null),
        loja.ref.collection('Stats').doc('buscasResumo').get().catch(() => null),
      ]);
      const entregas = pedidos ? entregasDaLoja(pedidos.docs.map((documento) => documento.data() || {}), loja.maximoEmMinutos) : null;
      const dias = resumo?.exists && Array.isArray(resumo.data()?.dias) ? resumo.data().dias : [];
      const semResultado = dias
        .filter((linha) => linha && String(linha.dia || '') >= desdeODia)
        .reduce((soma, linha) => soma + (Number(linha.semResultado) || 0), 0);
      return { lojaId: loja.id, nome: loja.nome, entregas, semResultado };
    }));
    const comEntregas = porLoja.filter((loja) => loja.entregas && loja.entregas.entregues > 0)
      .sort((a, b) => a.entregas.percentual - b.entregas.percentual || b.entregas.entregues - a.entregas.entregues);
    const pior = comEntregas[0] || null;
    const valor = {
      entregas: pior ? { lojaId: pior.lojaId, nome: pior.nome, ...pior.entregas } : null,
      buscasSemResultado: porLoja.reduce((soma, loja) => soma + loja.semResultado, 0),
    };
    this.guardaDaInicio = { em: agora, valor };
    return valor;
  }

  async experiencia({ dias = 90, lojaId = '' } = {}) {
    const periodo = PERIODOS.has(Number(dias)) ? Number(dias) : 90;
    const inicio = new Date(this.clock());
    inicio.setDate(inicio.getDate() - periodo);
    inicio.setHours(0, 0, 0, 0);
    const desde = new Date(inicio);
    desde.setDate(desde.getDate() - LOOKBACK_DAYS);
    const marco = Timestamp.fromDate(desde);

    let pedidosQuery = this.firestore.collection('PurchaseRequests').where('createdAt', '>=', marco);
    if (lojaId) pedidosQuery = pedidosQuery.where('companyReference', '==', this.firestore.collection('estabelecimentos').doc(lojaId));
    const [pedidos, chats, agente] = await Promise.all([
      pedidosQuery.get(),
      this.firestore.collection('Chats').where('createdAt', '>=', marco).get().catch(() => ({ docs: [] })),
      this.firestore.collectionGroup('conversas').get().catch(() => ({ docs: [] })),
    ]);
    const listaPedidos = pedidos.docs.map(pedidoDoPainel).filter((pedido) => pedido.created);
    const ids = [...new Set(listaPedidos.map((pedido) => pedido.company))].filter((id) => id && id !== 'sem-loja');
    const lojas = {};
    const documentos = ids.length
      ? await this.firestore.getAll(...ids.map((id) => this.firestore.collection('estabelecimentos').doc(id)))
      : [];
    documentos.forEach((documento) => {
      const x = documento.data() || {};
      lojas[documento.id] = x.name || x.nome || x.nomeEstabelecimento || x.fantasyName || x.razaoSocial || documento.id;
    });
    return {
      periodo,
      inicio: inicio.toISOString(),
      lojaId: lojaId || null,
      pedidos: listaPedidos,
      chats: chats.docs.map((documento) => {
        const x = documento.data() || {};
        return {
          id: documento.id,
          created: iso(x.createdAt),
          updated: iso(x.updatedAt),
          senderId: x.senderId || '',
          receiverId: x.receiverId || '',
          senderName: x.senderName || '',
          receiverName: x.receiverName || '',
          last: String(x.lastMessage?.mensage || '').slice(0, 200),
          purchaseId: x.purchaseReference?.id || '',
        };
      }).filter((conversa) => conversa.created),
      agente: agente.docs
        .map((documento) => {
          const x = documento.data() || {};
          return {
            id: documento.id,
            userId: x.userId || '',
            companyId: x.companyId || '',
            created: iso(x.createdAt) || iso(x.updatedAt),
            updated: iso(x.updatedAt),
            messages: Number(x.totalMensagens) || 0,
            orderId: x.pedidoId || '',
            orderTotal: Number(x.pedidoTotal) || 0,
          };
        })
        .filter((conversa) => conversa.userId && conversa.created && conversa.created >= desde.toISOString())
        .filter((conversa) => !lojaId || conversa.companyId === lojaId),
      lojas,
    };
  }

  // Carrinho atual de uma pessoa numa loja (linha do tempo do painel): so a quantidade de itens.
  async carrinho(uid, lojaId) {
    const itens = await this.firestore.collection('Users').doc(String(uid)).collection('ShoppingCart')
      .doc(String(lojaId)).collection('Items').count().get();
    return { itens: Number(itens.data()?.count) || 0 };
  }
}
