import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';

// Unica escrita em PurchaseRequests fora da ManagerDataAccessPolicy: a pagina do
// entregador nao tem login, entao a autorizacao e o proprio deliveryCode. Por isso a
// lista de campos abaixo e fechada aqui dentro e nada do corpo da requisicao chega ao
// Firestore.
const CAMPOS_PERMITIDOS = new Set([
  'currentPurchaseStatus',
  'statusList',
  'deliveredBy',
  'deliveredAt',
  'deliveredSource',
  'routeStartedBy',
  'routeStartedAt',
  'routeStartedSource',
  // Cola AUD-01, itens A4 e A32: "Nao consegui entregar" grava so este mapa
  // { motivo, em, por, origem }; o status nao muda. O aviso a loja sai do gatilho
  // avisarEntregaNaoFeita (functions/avisoDeEntregaNaoFeita.js).
  'entregaNaoFeita',
]);
// Tamanho maximo do motivo que o entregador escreve (o mesmo da recusa do pedido, cola AUD-01 A9).
const TAMANHO_DO_MOTIVO = 500;

// Fluxo da entrega (decisao do Thay de 22/10/2026, cola RP-14): escolher o entregador no fim da
// separacao grava waitingForDelivery com o entregador; o pedido so vai para deliveryRoute quando o
// entregador toca em "Iniciar rota" aqui no link; "Entregue" so depois disso.
const STATUS_AGUARDANDO = 'PurchaseStatus.waitingForDelivery';
const STATUS_EM_ROTA = 'PurchaseStatus.deliveryRoute';
const STATUS_ENTREGUE = 'PurchaseStatus.completed';
const ORIGEM = 'entregador_link';
const CODIGO_VALIDO = /^[A-Za-z0-9-]{4,32}$/;

export class DeliveryByCodeUseCase {
  constructor({ firestore, clock = () => new Date() }) {
    this.firestore = firestore;
    this.clock = clock;
  }

  // Codigo inexistente, pedido inexistente, pedido em outro status e codigo repetido
  // respondem a mesma coisa: o link nao serve de sonda para descobrir pedido.
  // etapa: 'aguardando' (o link mostra "Iniciar rota") ou 'em_rota' (mostra "Entregue").
  async summary(codigo) {
    const snapshot = umPedidoDoLink(await this.query(codigo).get());
    if (!snapshot) throw linkInvalido();
    const pedido = snapshot.data();
    const loja = await lerLoja(pedido, (referencia) => referencia.get());
    return { ...resumoDoPedido(pedido, { gatewayEmProducao: emProducao(loja), loja }), etapa: etapaDoPedido(pedido) };
  }

  // "Iniciar rota": so o pedido aguardando, com entregador. Transacao, como o "Entregue": o
  // segundo toque ja encontra o pedido em rota e responde link invalido.
  async startRoute(codigo) {
    const consulta = this.query(codigo);
    const resultado = await this.firestore.runTransaction(async (transaction) => {
      const snapshot = umPedidoDoLink(await transaction.get(consulta));
      if (!snapshot || etapaDoPedido(snapshot.data()) !== 'aguardando') return null;
      const pedido = snapshot.data();
      const loja = await lerLoja(pedido, (referencia) => transaction.get(referencia));
      const entregador = String(pedido.deliveryPerson?.name || '').trim();
      const alteracao = {
        currentPurchaseStatus: STATUS_EM_ROTA,
        statusList: [
          ...(Array.isArray(pedido.statusList) ? pedido.statusList : []),
          { purchaseStatus: STATUS_EM_ROTA, createdAt: Timestamp.fromDate(this.clock()) },
        ],
        routeStartedBy: entregador,
        routeStartedAt: FieldValue.serverTimestamp(),
        routeStartedSource: ORIGEM,
      };
      assertCamposPermitidos(alteracao);
      transaction.update(snapshot.ref, alteracao);
      return { pedido: { ...pedido, ...alteracao }, entregador, producao: emProducao(loja), loja };
    });
    if (!resultado) throw linkInvalido();
    return {
      ...resumoDoPedido(resultado.pedido, { gatewayEmProducao: resultado.producao, loja: resultado.loja }),
      etapa: 'em_rota',
      status: 'em_rota',
      iniciadaPor: resultado.entregador,
      origem: ORIGEM,
    };
  }

  // Transacao: duas marcacoes seguidas com o mesmo codigo nao passam as duas, porque a
  // segunda ja encontra o pedido fora de rota.
  async confirm(codigo) {
    const consulta = this.query(codigo);
    const resultado = await this.firestore.runTransaction(async (transaction) => {
      const encontrados = await transaction.get(consulta);
      const snapshot = umPedidoEmRota(encontrados);
      if (!snapshot) return null;

      const pedido = snapshot.data();
      // Leitura antes de qualquer escrita, como a transacao exige.
      const loja = await lerLoja(pedido, (referencia) => transaction.get(referencia));
      const entregador = String(pedido.deliveryPerson?.name || '').trim();
      const alteracao = {
        currentPurchaseStatus: STATUS_ENTREGUE,
        statusList: [
          ...(Array.isArray(pedido.statusList) ? pedido.statusList : []),
          { purchaseStatus: STATUS_ENTREGUE, createdAt: Timestamp.fromDate(this.clock()) },
        ],
        deliveredBy: entregador,
        deliveredAt: FieldValue.serverTimestamp(),
        deliveredSource: ORIGEM,
      };
      assertCamposPermitidos(alteracao);
      transaction.update(snapshot.ref, alteracao);
      return {
        pedido, entregador, ref: snapshot.ref, producao: emProducao(loja), loja,
      };
    });

    if (!resultado) throw linkInvalido();
    // Uma leitura a mais so para devolver a hora que o Firestore gravou: serverTimestamp
    // nao tem valor antes do commit, e a tela mostra essa hora, nao a do celular.
    const gravado = await resultado.ref.get();
    const deliveredAt = gravado.get('deliveredAt');
    return {
      ...resumoDoPedido(resultado.pedido, {
        gatewayEmProducao: resultado.producao,
        loja: resultado.loja,
      }),
      status: 'entregue',
      marcadoPor: resultado.entregador,
      origem: ORIGEM,
      deliveredAt: deliveredAt?.toDate ? deliveredAt.toDate().toISOString() : null,
    };
  }

  // Cola AUD-01, itens A4 e A32: "Nao consegui entregar". So o pedido em rota (onde a pagina mostra o
  // botao); grava o motivo, a hora, o entregador e a origem em entregaNaoFeita e nada mais. O status
  // continua em rota: a loja ve o motivo e decide o que fazer com o pedido, e o link continua valendo.
  // Um segundo envio troca o motivo e avisa de novo.
  async notDelivered(codigo, motivo) {
    const texto = typeof motivo === 'string' ? motivo.trim() : '';
    if (!texto || texto.length > TAMANHO_DO_MOTIVO) {
      throw new AppError('Escreva o motivo.', { statusCode: 400, code: 'entrega_motivo_invalido' });
    }
    const consulta = this.query(codigo);
    const resultado = await this.firestore.runTransaction(async (transaction) => {
      const snapshot = umPedidoEmRota(await transaction.get(consulta));
      if (!snapshot) return null;
      const pedido = snapshot.data();
      const alteracao = {
        entregaNaoFeita: {
          motivo: texto,
          em: Timestamp.fromDate(this.clock()),
          por: String(pedido.deliveryPerson?.name || '').trim(),
          origem: ORIGEM,
        },
      };
      assertCamposPermitidos(alteracao);
      transaction.update(snapshot.ref, alteracao);
      return { pedido };
    });
    if (!resultado) throw linkInvalido();
    return { registrado: true, pedido: resultado.pedido.orderNumber || '' };
  }

  query(codigo) {
    const limpo = String(codigo || '').trim();
    if (!CODIGO_VALIDO.test(limpo)) throw linkInvalido();
    return this.firestore
      .collection('PurchaseRequests')
      .where('deliveryCode', '==', limpo)
      .limit(2);
  }
}

// O resumo vale para o pedido aguardando o entregador (com entregador escolhido) e para o pedido
// em rota. Codigo repetido em dois pedidos nao vale para nenhum.
function umPedidoDoLink(resultado) {
  const documentos = resultado?.docs || [];
  if (documentos.length !== 1) return null;
  const [snapshot] = documentos;
  return etapaDoPedido(snapshot.data() || {}) ? snapshot : null;
}

function etapaDoPedido(pedido = {}) {
  if (pedido.currentPurchaseStatus === STATUS_EM_ROTA) return 'em_rota';
  const comEntregador = Boolean(String(pedido.deliveryPerson?.name || '').trim());
  if (pedido.currentPurchaseStatus === STATUS_AGUARDANDO && comEntregador) return 'aguardando';
  return null;
}

// "Entregue" vale so um pedido, e so enquanto ele esta em rota de entrega. Codigo repetido
// em dois pedidos nao vale para nenhum.
function umPedidoEmRota(resultado) {
  const documentos = resultado?.docs || [];
  if (documentos.length !== 1) return null;
  const [snapshot] = documentos;
  return snapshot.get('currentPurchaseStatus') === STATUS_EM_ROTA ? snapshot : null;
}

// So o que a tela do entregador precisa. Nada de id de cliente, e-mail ou lista de
// produtos.
// O ambiente do gateway mora no documento da loja, nao no pedido: gateway em
// homologacao aprova cartao de verdade, com codigo de autorizacao real. Custa uma
// leitura por chamada, e sao poucas entregas por dia.
async function lerLoja(pedido, ler) {
  const referencia = pedido?.companyReference;
  if (!referencia || typeof ler !== 'function') return null;
  try {
    const snapshot = await ler(referencia);
    return snapshot?.data ? snapshot.data() : null;
  } catch {
    // Loja ilegivel conta como fora de producao: na duvida, o entregador cobra.
    return null;
  }
}

// So 'prod' e sinonimos contam como producao. Qualquer outro valor, e a ausencia do
// ambiente numa loja que tem gateway, valem como ambiente de teste.
const AMBIENTES_DE_PRODUCAO = new Set(['prod', 'producao', 'production', 'live']);

function emProducao(loja) {
  const gateway = loja?.paymentGateway || {};
  const ambiente = gateway.safrapay?.environment
    ?? gateway.safrapay?.env
    ?? gateway.environment
    ?? gateway.env
    ?? loja?.safrapay?.environment;
  return AMBIENTES_DE_PRODUCAO.has(String(ambiente || '').trim().toLowerCase());
}

// O nome da loja no pedido e o nome no momento da compra, e por isso tem precedencia. Mas
// o app do cliente grava companyName vazio: os 255 pedidos da Zero Grau estao em branco.
// Nesse caso vale o nome do documento da loja, que a leitura do gateway ja trouxe.
function nomeDaLoja(pedido = {}, loja = null) {
  const doPedido = String(pedido.companyName || '').trim();
  if (doPedido) return doPedido;
  return String(
    loja?.fantasyName || loja?.name || loja?.corporateName || loja?.coorporativeName || '',
  ).trim();
}

function resumoDoPedido(pedido = {}, { gatewayEmProducao = false, loja = null } = {}) {
  const endereco = pedido.address || {};
  const pagamento = pedido.purchasePayment || {};
  const dinheiro = trocoPeloTotalAtual(pagamento, pedido.total);
  return {
    pedido: pedido.orderNumber || '',
    loja: nomeDaLoja(pedido, loja),
    cliente: String(pedido.clientName || '').trim().split(/\s+/)[0] || '',
    telefone: pedido.clientePhoneNumber || '',
    endereco: enderecoEmUmaLinha(endereco),
    // Em partes, para a tela decidir a quebra. Parte sem valor vem nula, nunca vazia.
    enderecoPartes: partesDoEndereco(endereco),
    coordenada: coordenadaDoEndereco(endereco),
    complemento: textoOuVazio(endereco.complement),
    referencia: textoOuVazio(endereco.reference),
    itens: Array.isArray(pedido.productsCart) ? pedido.productsCart.length : 0,
    total: Number(pedido.total || 0),
    pagamento: pagamento.paymentType || '',
    troco: dinheiro.troco,
    paymentValue: dinheiro.paymentValue,
    receberAMais: dinheiro.receberAMais,
    pagoOnline: pagamentoOnlineConfirmado(pedido, gatewayEmProducao),
    // Acerto da pesagem do pedido pago pelo app (cola RP-51, item 2.1). Inteiros em centavos,
    // gravados so pelo servidor. Ausente, zero, negativo ou fora de inteiro vem nulo.
    devolverAoCliente: centavosPositivos(pedido.devolverAoCliente),
    receberDoCliente: centavosPositivos(pedido.receberDoCliente),
  };
}

// Troco do pedido em dinheiro pelo total atual (cola RP-125, item 2). O valueBack e gravado uma vez,
// no fechamento da compra, e a separacao refaz o total sem refazer o troco. Com a nota do cliente
// (purchasePayment.paymentValue, em reais), a conta e refeita em centavos inteiros com o total atual
// do pedido (pedido.total, em reais, o mesmo "total" desta resposta): nota >= total da troco = nota -
// total; nota < total da receberAMais = total - nota. Pedido sem nota (antigo) segue com o valueBack,
// como era. Fora do dinheiro, nada.
function trocoPeloTotalAtual(pagamento = {}, total) {
  const nota = Number(pagamento.paymentValue || 0);
  if (ehDinheiro(pagamento.paymentType) && Number.isFinite(nota) && nota > 0) {
    const diferenca = centavosDe(nota) - centavosDe(Number(total || 0));
    return {
      paymentValue: nota,
      troco: diferenca >= 0 ? diferenca / 100 : null,
      receberAMais: diferenca < 0 ? -diferenca / 100 : null,
    };
  }
  const trocoGravado = Number(pagamento.valueBack || 0);
  // Sem nota: o valueBack gravado, como antes (cola RP-13: a nota so vem junto do troco).
  return {
    paymentValue: trocoGravado > 0 && nota > 0 ? nota : null,
    troco: trocoGravado > 0 ? trocoGravado : null,
    receberAMais: null,
  };
}

function formaLimpa(tipo) {
  return String(tipo || '').replace('PaymentType.', '').toLowerCase();
}

function ehDinheiro(tipo) {
  const limpo = formaLimpa(tipo);
  return limpo.includes('cash') || limpo.includes('dinheiro') || limpo.includes('money');
}

// Reais em centavos inteiros, sem o ruido do ponto flutuante (mesma conta do centavosDe do app).
function centavosDe(valor) {
  if (!Number.isFinite(valor)) return 0;
  return Math.round(Number((valor * 100).toFixed(6)));
}

function centavosPositivos(valor) {
  return Number.isInteger(valor) && valor > 0 ? valor : null;
}

// Forma de pagamento nao diz se o dinheiro entrou: na Zero Grau, Pix e cartao sao
// cobrados na maquininha, na entrega. Quem diz e o registro da transacao.
//
// Todos os valores conferidos aqui sao TEXTO CRU DO PROVEDOR, nao do nosso dominio:
//   mode              'online' quando a cobranca foi feita pelo app; cobranca na
//                     maquininha nao tem esse valor.
//   paymentStatus     estado devolvido pela Safrapay e gravado pelo app do cliente em
//                     safrapay_payment_service.dart. 'paid' e o Pix confirmado;
//                     'paidAwaitingConfirmation' e o cartao aprovado que ainda espera a
//                     confirmacao do provedor; existe tambem no topo do pedido, em
//                     pedidos de um esquema mais antigo, e as duas posicoes valem.
//   responseCode      codigo de retorno da adquirente. '00' e aprovado.
//   authorizationCode codigo de autorizacao do cartao. 'HMLTEST' e o ambiente de
//                     homologacao da Safrapay: nunca conta como pagamento.
const STATUS_PAGO = 'paid';
const STATUS_CARTAO_APROVADO = 'paidawaitingconfirmation';
const STATUS_NUNCA_PAGO = new Set(['canceled', 'pendingcancel', 'waitingforpayment']);
const RESPOSTA_APROVADA = '00';
const AUTORIZACAO_DE_HOMOLOGACAO = 'HMLTEST';

function pagamentoOnlineConfirmado(pedido = {}, gatewayEmProducao = false) {
  // Gateway fora de producao nao prova pagamento nenhum, mesmo com autorizacao real.
  if (!gatewayEmProducao) return false;
  const pagamento = pedido.purchasePayment || {};
  if (String(pagamento.mode || '').trim().toLowerCase() !== 'online') return false;

  const autorizacao = String(pagamento.authorizationCode || '').trim();
  if (autorizacao.toUpperCase() === AUTORIZACAO_DE_HOMOLOGACAO) return false;

  const situacao = String(pagamento.paymentStatus || pedido.paymentStatus || '')
    .trim()
    .toLowerCase();
  if (STATUS_NUNCA_PAGO.has(situacao)) return false;
  if (situacao === STATUS_PAGO) return true;

  return situacao === STATUS_CARTAO_APROVADO
    && String(pagamento.responseCode || '').trim() === RESPOSTA_APROVADA
    && autorizacao !== '';
}

// O fullAddress gravado pelo app do cliente repete a rua: "Avenida X, Avenida X, N 100,
// Bairro, Cidade...". Por isso o endereco e montado dos campos separados do mesmo objeto.
// So quando street vem vazio o fullAddress volta a valer: quem esta na rua nao pode receber
// endereco em branco.
function partesDoEndereco(endereco = {}) {
  const texto = (valor) => (typeof valor === 'string' ? valor.trim() : '');
  const rua = texto(endereco.street);
  if (!rua) {
    const inteiro = texto(endereco.fullAddress);
    return {
      ruaNumeroComplemento: inteiro || null,
      bairro: texto(endereco.neighborhood) || null,
      referencia: texto(endereco.reference) || null,
      origem: 'fullAddress',
    };
  }

  const numero = texto(endereco.number);
  const complemento = texto(endereco.complement);
  // Campo vazio nao entra: nem virgula solta, nem travessao sobrando.
  const comNumero = [rua, numero].filter(Boolean).join(', ');
  return {
    ruaNumeroComplemento: [comNumero, complemento].filter(Boolean).join(' - '),
    bairro: texto(endereco.neighborhood) || null,
    referencia: texto(endereco.reference) || null,
    origem: 'campos',
  };
}

// address.position e um GeoPoint: o objeto do SDK expoe latitude e longitude, e o dado cru
// aparece como _latitude e _longitude. Coordenada leva o entregador ao ponto; texto leva so
// a rua. Par incompleto ou fora da faixa do planeta vira null, nunca meio valor.
function coordenadaDoEndereco(endereco = {}) {
  const posicao = endereco.position;
  if (!posicao || typeof posicao !== 'object') return null;
  // Exige numero de verdade: null viraria zero no Number() e o entregador iria para o
  // meio do Atlantico.
  const lat = posicao.latitude ?? posicao._latitude;
  const lng = posicao.longitude ?? posicao._longitude;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

// Campo antigo do retorno, mantido para a pagina do entregador nao quebrar enquanto nao for
// atualizada. Passa a sair das partes, nao mais do fullAddress.
function enderecoEmUmaLinha(endereco) {
  const { ruaNumeroComplemento, bairro } = partesDoEndereco(endereco);
  return [ruaNumeroComplemento, bairro].filter(Boolean).join(' - ');
}

function textoOuVazio(valor) {
  return typeof valor === 'string' ? valor : '';
}

function assertCamposPermitidos(alteracao) {
  const proibido = Object.keys(alteracao).find((campo) => !CAMPOS_PERMITIDOS.has(campo));
  if (proibido) {
    throw new AppError('Campo nao permitido nesta rota.', {
      statusCode: 500,
      code: 'entrega_campo_nao_permitido',
    });
  }
}

// Mesma resposta para todos os motivos, de proposito.
function linkInvalido() {
  return new AppError('Este link nao esta mais valido.', {
    statusCode: 404,
    code: 'entrega_link_invalido',
  });
}

export const CAMPOS_DE_ESCRITA = CAMPOS_PERMITIDOS;
export const STATUS_DE_ESPERA = STATUS_AGUARDANDO;
export const STATUS_DE_ROTA = STATUS_EM_ROTA;
export const STATUS_DE_ENTREGA = STATUS_ENTREGUE;
export const TAMANHO_DO_MOTIVO_DO_ENTREGADOR = TAMANHO_DO_MOTIVO;
