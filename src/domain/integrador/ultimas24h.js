// Cola AUD-01, item A36: card "Integrador · 24 h" da Home do Gerenciador Web, contado no Core.
// Antes o navegador lia os itens das cargas (IntegrationLogItems) pela rota de dados, que corta em
// 500 documentos: em dia de carga grande o card parava de contar sem avisar. Aqui o Core le so os
// campos da contagem, em paginas, e devolve os numeros; o navegador nao recebe nenhum item.
//
// Mesma regra do card de antes (useOperationalHealthBridge.js, summarizeIntegration24h):
// - so itens "created" ou "updated", pela chave externalId (ou barCode); cada produto conta uma vez;
// - preco: priceFrom diferente de priceTo, com um dos dois numerico;
// - estoque: stockFrom diferente de stockTo, com um dos dois numerico;
// - desativado: activeFrom true e activeTo false;
// - ultimaAtualizacao: o maior "at" dos itens que contaram.

export const JANELA_24H_MS = 24 * 60 * 60 * 1000;

function numerico(valor) {
  return typeof valor === 'number' && Number.isFinite(valor);
}

function comoData(valor) {
  if (!valor) return null;
  if (valor instanceof Date) return valor;
  if (typeof valor.toDate === 'function') return valor.toDate();
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

export function resumoDas24h(itens) {
  const tocados = new Set();
  const precos = new Set();
  const estoques = new Set();
  const desativados = new Set();
  let ultimaAtualizacao = null;
  (itens || []).forEach((item) => {
    if (!item || (item.action !== 'created' && item.action !== 'updated')) return;
    const chave = item.externalId || item.barCode;
    if (!chave) return;
    tocados.add(chave);
    if (item.priceFrom !== item.priceTo && (numerico(item.priceFrom) || numerico(item.priceTo))) precos.add(chave);
    if (item.stockFrom !== item.stockTo && (numerico(item.stockFrom) || numerico(item.stockTo))) estoques.add(chave);
    if (item.activeFrom === true && item.activeTo === false) desativados.add(chave);
    const em = comoData(item.at);
    if (em && (!ultimaAtualizacao || em > ultimaAtualizacao)) ultimaAtualizacao = em;
  });
  return {
    produtos: tocados.size,
    precos: precos.size,
    estoques: estoques.size,
    desativados: desativados.size,
    ultimaAtualizacao: ultimaAtualizacao ? ultimaAtualizacao.toISOString() : null,
  };
}
