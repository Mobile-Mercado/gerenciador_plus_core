import { AppError } from '../../domain/errors/AppError.js';

// Recursos contratados (Thay, 03/12; mockup "Banners do Gerenciador Web"): quase tudo no painel pode ser
// contratado a parte. O lojista contrata pelo Gerenciador Web (Ajustes > Plano e cobranca, ou no proprio
// lugar do recurso) e o recurso liga na hora; a cobranca comeca no dia 1o do mes seguinte. A Mobile, no
// Admin, edita o preco de cada recurso, liga ou desliga por loja, escolhe como cada loja comeca na virada
// e da bonus gratis ate uma data (no dia seguinte volta a cobrar sozinho). O que o Admin faz nao aparece
// para a loja (fica no historico do recurso, so lido pelo Admin).
// Preco padrao R$ 1,00 por mes ate o Thay editar no Admin. Os que ainda nao da para travar ficam "em breve".
export const PRECO_PADRAO = 1;
export const RECURSOS = Object.freeze([
  Object.freeze({ id: 'bannersComIa', nome: 'Banners com IA', cobranca: 'uso', descricao: 'Gerar, ajustar e criar banners com IA. R$ 1,00, R$ 2,00 ou R$ 3,00 por geração (Rápida, Média, Alta), com 3 opções.' }),
  Object.freeze({ id: 'popup', nome: 'Popup', cobranca: 'mes', descricao: 'Um banner por cima da Início quando o cliente entra no app.' }),
  Object.freeze({ id: 'cupons', nome: 'Cupons', cobranca: 'mes', descricao: 'Cupons de desconto para os clientes do app.' }),
  Object.freeze({ id: 'agendamento', nome: 'Agenda de horário', cobranca: 'mes', descricao: 'O cliente escolhe o dia e a janela de entrega ou retirada.' }),
  Object.freeze({ id: 'buscas', nome: 'Relatório de buscas de clientes', cobranca: 'mes', descricao: 'O que os clientes procuram no app e não encontram.' }),
  Object.freeze({ id: 'resumoDoMes', nome: 'Relatório da gestão pessoal', cobranca: 'mes', descricao: 'Resumo de compras do mês para o cliente, no menu do app.' }),
  Object.freeze({ id: 'listaDeCompras', nome: 'Lista de compras', cobranca: 'mes', emBreve: true, descricao: 'Lista de compras do cliente no app.' }),
  // Thay, 03/12: em breve para todas as lojas, mas o Admin pode liberar antes numa loja (Zero Grau), com
  // bonus. O lojista continua sem contratar ate o lancamento (tirar o emBreve quando o preco for definido).
  Object.freeze({ id: 'notificacoesClientes', nome: 'Notificações para clientes', cobranca: 'mes', emBreve: true, liberavelAntes: true, descricao: 'Notificações da loja no celular dos clientes, enviadas pelo lojista.' }),
  Object.freeze({ id: 'relatorioParaClientes', nome: 'Relatório para clientes', cobranca: 'mes', emBreve: true, descricao: 'Relatórios enviados aos clientes da loja.' }),
]);
const POR_ID = new Map(RECURSOS.map((recurso) => [recurso.id, recurso]));
const CATALOGO = { colecao: 'configuracoes', doc: 'recursos' };

function recusa(mensagem, code, statusCode = 400) {
  return new AppError(mensagem, { statusCode, code });
}

const dia = (data) => new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate()));
export const primeiroDoMesSeguinte = (agora = new Date()) => new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 1));
const iso = (valor) => {
  const data = typeof valor?.toDate === 'function' ? valor.toDate() : (valor ? new Date(valor) : null);
  return data && !Number.isNaN(data.getTime()) ? data.toISOString() : null;
};

// Situacao efetiva de um recurso numa loja. `registro`: recursos.{id} da loja (ou nada); `usaHoje`: a
// loja ja usava o recurso antes da virada.
export function situacaoDoRecurso(recurso, registro, { usaHoje = false, agora = new Date() } = {}) {
  // Em breve, salvo na loja em que o Admin liberou antes do lancamento (liberadoAntes).
  if (recurso.emBreve && !(recurso.liberavelAntes && registro?.liberadoAntes)) return { situacao: 'emBreve', ligado: false };
  const bonusAte = registro?.bonusAte ? new Date(registro.bonusAte) : null;
  if (registro?.situacao === 'desligado') return { situacao: 'desligado', ligado: false };
  if (bonusAte && dia(agora) <= dia(bonusAte)) return { situacao: 'bonus', ligado: true, bonusAte: bonusAte.toISOString() };
  // Bonus vencido: volta a cobrar sozinho no dia seguinte.
  if (bonusAte) return { situacao: 'contratado', ligado: true, cobrancaDesde: new Date(dia(bonusAte).getTime() + 86400000).toISOString() };
  if (registro?.situacao === 'contratado') return { situacao: 'contratado', ligado: true, cobrancaDesde: registro.cobrancaDesde || null };
  // Virada: quem ja usava comeca como a Mobile escolheu no Admin; sem escolha, contratado.
  if (usaHoje) return { situacao: 'contratado', ligado: true, cobrancaDesde: primeiroDoMesSeguinte(agora).toISOString(), virada: true };
  return { situacao: 'livre', ligado: false };
}

export class RecursosDaLoja {
  constructor({ firestore, serverTimestamp = () => new Date(), agora = () => new Date() }) {
    this.firestore = firestore;
    this.serverTimestamp = serverTimestamp;
    this.agora = agora;
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  async precos() {
    const documento = await this.firestore.collection(CATALOGO.colecao).doc(CATALOGO.doc).get();
    const salvos = documento.exists ? (documento.data()?.precos || {}) : {};
    return Object.fromEntries(RECURSOS.map((recurso) => [recurso.id, Number.isFinite(Number(salvos[recurso.id])) ? Number(salvos[recurso.id]) : PRECO_PADRAO]));
  }

  // Quem ja usava antes da virada.
  async usaHoje(lojaId, data) {
    const ref = this.loja(lojaId);
    const [cupons, popups] = await Promise.all([
      this.firestore.collection('Coupons').where('establishmentIds', 'array-contains', lojaId).limit(1).get().catch(() => null),
      ref.collection('Banners').where('type', '==', 'popup').limit(1).get().catch(() => null),
    ]);
    return {
      cupons: Boolean(cupons && !cupons.empty),
      popup: Boolean(popups && !popups.empty),
      agendamento: data.scheduling?.contracted === true,
      buscas: true,
      resumoDoMes: data.featureFlags?.resumoDoMes === true,
      bannersComIa: false,
    };
  }

  async listar(lojaId, { paraAdmin = false } = {}) {
    const documento = await this.loja(lojaId).get();
    if (!documento.exists) throw recusa('Loja não encontrada.', 'loja_nao_encontrada', 404);
    const data = documento.data() || {};
    const [precos, usa] = await Promise.all([this.precos(), this.usaHoje(lojaId, data)]);
    const agora = this.agora();
    return RECURSOS.map((recurso) => {
      const registro = data.recursos?.[recurso.id] || null;
      const situacao = situacaoDoRecurso(recurso, registro, { usaHoje: usa[recurso.id] === true, agora });
      const item = { id: recurso.id, nome: recurso.nome, descricao: recurso.descricao, cobranca: recurso.cobranca, preco: precos[recurso.id], emBreve: recurso.emBreve === true, liberavelAntes: recurso.liberavelAntes === true, ...situacao };
      if (paraAdmin) {
        item.usaHoje = usa[recurso.id] === true;
        item.virada = registro?.virada || null;
        item.historico = (registro?.historico || []).slice(-20).reverse();
      }
      return item;
    });
  }

  // Solucoes e receitas (Admin, mockup aprovado em 12/12/2026): quantas lojas tem cada recurso ligado e,
  // no Agendamento, a chave de cada loja. Le cada loja uma vez, mais as duas consultas de usaHoje (limit 1).
  async usoEmTodasAsLojas() {
    const snapshot = await this.firestore.collection('estabelecimentos').get();
    const agora = this.agora();
    const lojas = Object.fromEntries(RECURSOS.map((recurso) => [recurso.id, 0]));
    const agendamento = [];
    for (const documento of snapshot.docs) {
      const data = documento.data() || {};
      // eslint-disable-next-line no-await-in-loop
      const usa = await this.usaHoje(documento.id, data);
      RECURSOS.forEach((recurso) => {
        const situacao = situacaoDoRecurso(recurso, data.recursos?.[recurso.id] || null, { usaHoje: usa[recurso.id] === true, agora });
        if (situacao.ligado) lojas[recurso.id] += 1;
        if (recurso.id === 'agendamento') {
          agendamento.push({
            lojaId: documento.id,
            nome: data.fantasyName || data.name || data.nomeEstabelecimento || documento.id,
            contratado: situacao.ligado,
            ligadoPelaLoja: data.scheduling?.enabled === true,
          });
        }
      });
    }
    agendamento.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return { lojas, agendamento, lojasLidas: snapshot.docs.length };
  }

  async ligado(lojaId, recursoId) {
    const lista = await this.listar(lojaId);
    return lista.find((item) => item.id === recursoId)?.ligado === true;
  }

  async exigir(lojaId, recursoId) {
    if (!(await this.ligado(lojaId, recursoId))) {
      const nome = POR_ID.get(recursoId)?.nome || 'Este recurso';
      throw recusa(`${nome} não está contratado. Contrate em Ajustes › Plano e cobrança.`, 'recurso_nao_contratado', 409);
    }
  }

  // Efeitos nas chaves que o app e o painel ja leem.
  efeitos(recursoId, ligado) {
    if (recursoId === 'agendamento') return ligado ? { 'scheduling.contracted': true } : { 'scheduling.contracted': false, 'scheduling.enabled': false };
    if (recursoId === 'resumoDoMes') return { 'featureFlags.resumoDoMes': ligado };
    return {};
  }

  async gravar(lojaId, recursoId, campos, registroDoHistorico) {
    const documento = await this.loja(lojaId).get();
    if (!documento.exists) throw recusa('Loja não encontrada.', 'loja_nao_encontrada', 404);
    const atual = documento.data()?.recursos?.[recursoId] || {};
    const historico = [...(atual.historico || []), { ...registroDoHistorico, em: this.agora().toISOString() }].slice(-50);
    const novo = { ...atual, ...campos, historico, atualizadoEm: this.agora().toISOString() };
    Object.keys(novo).forEach((chave) => { if (novo[chave] === undefined || novo[chave] === null) delete novo[chave]; });
    return { novo, atualizacao: { [`recursos.${recursoId}`]: novo, updatedAt: this.serverTimestamp() } };
  }

  // Lojista: contratar liga na hora; a cobranca comeca no 1o dia do mes seguinte.
  async contratar(lojaId, recursoId, ator = {}) {
    const recurso = POR_ID.get(recursoId);
    if (!recurso) throw recusa('Recurso não encontrado.', 'recurso_nao_encontrado', 404);
    if (recurso.emBreve) throw recusa(`${recurso.nome} ainda não está disponível.`, 'recurso_em_breve', 409);
    const cobrancaDesde = primeiroDoMesSeguinte(this.agora()).toISOString();
    const { atualizacao } = await this.gravar(lojaId, recursoId, { situacao: 'contratado', cobrancaDesde, bonusAte: null }, { acao: 'contratou', por: ator.email || ator.uid || null, origem: 'loja' });
    await this.loja(lojaId).update({ ...atualizacao, ...this.efeitos(recursoId, true) });
    return (await this.listar(lojaId)).find((item) => item.id === recursoId);
  }

  // Admin: ligar/desligar, bonus ate uma data (ou sem bonus) e a escolha da virada.
  async alterarNoAdmin(lojaId, recursoId, { ligado, bonusAte, virada } = {}, ator = {}) {
    const recurso = POR_ID.get(recursoId);
    if (!recurso) throw recusa('Recurso não encontrado.', 'recurso_nao_encontrado', 404);
    if (recurso.emBreve && !recurso.liberavelAntes) throw recusa(`${recurso.nome} ainda não está disponível.`, 'recurso_em_breve', 409);
    const campos = {};
    // Antes do lancamento, ligar ou dar bonus libera o recurso so nesta loja.
    const liberarAntes = recurso.emBreve && (ligado === true || (bonusAte !== undefined && bonusAte !== null));
    const historico = { por: ator.email || ator.uid || null, origem: 'admin' };
    let efeito = null;
    if (bonusAte !== undefined) {
      if (bonusAte === null) { campos.bonusAte = null; historico.acao = 'tirou o bônus'; } else {
        const data = new Date(`${String(bonusAte).slice(0, 10)}T12:00:00Z`);
        if (Number.isNaN(data.getTime())) throw recusa('Data do bônus inválida.', 'recurso_bonus_data');
        campos.bonusAte = data.toISOString();
        campos.situacao = 'contratado';
        historico.acao = `bônus grátis até ${String(bonusAte).slice(0, 10)}`;
        efeito = true;
      }
    }
    if (virada !== undefined) {
      if (!['contratado', 'bonus'].includes(virada)) throw recusa('Escolha inválida.', 'recurso_virada');
      campos.virada = virada;
      if (virada === 'contratado') { campos.situacao = 'contratado'; campos.cobrancaDesde = primeiroDoMesSeguinte(this.agora()).toISOString(); }
      historico.acao = `virada: começa ${virada === 'bonus' ? 'com bônus' : 'contratado'}`;
      efeito = true;
    }
    if (ligado !== undefined) {
      campos.situacao = ligado ? 'contratado' : 'desligado';
      if (ligado) campos.cobrancaDesde = primeiroDoMesSeguinte(this.agora()).toISOString(); else campos.bonusAte = null;
      historico.acao = ligado ? 'ligou' : 'desligou';
      efeito = ligado === true;
    }
    if (liberarAntes) campos.liberadoAntes = true;
    const { atualizacao } = await this.gravar(lojaId, recursoId, campos, historico);
    await this.loja(lojaId).update({ ...atualizacao, ...(efeito === null ? {} : this.efeitos(recursoId, efeito)) });
    return (await this.listar(lojaId, { paraAdmin: true })).find((item) => item.id === recursoId);
  }

  async salvarPrecos(precos = {}) {
    const limpos = {};
    Object.entries(precos).forEach(([id, valor]) => {
      if (!POR_ID.has(id)) return;
      const numero = Number(valor);
      if (!Number.isFinite(numero) || numero < 0 || numero > 100000) throw recusa('Preço inválido.', 'recurso_preco');
      limpos[id] = Math.round(numero * 100) / 100;
    });
    await this.firestore.collection(CATALOGO.colecao).doc(CATALOGO.doc).set({ precos: limpos, atualizadoEm: this.serverTimestamp() }, { merge: true });
    return this.precos();
  }

  // Uso do mes (banners com IA): o lojista ve sem o custo em dolar; o Admin ve com.
  async usoDoMes(lojaId, { paraAdmin = false } = {}) {
    const agora = this.agora();
    const inicio = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));
    const snapshot = await this.loja(lojaId).collection('UsoDeRecursos').where('criadoEm', '>=', inicio).orderBy('criadoEm', 'desc').get();
    const itens = snapshot.docs.map((documento) => {
      const data = documento.data() || {};
      const item = { id: documento.id, descricao: data.descricao || '', valor: Number(data.valor) || 0, por: data.porNome || data.por || '', criadoEm: iso(data.criadoEm) };
      if (paraAdmin) item.custoUsd = data.custoUsd ?? null;
      return item;
    });
    return { mes: inicio.toISOString(), itens, total: itens.reduce((soma, item) => soma + item.valor, 0) };
  }
}
