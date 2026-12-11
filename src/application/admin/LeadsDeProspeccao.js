import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { cnpjValido } from '../../domain/cadastro/validacoes.js';
import { quandoIso } from './PedidosDeLoja.js';

// Admin > Jornada de entrada > Prospeccao (Thay, 11/12): leads cadastrados a mao pela equipe.
// Ficam em leads_de_prospeccao, separados da Jornada do app, para nao misturar os numeros.
export const COLECAO_LEADS_DE_PROSPECCAO = 'leads_de_prospeccao';
export const ORIGENS_DO_LEAD = Object.freeze(['facebook', 'youtube', 'google', 'instagram', 'outras']);
export const COLUNAS_DO_LEAD = Object.freeze(['contato', 'conversa', 'fechado']);

const somenteDigitos = (valor) => String(valor ?? '').replace(/\D/g, '');
const texto = (valor, limite) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, limite);

function recusa(campo, mensagem) {
  return new AppError(mensagem, { statusCode: 400, code: 'lead_invalido', details: { campo } });
}

// Nome e WhatsApp obrigatorios; CNPJ, quando vem, precisa ser valido.
export function dadosDoLead(entrada = {}) {
  const nome = texto(entrada.nome, 80);
  if (!nome) throw recusa('nome', 'Informe o nome.');
  const celular = somenteDigitos(entrada.celular);
  if (celular.length < 10 || celular.length > 11) throw recusa('celular', 'WhatsApp inválido. Use DDD e número.');
  const cnpj = somenteDigitos(entrada.cnpj);
  if (cnpj && !cnpjValido(cnpj)) throw recusa('cnpj', 'CNPJ inválido. Confira os 14 números.');
  const uf = texto(entrada.uf, 2).toUpperCase();
  if (uf && !/^[A-Z]{2}$/.test(uf)) throw recusa('uf', 'Estado inválido.');
  const origem = texto(entrada.origem, 20).toLowerCase();
  if (!ORIGENS_DO_LEAD.includes(origem)) throw recusa('origem', 'Escolha a origem.');
  return {
    nome,
    celular,
    empresa: texto(entrada.empresa, 120) || null,
    cnpj: cnpj || null,
    cidade: texto(entrada.cidade, 80) || null,
    uf: uf || null,
    origem,
    observacao: texto(entrada.observacao, 1000) || null,
  };
}

function linhaDoLead(documento) {
  const data = documento.data() || {};
  return {
    id: documento.id,
    nome: data.nome || null,
    celular: data.celular || null,
    empresa: data.empresa || null,
    cnpj: data.cnpj || null,
    cidade: data.cidade || null,
    uf: data.uf || null,
    origem: data.origem || 'outras',
    observacao: data.observacao || null,
    coluna: COLUNAS_DO_LEAD.includes(data.coluna) ? data.coluna : 'contato',
    criadoEm: quandoIso(data.criadoEm),
    atualizadoEm: quandoIso(data.atualizadoEm),
  };
}

export class LeadsDeProspeccao {
  constructor({ firestore, serverTimestamp = () => FieldValue.serverTimestamp() }) {
    this.firestore = firestore;
    this.serverTimestamp = serverTimestamp;
  }

  colecao() {
    return this.firestore.collection(COLECAO_LEADS_DE_PROSPECCAO);
  }

  async listar() {
    const snapshot = await this.colecao().get();
    return snapshot.docs.map(linhaDoLead)
      .sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')));
  }

  async criar(entrada, ator = {}) {
    const dados = dadosDoLead(entrada);
    const ref = this.colecao().doc();
    const agora = this.serverTimestamp();
    await ref.set({ ...dados, coluna: 'contato', criadoEm: agora, atualizadoEm: agora, criadoPor: ator.uid || null });
    return linhaDoLead(await ref.get());
  }

  async mudarColuna(id, coluna, ator = {}) {
    if (!COLUNAS_DO_LEAD.includes(coluna)) throw recusa('coluna', 'Coluna inválida.');
    const ref = this.colecao().doc(id);
    const atual = await ref.get();
    if (!atual.exists) throw new AppError('Lead não encontrado.', { statusCode: 404, code: 'lead_nao_encontrado' });
    await ref.update({ coluna, atualizadoEm: this.serverTimestamp(), atualizadoPor: ator.uid || null });
    return linhaDoLead(await ref.get());
  }
}
