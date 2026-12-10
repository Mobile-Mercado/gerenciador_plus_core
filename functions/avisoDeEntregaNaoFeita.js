// Aviso a loja quando o entregador envia "Nao consegui entregar" pela pagina do link (cola AUD-01,
// itens A4 e A32).
//
// A rota POST /api/entrega/nao-entregue do Core grava PurchaseRequests/{id}.entregaNaoFeita =
// { motivo, em, por, origem } (src/application/delivery/DeliveryByCodeUseCase.js), sem mudar o
// status. O gatilho avisarEntregaNaoFeita (functions/index.js) chama avisarEntregaNaoFeitaUmaVez, que:
//   1. so avisa quando entregaNaoFeita.em mudou (envio novo do entregador) e ha motivo;
//   2. reserva o aviso do envio: cria PurchaseRequests/{id}/Avisos/entregaNaoFeita-{em}, com create(),
//      que falha se ja existe (gatilho repetido nao manda dois avisos; a marca fica na mesma
//      subcolecao da marca de pedido novo, avisos.js);
//   3. manda o push ao App Gerenciador do dono e dos funcionarios ativos com "Ver pedidos" ou
//      Administrador (enviarAoAppDoLojista, o mesmo envio do aviso de cupom e do "Voce vendeu!") e o
//      aviso do navegador do gerenciador web (enviarAvisoParaLoja, o mesmo do pedido novo, url
//      /pedidos). Um envio que falha nao impede o outro.
//
// Texto da cola AUD-01, item A32: "Pedido #000412: o entregador nao conseguiu entregar. Motivo:
// {motivo}". O push leva a primeira frase no titulo e "Motivo: {motivo}" no texto.
//
// Arquivo puro: o banco, o FieldValue e os dois envios chegam por parametro.

const { COLECAO_DE_AVISOS_DO_PEDIDO, sanitizeString } = require('./avisos');

const ORIGEM = 'avisarEntregaNaoFeita';
const KIND_DO_AVISO = 'entrega_nao_feita';
const URL_DO_PAINEL = '/pedidos';
const TAMANHO_DO_MOTIVO = 500;
// Codigo gRPC ALREADY_EXISTS, devolvido pelo create() do Admin SDK quando o documento existe.
const JA_EXISTE = 6;

function idDeReferencia(valor) {
  if (!valor) return '';
  if (typeof valor === 'string') return valor.split('/').filter(Boolean).at(-1) || '';
  if (valor.id) return String(valor.id);
  if (valor.path) return String(valor.path).split('/').filter(Boolean).at(-1) || '';
  return '';
}

function emMilissegundos(valor) {
  if (!valor) return null;
  if (typeof valor.toMillis === 'function') return valor.toMillis();
  if (valor instanceof Date) return valor.getTime();
  if (typeof valor._seconds === 'number') return valor._seconds * 1000;
  return null;
}

// Motivo como texto de notificacao: sem tags e sem quebra de linha.
function motivoDoAviso(motivo) {
  if (typeof motivo !== 'string') return '';
  return motivo
    .replace(/<[^>]*>/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TAMANHO_DO_MOTIVO);
}

// O aviso de um envio novo do entregador, ou null.
function avisoDeEntregaNaoFeita({ antes = {}, depois = {}, pedidoId }) {
  const envio = depois?.entregaNaoFeita;
  const em = emMilissegundos(envio?.em);
  const motivo = motivoDoAviso(envio?.motivo);
  if (!em || !motivo) return null;
  if (emMilissegundos(antes?.entregaNaoFeita?.em) === em) return null;
  const numero = (sanitizeString(depois.orderNumber ? String(depois.orderNumber) : '', 20)
    || String(pedidoId || '').slice(-6).toUpperCase()).replace(/^#/, '');
  const companyId = idDeReferencia(depois.companyReference);
  return {
    title: `Pedido #${numero}: o entregador não conseguiu entregar.`,
    body: `Motivo: ${motivo}`,
    url: URL_DO_PAINEL,
    tag: `entrega-nao-feita-${pedidoId}`,
    em,
    data: { kind: KIND_DO_AVISO, orderId: String(pedidoId || ''), orderNumber: numero, companyId },
  };
}

async function reservarAviso({ db, FieldValue, pedidoId, em }) {
  const marca = db.collection('PurchaseRequests').doc(pedidoId)
    .collection(COLECAO_DE_AVISOS_DO_PEDIDO).doc(`entregaNaoFeita-${em}`);
  try {
    await marca.create({ tipo: KIND_DO_AVISO, avisadoEm: FieldValue.serverTimestamp() });
    return true;
  } catch (error) {
    if (error?.code === JA_EXISTE || error?.code === 'already-exists') return false;
    throw error;
  }
}

// O fluxo inteiro do gatilho. Devolve { enviado, motivo } para o log e os testes.
async function avisarEntregaNaoFeitaUmaVez({
  db, FieldValue, antes, depois, pedidoId, enviarAoApp, enviarAvisoParaLoja, origem = ORIGEM,
}) {
  const aviso = avisoDeEntregaNaoFeita({ antes, depois, pedidoId });
  if (!aviso) return { enviado: false, motivo: 'sem_envio_novo' };
  const lojaId = aviso.data.companyId;
  if (!lojaId) {
    console.warn(`[${origem}] Pedido ${pedidoId} sem loja; nao avisa`);
    return { enviado: false, motivo: 'sem_loja' };
  }
  if (!(await reservarAviso({ db, FieldValue, pedidoId, em: aviso.em }))) {
    console.log(`[${origem}] Envio do entregador do pedido ${pedidoId} ja avisado; nao repete`);
    return { enviado: false, motivo: 'ja_avisado' };
  }
  const { title, body, url, tag, data } = aviso;

  try {
    const loja = await db.collection('estabelecimentos').doc(lojaId).get();
    const donoId = idDeReferencia(loja?.exists ? loja.data()?.userReference : null);
    if (donoId) {
      await enviarAoApp({ lojaId, donoId, title, body, data });
    } else {
      console.warn(`[${origem}] Loja ${lojaId} sem dono (userReference); sem push ao App Gerenciador`);
    }
  } catch (error) {
    console.error(`[${origem}] Falha no envio ao App Gerenciador da loja ${lojaId}`, error?.message || String(error));
  }

  try {
    await enviarAvisoParaLoja({ companyId: lojaId, title, body, url, tag, data, origem });
  } catch (error) {
    console.error(`[${origem}] Falha no aviso ao navegador da loja ${lojaId}`, error?.message || String(error));
  }
  return { enviado: true };
}

module.exports = {
  KIND_DO_AVISO,
  ORIGEM,
  URL_DO_PAINEL,
  avisarEntregaNaoFeitaUmaVez,
  avisoDeEntregaNaoFeita,
  motivoDoAviso,
};
