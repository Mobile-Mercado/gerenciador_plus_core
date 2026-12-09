import { AppError } from '../../domain/errors/AppError.js';
import instalacoesApp from '../../../functions/instalacoesApp.js';

const { APPS_POR_WHITELABEL } = instalacoesApp;
// Thay, 03/12: "Sem compra" na tela Clientes, para acoes de marketing. Guardada por 10 minutos por loja.
const GUARDA_DOS_SEM_COMPRA_MS = 10 * 60 * 1000;
const CAMPOS_DO_CADASTRO = ['name', 'nome', 'email', 'phone', 'telefone', 'cpf', 'birthDate', 'birthday', 'dateOfBirth', 'dataNascimento', 'createAt', 'createdAt', 'provedoresDeLogin'];

// Tela Clientes do Gerenciador Web (mockup "Perfil do cliente" aprovado em 03/12): a secao "Carrinho
// agora" da gaveta do cliente. O carrinho fica em Users/{cliente}/ShoppingCart (um por loja, com
// companyRef) e os itens em Items; o painel nao le carrinhos (regras liberam so o dono), entao a leitura
// passa por aqui, so do cliente pedido e so na loja de quem chama.
const paraData = (valor) => {
  const data = typeof valor?.toDate === 'function' ? valor.toDate() : (valor ? new Date(valor) : null);
  return data && !Number.isNaN(data.getTime()) ? data : null;
};

// Busca de clientes igual em todo o Gerenciador (Thay, 04/12: "em qualquer lugar que eu busca-los devo
// encontra-los"): nome sem acento, e-mail ou digitos do telefone (4 ou mais).
const semAcentoNaBusca = (texto) => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
export function achaNaBusca(cliente, busca) {
  const texto = semAcentoNaBusca(busca);
  const numeros = String(busca || '').replace(/\D/g, '');
  if (!texto) return true;
  if (numeros.length >= 4 && String(cliente.telefone || '').replace(/\D/g, '').includes(numeros)) return true;
  if (texto.length < 2) return false;
  return semAcentoNaBusca(cliente.nome).includes(texto) || String(cliente.email || '').toLowerCase().includes(texto);
}

// Thay, 09/12: coluna "Sem abrir o app" da tela Clientes. A ultima atividade vem do Firebase Auth
// (lastRefreshTime: o token renovado ao abrir o app com a conta, vale a cada hora; sem ele, o
// lastSignInTime). Dias de calendario em Brasilia: 0 e hoje. Sem conta no Auth, null.
const BRASILIA_MS = -3 * 3600000;
const LOTE_DO_AUTH = 100;
export const MAXIMO_POR_CONSULTA_SEM_ABRIR = 100;
export function diasSemAbrir(ultimaAtividade, agora = Date.now()) {
  const quando = paraData(ultimaAtividade);
  if (!quando) return null;
  const dia = (ms) => Math.floor((ms + BRASILIA_MS) / 86400000);
  return Math.max(0, dia(agora) - dia(quando.getTime()));
}

export class CarrinhoDoCliente {
  constructor({ firestore, auth = null, agora = () => Date.now() }) {
    this.firestore = firestore;
    this.auth = auth;
    this.agora = agora;
    this.guardados = new Map();
  }

  // Thay, 09/12: dias sem abrir o app de ate 100 clientes da loja (a pagina da tela). So de quem e
  // cliente desta loja (a mesma base da tela); os outros ids ficam de fora. { userId: dias ou null }.
  async semAbrirOApp(lojaId, userIds = []) {
    const pedidos = [...new Set(userIds.map(String).filter(Boolean))].slice(0, MAXIMO_POR_CONSULTA_SEM_ABRIR);
    if (!pedidos.length || !this.auth) return {};
    const daLoja = new Set((await this.todosDaLoja(lojaId)).map((cliente) => cliente.userId));
    const ids = pedidos.filter((id) => daLoja.has(id));
    if (!ids.length) return {};
    const usuarios = await this.firestore.getAll(...ids.map((id) => this.firestore.collection('Users').doc(id)));
    const uidPorId = new Map();
    usuarios.forEach((usuario) => {
      const uid = usuario.exists ? String(usuario.data()?.userAuthId || '').trim() : '';
      if (uid) uidPorId.set(usuario.id, uid);
    });
    const uids = [...new Set(uidPorId.values())];
    const atividadePorUid = new Map();
    for (let inicio = 0; inicio < uids.length; inicio += LOTE_DO_AUTH) {
      const { users = [] } = await this.auth.getUsers(uids.slice(inicio, inicio + LOTE_DO_AUTH).map((uid) => ({ uid })));
      users.forEach((usuario) => atividadePorUid.set(usuario.uid, usuario.metadata?.lastRefreshTime || usuario.metadata?.lastSignInTime || null));
    }
    const agora = this.agora();
    return Object.fromEntries(ids.map((id) => [id, diasSemAbrir(atividadePorUid.get(uidPorId.get(id)), agora)]));
  }

  // Quem tem cadastro e nunca fez pedido nesta loja: no app proprio da loja (Users.whitelabelId da marca),
  // todos os cadastros da marca; em qualquer loja, quem tem carrinho com item nela. Quem ja comprou vem do
  // ResumoClientes (a lista da tela). Devolve { clientes: [{ userId, nome, email, telefone, cpf,
  // aniversario, cadastroEm, provedoresDeLogin, carrinhoDesde }], carrinhos: { userId: ISO ou null } } (todos
  // com carrinho com item nesta loja).
  async semCompra(lojaId) {
    const guardado = this.guardados.get(lojaId);
    if (guardado && guardado.ate > this.agora()) return guardado.valor;
    const loja = this.firestore.collection('estabelecimentos').doc(lojaId);
    const [documento, resumos, carrinhos] = await Promise.all([
      loja.get(),
      loja.collection('ResumoClientes').get(),
      this.firestore.collectionGroup('ShoppingCart').where('companyRef', '==', loja).get(),
    ]);
    if (!documento.exists) throw new AppError('Loja não encontrada.', { statusCode: 404, code: 'loja_nao_encontrada' });
    const compraram = new Set();
    resumos.docs.forEach((bloco) => Object.entries(bloco.data()?.clientes || {}).forEach(([chave, cliente]) => {
      compraram.add(String(chave));
      if (cliente?.userId) compraram.add(String(cliente.userId));
    }));
    const marca = String(documento.data()?.whitelabelId || '').trim();
    const cadastros = new Map();
    if (APPS_POR_WHITELABEL[marca.toLowerCase()]) {
      const daMarca = await this.firestore.collection('Users').where('whitelabelId', '==', marca).select(...CAMPOS_DO_CADASTRO).get();
      daMarca.docs.forEach((usuario) => { if (!compraram.has(usuario.id)) cadastros.set(usuario.id, usuario.data() || {}); });
    }
    // Carrinho com item nesta loja, de quem nunca comprou nela (inclui o app Mobile de varias lojas).
    const carrinhoDesde = new Map();
    // Thay, 03/12 (filtro "Deixaram produtos no carrinho"): todos com carrinho com item, inclusive quem comprou.
    const todosOsCarrinhos = {};
    await Promise.all(carrinhos.docs.map(async (carrinho) => {
      const userId = carrinho.ref.parent.parent?.id || '';
      if (!userId) return;
      const itens = await carrinho.ref.collection('Items').limit(1).get();
      if (itens.empty) return;
      const dados = carrinho.data() || {};
      const data = paraData(dados.updatedAt) || paraData(dados.createdAt);
      const atual = todosOsCarrinhos[userId];
      todosOsCarrinhos[userId] = data && (!atual || atual < data.toISOString()) ? data.toISOString() : (atual || null);
      if (compraram.has(userId)) return;
      if (data && (!carrinhoDesde.has(userId) || carrinhoDesde.get(userId) < data)) carrinhoDesde.set(userId, data);
      if (!carrinhoDesde.has(userId)) carrinhoDesde.set(userId, null);
    }));
    const faltam = [...carrinhoDesde.keys()].filter((id) => !cadastros.has(id));
    if (faltam.length) {
      const lidos = await this.firestore.getAll(...faltam.map((id) => this.firestore.collection('Users').doc(id)));
      lidos.forEach((usuario) => { if (usuario.exists) cadastros.set(usuario.id, usuario.data() || {}); });
    }
    const clientes = [...cadastros.entries()].map(([userId, u]) => ({
      userId,
      nome: String(u.name || u.nome || '').trim() || 'Cliente sem nome',
      email: u.email || '',
      telefone: u.phone || u.telefone || '',
      cpf: u.cpf || '',
      aniversario: paraData(u.birthDate || u.birthday || u.dateOfBirth || u.dataNascimento)?.toISOString() || null,
      cadastroEm: paraData(u.createAt || u.createdAt)?.toISOString() || null,
      provedoresDeLogin: Array.isArray(u.provedoresDeLogin) ? u.provedoresDeLogin : [],
      carrinhoDesde: carrinhoDesde.get(userId)?.toISOString() || null,
    }));
    const valor = { clientes, carrinhos: todosOsCarrinhos };
    if (this.guardados.size > 200) this.guardados.clear();
    this.guardados.set(lojaId, { valor, ate: this.agora() + GUARDA_DOS_SEM_COMPRA_MS });
    return valor;
  }

  // Todos os clientes da loja, a mesma base da tela Clientes: quem comprou (ResumoClientes) e quem nunca
  // comprou (semCompra). [{ userId, nome, telefone, email, comprou }].
  async todosDaLoja(lojaId) {
    const loja = this.firestore.collection('estabelecimentos').doc(lojaId);
    const [resumos, { clientes: semCompra }] = await Promise.all([loja.collection('ResumoClientes').get(), this.semCompra(lojaId)]);
    const porId = new Map();
    // Sem userId (cliente so do pedido, sem cadastro) nao entra: nao ha a quem mandar.
    resumos.docs.forEach((bloco) => Object.values(bloco.data()?.clientes || {}).forEach((cliente) => {
      const userId = String(cliente?.userId || '');
      if (!userId || porId.has(userId)) return;
      porId.set(userId, { userId, nome: String(cliente?.nome || '').trim() || 'Cliente', telefone: String(cliente?.telefone || ''), email: String(cliente?.email || ''), comprou: true });
    }));
    semCompra.forEach((cliente) => {
      if (!porId.has(cliente.userId)) porId.set(cliente.userId, { userId: cliente.userId, nome: cliente.nome, telefone: String(cliente.telefone || ''), email: String(cliente.email || ''), comprou: false });
    });
    return [...porId.values()];
  }

  // { itens: [{ nome, quantidade }], desde: ISO da data mais recente do carrinho ou null }.
  async doCliente(lojaId, clienteId) {
    const id = String(clienteId || '').trim();
    if (!id || id.length > 128 || id.includes('/')) throw new AppError('Cliente inválido.', { statusCode: 400, code: 'cliente_invalido' });
    const loja = this.firestore.collection('estabelecimentos').doc(lojaId);
    const carrinhos = await this.firestore.collection('Users').doc(id).collection('ShoppingCart').where('companyRef', '==', loja).get();
    const itens = [];
    let desde = null;
    for (const carrinho of carrinhos.docs) {
      const dados = carrinho.data() || {};
      // eslint-disable-next-line no-await-in-loop
      const lidos = await carrinho.ref.collection('Items').get();
      lidos.docs.forEach((item) => {
        const linha = item.data() || {};
        const nome = String(linha.product?.name || linha.name || '').trim();
        const quantidade = Number(linha.quantity) || 1;
        if (nome) itens.push({ nome, quantidade });
      });
      const data = paraData(dados.updatedAt) || paraData(dados.createdAt);
      if (lidos.docs.length && data && (!desde || data > desde)) desde = data;
    }
    return { itens, desde: desde ? desde.toISOString() : null };
  }
}
