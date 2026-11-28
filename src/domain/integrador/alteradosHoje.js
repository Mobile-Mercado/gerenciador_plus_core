// Cola 100, item 6: "Alterados hoje" da faixa da aba Integrador (Logs do Gerenciador Web).
// Cada produto conta uma vez por dia: produtos distintos (codigo de barras) com preco, estoque ou
// situacao mudados hoje, pelos itens que o integrador manda em cada carga
// (estabelecimentos/{loja}/IntegrationLogItems: action, priceFrom/To, stockFrom/To, activeFrom/To,
// trashedFrom/To, promotionAction). Antes a faixa somava "atualizados + novos" de cada carga: o
// mesmo produto contava em cada arquivo, e "atualizado" incluia o produto que so trocou o motivo de
// estar fora do app ou o pesavel reenviado (integrador integration_controller.dart:121-139).
//
// Conta como mudado:
// - produto novo (action created);
// - preco: priceFrom preenchido e diferente de priceTo, ou promocao aplicada ou removida
//   (promotionAction applied/removed; a mantida nao conta);
// - estoque: stockFrom preenchido e diferente de stockTo;
// - situacao: activeFrom/activeTo ou trashedFrom/trashedTo diferentes (saiu ou voltou ao app, foi ou
//   saiu da lixeira).

// Dia de Sao Paulo (UTC-3, sem horario de verao desde 2019), como os outros contadores do Core.
const FUSO_MS = 3 * 60 * 60 * 1000;

export function diaEmSaoPaulo(agora) {
  return new Date(agora.getTime() - FUSO_MS).toISOString().slice(0, 10);
}

export function inicioDoDiaEmSaoPaulo(agora) {
  return new Date(Date.parse(`${diaEmSaoPaulo(agora)}T00:00:00Z`) + FUSO_MS);
}

// Cola 103, item 2: comeco e fim (exclusivo) de um dia "aaaa-mm-dd" de Sao Paulo.
export function limitesDoDia(dia) {
  const desde = new Date(Date.parse(`${dia}T00:00:00Z`) + FUSO_MS);
  return { desde, ate: new Date(desde.getTime() + 24 * 60 * 60 * 1000) };
}

function preenchido(valor) {
  return valor !== null && valor !== undefined;
}

function trocou(de, para) {
  return preenchido(de) && de !== para;
}

export function itemMudouOProduto(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.action === 'created') return true;
  if (item.action !== 'updated') return false;
  return trocou(item.priceFrom, item.priceTo)
    || item.promotionAction === 'applied'
    || item.promotionAction === 'removed'
    || trocou(item.stockFrom, item.stockTo)
    || trocou(item.activeFrom, item.activeTo)
    || trocou(item.trashedFrom, item.trashedTo);
}

function codigoDoItem(item) {
  const codigo = item.barCode ?? item.externalId;
  return codigo === null || codigo === undefined || codigo === '' ? null : String(codigo);
}

// Cola 102, item 2: o que mudou no produto, para a divisao "preco · estoque · situacao" da faixa.
// Produto novo conta em situacao (entrou no app).
export function partesDoItem(item) {
  if (!itemMudouOProduto(item)) return [];
  if (item.action === 'created') return ['situacao'];
  const partes = [];
  if (trocou(item.priceFrom, item.priceTo) || item.promotionAction === 'applied' || item.promotionAction === 'removed') {
    partes.push('preco');
  }
  if (trocou(item.stockFrom, item.stockTo)) partes.push('estoque');
  if (trocou(item.activeFrom, item.activeTo) || trocou(item.trashedFrom, item.trashedTo)) partes.push('situacao');
  return partes;
}

// Cola 103, item 1: cada produto entra em uma parte so, pela mudanca mais importante do dia, nesta
// ordem: situacao, depois preco, depois estoque. A soma das tres partes e o total. Antes (Cola 102) o
// produto entrava em todas as partes que mudou e a soma passava do total (Zero Grau, 28/11: 132 + 691 +
// 98 = 921 para 752).
export const ORDEM_DAS_PARTES = Object.freeze(['situacao', 'preco', 'estoque']);

// { total, preco, estoque, situacao }: produtos distintos (codigo de barras) do dia.
export function contarPartes(itens) {
  const porProduto = new Map();
  for (const item of itens) {
    const partes = partesDoItem(item);
    if (!partes.length) continue;
    const codigo = codigoDoItem(item);
    if (!codigo) continue;
    const doProduto = porProduto.get(codigo) ?? new Set();
    partes.forEach((parte) => doProduto.add(parte));
    porProduto.set(codigo, doProduto);
  }
  const contagem = { total: porProduto.size, preco: 0, estoque: 0, situacao: 0 };
  for (const partes of porProduto.values()) {
    const principal = ORDEM_DAS_PARTES.find((parte) => partes.has(parte));
    contagem[principal] += 1;
  }
  return contagem;
}

export function contarAlterados(itens) {
  return contarPartes(itens).total;
}
