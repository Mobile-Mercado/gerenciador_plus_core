import { AppError } from '../../domain/errors/AppError.js';

// "Produtos em ruptura crítica" do Gerenciador web com dados da loja (Thay, 10/12/2026; mockup
// GER-PRODUTOS-RUPTURA-REAL no quadro "Telas em trabalho"). So le: nada e gravado.
//
// Fontes:
// - estoque: Products.quantityInStock (o integrador grava o do ERP a cada carga);
// - venda por dia: a soma das quedas de estoque nos itens das cargas do integrador
//   (estabelecimentos/{loja}/IntegrationLogItems, stockFrom > stockTo) nos ultimos 30 dias, dividida
//   pelos dias com carga dentro da janela (no maximo 30). A queda inclui o que saiu no caixa e os
//   pedidos do app faturados no ERP. Entrada de mercadoria (estoque subindo) nao conta. Ajuste para
//   baixo no ERP conta como venda: nao ha como separar pelo item da carga.
// - entra o produto fora da lixeira, com venda no periodo e estoque que dura menos de 7 dias.
// - "comprar": venda/dia x 15 dias, menos o estoque, arredondado para cima.
export const JANELA_DIAS = 30;
export const DURA_MENOS_DE_DIAS = 7;
export const COBERTURA_DIAS = 15;
export const LIMITE = 100;
export const GUARDA_MS = 30 * 60 * 1000;
const DIA_MS = 24 * 60 * 60 * 1000;

const numero = (valor) => (typeof valor === 'number' && Number.isFinite(valor) ? valor : null);
const texto = (valor) => (typeof valor === 'string' ? valor.trim() : (typeof valor === 'number' ? String(valor) : ''));

function emMs(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor.toMillis === 'function') return valor.toMillis();
  if (typeof valor.toDate === 'function') return valor.toDate().getTime();
  if (valor instanceof Date) return valor.getTime();
  if (typeof valor === 'string') {
    const ms = Date.parse(valor);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

function lojaDoAtor(ator) {
  const lojaId = ator?.establishmentId;
  if (!lojaId || ator?.hasEstablishment === false) {
    throw new AppError('Conta sem estabelecimento ativo.', { statusCode: 403, code: 'data_establishment_required' });
  }
  return lojaId;
}

// Soma das quedas por codigo (barCode ou, sem ele, externalId, como a contagem "Alterados hoje") e
// o primeiro instante com carga na janela.
export function quedasPorCodigo(itens = []) {
  const quedas = new Map();
  let primeiro = null;
  itens.forEach((item) => {
    const quando = emMs(item?.at);
    if (quando !== null && (primeiro === null || quando < primeiro)) primeiro = quando;
    const de = numero(item?.stockFrom);
    const para = numero(item?.stockTo);
    if (de === null || para === null || para >= de) return;
    const codigo = texto(item.barCode) || texto(item.externalId);
    if (!codigo) return;
    quedas.set(codigo, (quedas.get(codigo) || 0) + (de - para));
  });
  return { quedas, primeiro };
}

export function diasDaJanela(primeiro, agora) {
  if (primeiro === null) return 0;
  return Math.min(JANELA_DIAS, Math.max(1, Math.ceil((agora - primeiro) / DIA_MS)));
}

// Lista pronta: produtos com estoque que dura menos de 7 dias, do que acaba primeiro.
export function montarRuptura({ produtos = [], categorias = new Map(), quedas = new Map(), dias = 0 }) {
  if (!dias) return { semDados: true, dias: 0, total: 0, produtos: [] };
  const linhas = [];
  produtos.forEach((produto) => {
    if (produto.isTrashed === true) return;
    const codigos = [texto(produto.barCode), texto(produto.barcode), texto(produto.externalId)].filter(Boolean);
    const vendido = codigos.reduce((soma, codigo) => Math.max(soma, quedas.get(codigo) || 0), 0);
    if (!(vendido > 0)) return;
    const vendaDia = vendido / dias;
    const estoque = Math.max(0, numero(produto.quantityInStock) ?? 0);
    const dura = estoque / vendaDia;
    if (dura >= DURA_MENOS_DE_DIAS) return;
    const categoriaId = Array.isArray(produto.categoriesIds) ? produto.categoriesIds[0] : null;
    linhas.push({
      id: produto.id,
      nome: texto(produto.name) || produto.id,
      codigo: texto(produto.externalId) || null,
      ean: texto(produto.barCode) || texto(produto.barcode) || null,
      categoria: (categoriaId && categorias.get(categoriaId)) || null,
      estoque,
      vendaDia: Math.round(vendaDia * 10) / 10,
      dura: Math.round(dura * 10) / 10,
      comprar: Math.max(0, Math.ceil(vendaDia * COBERTURA_DIAS - estoque)),
    });
  });
  linhas.sort((a, b) => (a.dura - b.dura) || (b.vendaDia - a.vendaDia));
  return { semDados: false, dias, total: linhas.length, produtos: linhas.slice(0, LIMITE) };
}

export class RupturaDosProdutos {
  constructor({ repositorio, clock = () => new Date() }) {
    this.repositorio = repositorio;
    this.clock = clock;
    this.guardados = new Map();
  }

  async lista({ ator }) {
    const lojaId = lojaDoAtor(ator);
    const agora = this.clock().getTime();
    const guardado = this.guardados.get(lojaId);
    if (guardado && guardado.ate > agora) return guardado.resposta;
    const desde = new Date(agora - JANELA_DIAS * DIA_MS);
    const [itens, produtos, categorias, nomeDaLoja] = await Promise.all([
      this.repositorio.itensDasCargas({ lojaId, desde }),
      this.repositorio.produtos({ lojaId }),
      this.repositorio.categorias({ lojaId }),
      this.repositorio.nomeDaLoja({ lojaId }),
    ]);
    const { quedas, primeiro } = quedasPorCodigo(itens);
    const resposta = {
      loja: nomeDaLoja,
      coberturaDias: COBERTURA_DIAS,
      ...montarRuptura({ produtos, categorias, quedas, dias: diasDaJanela(primeiro, agora) }),
    };
    if (this.guardados.size > 2000) this.guardados.clear();
    this.guardados.set(lojaId, { resposta, ate: agora + GUARDA_MS });
    return resposta;
  }
}
