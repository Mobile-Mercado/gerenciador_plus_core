import { AppError } from '../../domain/errors/AppError.js';
import { diaEmSaoPaulo } from '../../domain/integrador/alteradosHoje.js';

// Cola 102, item 4: linha do tempo do mes do integrador na aba Integrador dos Logs. A funcao agendada
// registrarLinhaDoIntegrador (functions/linhaDoIntegrador.js) guarda o inicio e o fim de cada estado
// em estabelecimentos/{loja}/LinhaDoIntegrador/{aaaa-mm}; aqui so se le. O que nao tem trecho guardado
// a tela mostra como "Sem registro" (passado) ou "Ainda nao chegou" (depois de agora).
const ESTADOS = new Set(['normal', 'sem_arquivo', 'parado']);
const FORMATO_DO_MES = /^\d{4}-(0[1-9]|1[0-2])$/;

function emIso(valor) {
  const data = typeof valor?.toDate === 'function' ? valor.toDate() : valor;
  return data instanceof Date && !Number.isNaN(data.getTime()) ? data.toISOString() : null;
}

export class LinhaDoMes {
  constructor({ repositorio, clock = () => new Date() }) {
    this.repositorio = repositorio;
    this.clock = clock;
  }

  async ler({ lojaId, mes = null }) {
    const agora = this.clock();
    const pedido = mes ?? diaEmSaoPaulo(agora).slice(0, 7);
    if (!FORMATO_DO_MES.test(pedido)) {
      throw new AppError('Mês inválido.', { statusCode: 400, code: 'mes_invalido' });
    }
    const dados = await this.repositorio.lerMes({ lojaId, mes: pedido });
    const segmentos = (Array.isArray(dados?.segmentos) ? dados.segmentos : [])
      .map((s) => ({ estado: s.estado, de: emIso(s.de), ate: emIso(s.ate) }))
      .filter((s) => ESTADOS.has(s.estado) && s.de && s.ate && s.ate > s.de);
    return { mes: pedido, agora: agora.toISOString(), segmentos };
  }
}
