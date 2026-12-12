import { AppError } from '../../domain/errors/AppError.js';
import instalacoesApp from '../../../functions/instalacoesApp.js';
import { CarrinhoDoCliente, achaNaBusca } from './CarrinhoDoCliente.js';

const { APPS_POR_WHITELABEL } = instalacoesApp;

// Notificações para clientes, passo 2 (plano aprovado pelo Thay em 03/12): quem recebe.
// - App de marca própria (estabelecimentos/{loja}.whitelabelId no mapa de apps, ex.: Zero Grau): "Todos os
//   clientes" são todos os tokens daquela marca em FcmTokens (campo marca), comprando ou não.
// - App Móbile (várias lojas): o público é quem já comprou na loja (PurchaseRequests.companyReference);
//   dos tokens dessas pessoas, ficam os que não são de outra marca.
// - Segmento: filtros com dado gravado nos pedidos da loja, mais "Deixou produto no carrinho" (carrinhos
//   da loja em Users/{cliente}/ShoppingCart, com o índice de grupo de coleção em companyRef; revisão do
//   passo 2, item 4). "Aniversário" não tem dado e não entra (item 5).
// - Clientes escolhidos no app de marca: quem tem conta e token da marca, mesmo sem compra (item 2).
// - A contagem é de tokens únicos gravados; o envio (passo 3) apaga os que o FCM devolver como mortos.
// whitelabelId do app Móbile (várias lojas), o WHITELABEL_ID do mobile_cliente (app/example.env).
export const WHITELABEL_DO_APP_MOBILE = 'br.com.mobile.cliente';
export const FILTROS_DO_SEGMENTO = Object.freeze(['comprou', 'naoCompraHa', 'carrinho', 'bairro', 'categoria', 'gastoMedioAcima', 'pagouCom', 'recebimento']);
const DIA = 86400000;
const recusa = (mensagem, code, statusCode = 400) => new AppError(mensagem, { statusCode, code });
const paraData = (valor) => (typeof valor?.toDate === 'function' ? valor.toDate() : (valor ? new Date(valor) : null));
const semAcento = (texto) => String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export function formaDoPagamento(pedido) {
  const tipo = String(pedido?.purchasePayment?.paymentType || pedido?.paymentType || '').replace('PaymentType.', '').toLowerCase();
  if (tipo.includes('pix')) return 'pix';
  if (tipo.includes('cash') || tipo.includes('money') || tipo.includes('dinheiro')) return 'dinheiro';
  if (tipo.includes('credit')) return 'credito';
  if (tipo.includes('debit')) return 'debito';
  return tipo ? 'outra' : '';
}
const totalDoPedido = (pedido) => Number(pedido?.total ?? pedido?.price) || 0;
const ENCERRADOS_SEM_VENDA = new Set(['denied', 'giveUp', 'canceled', 'cancelled', 'cancelado']);

// Um cliente por clientId, com os pedidos que contam como compra (sem teste, recusa ou cancelamento).
export function clientesDosPedidos(pedidos) {
  const porCliente = new Map();
  pedidos.forEach((pedido) => {
    const clientId = String(pedido.clientId || '').trim();
    if (!clientId || pedido.isTest === true) return;
    const status = String(pedido.currentPurchaseStatus || '').replace('PurchaseStatus.', '');
    if (ENCERRADOS_SEM_VENDA.has(status)) return;
    const atual = porCliente.get(clientId) || { id: clientId, nome: '', pedidos: [] };
    atual.nome = atual.nome || String(pedido.clientName || '').trim();
    atual.pedidos.push(pedido);
    porCliente.set(clientId, atual);
  });
  return [...porCliente.values()];
}

// O cliente passa em todos os filtros (E). `categoriaDoProduto`: produtoId -> categoryId.
// `carrinhos`: clientId -> data do carrinho com item na loja.
export function passaNosFiltros(cliente, filtros, { agora = new Date(), categoriaDoProduto = new Map(), carrinhos = new Map() } = {}) {
  return filtros.every((filtro) => {
    const pedidos = cliente.pedidos;
    const datas = pedidos.map((p) => paraData(p.createdAt)).filter(Boolean);
    const ultima = datas.length ? Math.max(...datas.map((d) => d.getTime())) : 0;
    switch (filtro.tipo) {
      case 'comprou': return ultima >= agora.getTime() - filtro.dias * DIA;
      case 'naoCompraHa': return ultima > 0 && ultima < agora.getTime() - filtro.dias * DIA;
      case 'carrinho': {
        const data = carrinhos.get(cliente.id);
        return Boolean(data) && data.getTime() >= agora.getTime() - filtro.dias * DIA;
      }
      case 'bairro': {
        const alvo = new Set(filtro.bairros.map(semAcento));
        return pedidos.some((p) => alvo.has(semAcento(p.address?.neighborhood || p.address?.bairro)));
      }
      case 'categoria':
        return pedidos.some((p) => (p.productsCart || []).some((item) => categoriaDoProduto.get(String(item?.product?.id || item?.productId || '')) === filtro.categoriaId));
      case 'gastoMedioAcima': {
        const soma = pedidos.reduce((total, p) => total + totalDoPedido(p), 0);
        return pedidos.length > 0 && soma / pedidos.length > filtro.valor;
      }
      case 'pagouCom': return pedidos.some((p) => formaDoPagamento(p) === filtro.forma);
      case 'recebimento': return pedidos.some((p) => (p.modoRecebimento === 'retirada' ? 'retirada' : 'entrega') === filtro.modo);
      default: return false;
    }
  });
}

export function validarFiltros(filtros = []) {
  if (!Array.isArray(filtros) || !filtros.length) throw recusa('Escolha pelo menos um filtro.', 'publico_sem_filtro');
  return filtros.map((filtro) => {
    const tipo = String(filtro?.tipo || '');
    if (!FILTROS_DO_SEGMENTO.includes(tipo)) throw recusa('Filtro inválido.', 'publico_filtro');
    if (tipo === 'comprou' || tipo === 'naoCompraHa' || tipo === 'carrinho') {
      const dias = Number(filtro.dias);
      if (![7, 15, 30, 60, 90, 180].includes(dias)) throw recusa('Período inválido.', 'publico_filtro');
      return { tipo, dias };
    }
    if (tipo === 'bairro') {
      const bairros = (Array.isArray(filtro.bairros) ? filtro.bairros : []).map((b) => String(b || '').trim()).filter(Boolean).slice(0, 50);
      if (!bairros.length) throw recusa('Escolha um bairro.', 'publico_filtro');
      return { tipo, bairros };
    }
    if (tipo === 'categoria') {
      const categoriaId = String(filtro.categoriaId || '').trim();
      if (!categoriaId || categoriaId.includes('/')) throw recusa('Escolha uma categoria.', 'publico_filtro');
      return { tipo, categoriaId };
    }
    if (tipo === 'gastoMedioAcima') {
      const valor = Number(filtro.valor);
      if (!Number.isFinite(valor) || valor < 0) throw recusa('Valor inválido.', 'publico_filtro');
      return { tipo, valor };
    }
    if (tipo === 'pagouCom') {
      if (!['pix', 'dinheiro', 'credito', 'debito'].includes(filtro.forma)) throw recusa('Forma de pagamento inválida.', 'publico_filtro');
      return { tipo, forma: filtro.forma };
    }
    if (!['entrega', 'retirada'].includes(filtro.modo)) throw recusa('Escolha entrega ou retirada.', 'publico_filtro');
    return { tipo, modo: filtro.modo };
  });
}

export class PublicoDasNotificacoes {
  constructor({ firestore, agora = () => new Date(), clientesDaLoja = null }) {
    this.firestore = firestore;
    this.agora = agora;
    this.clientesDaLoja = clientesDaLoja || new CarrinhoDoCliente({ firestore });
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  // A marca do app da loja (whitelabelId) quando ela tem app próprio; senão null (app Móbile).
  async marcaDaLoja(lojaId) {
    const documento = await this.loja(lojaId).get();
    if (!documento.exists) throw recusa('Loja não encontrada.', 'loja_nao_encontrada', 404);
    const marca = String(documento.data()?.whitelabelId || '').trim();
    return APPS_POR_WHITELABEL[marca.toLowerCase()] ? marca : null;
  }

  async pedidosDaLoja(lojaId) {
    const snapshot = await this.firestore.collection('PurchaseRequests').where('companyReference', '==', this.loja(lojaId)).get();
    return snapshot.docs.map((documento) => documento.data() || {});
  }

  // Tokens únicos do app da marca: { token, clientId }. Os gravados com `marca` e, das versões antigas do
  // app, que gravam sem `marca`, os de contas Users com whitelabelId da marca (a conta do cliente é
  // separada por marca, então não entra token de outra marca; revisão do passo 2, item 1).
  async tokensDaMarca(marca) {
    const [comMarca, contas] = await Promise.all([
      this.firestore.collection('FcmTokens').where('marca', '==', marca).get(),
      this.firestore.collection('Users').where('whitelabelId', '==', marca).select().get(),
    ]);
    const ids = contas.docs.map((documento) => documento.id);
    const lotes = [];
    for (let i = 0; i < ids.length; i += 30) lotes.push(ids.slice(i, i + 30));
    const respostas = await Promise.all(lotes.map((lote) => this.firestore.collection('FcmTokens').where('clientID', 'in', lote).get()));
    const semMarca = respostas.flatMap((snapshot) => snapshot.docs.map((documento) => documento.data() || {}))
      .filter((token) => !String(token.marca || '').trim());
    return unicos([...comMarca.docs.map((documento) => documento.data() || {}), ...semMarca]);
  }

  async tokensDosClientes(clientIds) {
    const marcasDeApp = new Set(Object.keys(APPS_POR_WHITELABEL));
    const ids = [...new Set(clientIds)];
    const lotes = [];
    for (let i = 0; i < ids.length; i += 30) lotes.push(ids.slice(i, i + 30));
    const respostas = await Promise.all(lotes.map((lote) => this.firestore.collection('FcmTokens').where('clientID', 'in', lote).get()));
    const dados = respostas.flatMap((snapshot) => snapshot.docs.map((documento) => documento.data() || {}));
    // App Móbile: fora os tokens de outra marca própria. Token sem marca (versão antiga do app) só entra se
    // a conta Users não for de app de marca: whitelabelId vazio ou o do app Móbile (revisão do passo 3, item 1).
    const semMarca = [...new Set(dados.filter((token) => !String(token.marca || '').trim()).map((token) => String(token.clientID || '').trim()).filter((id) => id && !id.includes('/')))];
    const contaDoMobile = new Set();
    for (let i = 0; i < semMarca.length; i += 300) {
      const contas = await this.firestore.getAll(...semMarca.slice(i, i + 300).map((id) => this.firestore.collection('Users').doc(id)));
      contas.forEach((conta) => {
        const marca = String(conta.exists ? conta.data()?.whitelabelId || '' : '').trim().toLowerCase();
        if (conta.exists && (!marca || marca === WHITELABEL_DO_APP_MOBILE)) contaDoMobile.add(conta.id);
      });
    }
    return unicos(dados.filter((token) => {
      const marca = String(token.marca || '').trim().toLowerCase();
      if (!marca) return contaDoMobile.has(String(token.clientID || '').trim());
      return !marcasDeApp.has(marca);
    }));
  }

  async categoriasDosProdutos(lojaId, clientes) {
    const ids = [...new Set(clientes.flatMap((c) => c.pedidos.flatMap((p) => (p.productsCart || []).map((item) => String(item?.product?.id || item?.productId || '')))).filter((id) => id && !id.includes('/')))];
    const mapa = new Map();
    for (let i = 0; i < ids.length; i += 300) {
      const referencias = ids.slice(i, i + 300).map((id) => this.loja(lojaId).collection('Products').doc(id));
      const documentos = await this.firestore.getAll(...referencias);
      documentos.forEach((documento) => { if (documento.exists) mapa.set(documento.id, String(documento.data()?.categoryId || '')); });
    }
    return mapa;
  }

  // Carrinhos da loja com pelo menos um item: clientId -> data do carrinho (createdAt).
  async carrinhosDaLoja(lojaId) {
    const snapshot = await this.firestore.collectionGroup('ShoppingCart').where('companyRef', '==', this.loja(lojaId)).get();
    const comItem = await Promise.all(snapshot.docs.map(async (documento) => {
      const itens = await documento.ref.collection('Items').limit(1).get();
      const clientId = documento.ref.parent.parent?.id || '';
      return !itens.empty && clientId ? [clientId, paraData(documento.data()?.createdAt) || new Date(0)] : null;
    }));
    const mapa = new Map();
    comItem.filter(Boolean).forEach(([clientId, data]) => {
      if (!mapa.has(clientId) || mapa.get(clientId) < data) mapa.set(clientId, data);
    });
    return mapa;
  }

  // Contas da marca (Users.whitelabelId) com token da marca: { id, nome }.
  // Contas da marca com token: { id, nome, telefone }. O telefone fica no Core (busca e 4 últimos dígitos).
  async contasDaMarcaComToken(marca) {
    const [tokens, contas] = await Promise.all([
      this.tokensDaMarca(marca),
      this.firestore.collection('Users').where('whitelabelId', '==', marca).select('name', 'phone').get(),
    ]);
    const comToken = new Set(tokens.map((t) => t.clientId));
    return contas.docs.filter((documento) => comToken.has(documento.id))
      .map((documento) => ({ id: documento.id, nome: String(documento.data()?.name || '').trim() || 'Cliente', telefone: digitos(documento.data()?.phone) }));
  }

  // Quem comprou na loja (app Móbile): { id, nome, telefone }. Telefone do cadastro (Users.phone) ou, sem
  // ele, o digitado na compra (clientePhoneNumber).
  async compradoresComTelefone(lojaId) {
    const clientes = clientesDosPedidos(await this.pedidosDaLoja(lojaId));
    const telefones = new Map();
    const ids = clientes.map((c) => c.id).filter((id) => !id.includes('/'));
    for (let i = 0; i < ids.length; i += 300) {
      const contas = await this.firestore.getAll(...ids.slice(i, i + 300).map((id) => this.firestore.collection('Users').doc(id)));
      contas.forEach((conta) => { if (conta.exists) telefones.set(conta.id, digitos(conta.data()?.phone)); });
    }
    return clientes.map((c) => ({
      id: c.id,
      nome: c.nome || 'Cliente',
      telefone: telefones.get(c.id) || digitos(c.pedidos.map((p) => p.clientePhoneNumber || p.clientPhone).find(Boolean)),
    }));
  }

  // Busca de "Clientes escolhidos": a mesma base da tela Clientes (quem comprou e quem nunca comprou), por
  // nome, telefone ou e-mail (Thay, 04/12). Devolve o nome, os 4 últimos dígitos e se tem aparelho para
  // receber (`recebe`); nunca o telefone nem o e-mail.
  async buscarClientes(lojaId, busca, { maximo = 20 } = {}) {
    const texto = semAcento(busca);
    const numeros = digitos(busca);
    if (texto.length < 2 && numeros.length < 4) return [];
    const marca = await this.marcaDaLoja(lojaId);
    const achados = (await this.clientesDaLoja.todosDaLoja(lojaId))
      .filter((c) => achaNaBusca(c, busca))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
      .slice(0, maximo);
    if (!achados.length) return [];
    const ids = achados.map((c) => c.userId);
    const tokens = marca ? (await this.tokensDaMarca(marca)).filter((t) => ids.includes(t.clientId)) : await this.tokensDosClientes(ids);
    const comAparelho = new Set(tokens.map((t) => t.clientId));
    return achados.map((c) => {
      const telefone = digitos(c.telefone);
      return { id: c.userId, nome: c.nome, final: telefone.length >= 4 ? telefone.slice(-4) : '', recebe: comAparelho.has(c.userId) };
    });
  }

  // { tipo: 'todos' | 'segmento' | 'clientes', filtros?, clientes? } -> { tokens, clientes, aparelhos, marca }.
  async publico(lojaId, { tipo = 'todos', filtros = [], clientes: escolhidos = [] } = {}) {
    const marca = await this.marcaDaLoja(lojaId);
    if (tipo === 'todos') {
      if (marca) {
        const tokens = await this.tokensDaMarca(marca);
        return resumo(tokens, marca);
      }
      const clientes = clientesDosPedidos(await this.pedidosDaLoja(lojaId));
      return resumo(await this.tokensDosClientes(clientes.map((c) => c.id)), marca);
    }
    if (tipo === 'clientes') {
      const ids = (Array.isArray(escolhidos) ? escolhidos : []).map((id) => String(id || '').trim()).filter((id) => id && !id.includes('/')).slice(0, 500);
      if (!ids.length) throw recusa('Escolha pelo menos um cliente.', 'publico_sem_cliente');
      const tokens = marca ? (await this.tokensDaMarca(marca)).filter((t) => ids.includes(t.clientId)) : await this.tokensDosClientes(ids);
      return resumo(tokens, marca);
    }
    if (tipo !== 'segmento') throw recusa('Público inválido.', 'publico_tipo');
    const validos = validarFiltros(filtros);
    const clientes = clientesDosPedidos(await this.pedidosDaLoja(lojaId));
    const categoriaDoProduto = validos.some((f) => f.tipo === 'categoria') ? await this.categoriasDosProdutos(lojaId, clientes) : new Map();
    const carrinhos = validos.some((f) => f.tipo === 'carrinho') ? await this.carrinhosDaLoja(lojaId) : new Map();
    // Quem tem carrinho e nunca comprou também entra na conta; os outros filtros pedem compra.
    const comPedido = new Set(clientes.map((c) => c.id));
    carrinhos.forEach((_data, clientId) => { if (!comPedido.has(clientId)) clientes.push({ id: clientId, nome: '', pedidos: [] }); });
    const agora = this.agora();
    const ids = clientes.filter((c) => passaNosFiltros(c, validos, { agora, categoriaDoProduto, carrinhos })).map((c) => c.id);
    if (!ids.length) return resumo([], marca);
    const tokens = marca ? (await this.tokensDaMarca(marca)).filter((t) => ids.includes(t.clientId)) : await this.tokensDosClientes(ids);
    return resumo(tokens, marca);
  }

  // Opções do Segmento: os bairros dos pedidos da loja. Os clientes vêm pela busca (buscarClientes).
  async opcoes(lojaId) {
    const clientes = clientesDosPedidos(await this.pedidosDaLoja(lojaId));
    const bairros = new Map();
    clientes.forEach((c) => c.pedidos.forEach((p) => {
      const bairro = String(p.address?.neighborhood || p.address?.bairro || '').trim();
      if (bairro) bairros.set(semAcento(bairro), bairro);
    }));
    return { bairros: [...bairros.values()].sort((a, b) => a.localeCompare(b, 'pt-BR')) };
  }
}

const digitos = (valor) => String(valor || '').replace(/\D/g, '');

// Cola B57-196b: `notificacao` (o app 1.0.45 grava 2) vai junto para o envio escolher a mensagem. Token
// repetido em dois documentos fica uma vez, com o maior valor.
function unicos(tokens) {
  const vistos = new Map();
  tokens.forEach((t) => {
    const token = String(t.token || '').trim();
    if (!token) return;
    const versao = Number(t.notificacao) || 0;
    const visto = vistos.get(token);
    if (!visto) vistos.set(token, { token, clientId: String(t.clientID || '').trim(), notificacao: versao });
    else if (versao > visto.notificacao) visto.notificacao = versao;
  });
  return [...vistos.values()];
}
function resumo(tokens, marca) {
  return { tokens, aparelhos: tokens.length, clientes: new Set(tokens.map((t) => t.clientId).filter(Boolean)).size, marca };
}
