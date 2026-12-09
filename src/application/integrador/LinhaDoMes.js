import { AppError } from '../../domain/errors/AppError.js';
import { diaEmSaoPaulo } from '../../domain/integrador/alteradosHoje.js';

// Cola 102, item 4: linha do tempo do mes do integrador na aba Integrador dos Logs. A funcao agendada
// registrarLinhaDoIntegrador (functions/linhaDoIntegrador.js) guarda o inicio e o fim de cada estado
// em estabelecimentos/{loja}/LinhaDoIntegrador/{aaaa-mm}; aqui so se le. O que nao tem trecho guardado
// a tela mostra como "Sem registro" (passado) ou "Ainda nao chegou" (depois de agora).
const ESTADOS = new Set(['normal', 'sem_arquivo', 'parado']);
const FORMATO_DO_MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALIDADE_DO_ESTADO_MS = 15 * 60 * 1000;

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

  // Cola 104, item 3: estado agora da linha para a faixa ({ estado, desde, em }). `desde` e a hora do
  // ultimo arquivo do Linear quando o estado e "sem_arquivo". Passada com mais de 15 min (a funcao roda a
  // cada 5) nao vale: estado null.
  async estadoAgora({ lojaId }) {
    const agora = this.clock();
    const controle = typeof this.repositorio.lerControle === 'function' ? await this.repositorio.lerControle({ lojaId }) : null;
    const em = emIso(controle?.ultimaPassadaEm);
    const recente = em && agora.getTime() - Date.parse(em) <= VALIDADE_DO_ESTADO_MS && Date.parse(em) <= agora.getTime() + 60 * 1000;
    if (!recente || !ESTADOS.has(controle.estadoAgora)) return { estado: null, desde: null, em, produtos: null, promocoes: null };
    const desde = controle.estadoAgora === 'sem_arquivo' ? emIso(controle.ultimoArquivoEm) : null;
    return {
      estado: controle.estadoAgora,
      desde,
      em,
      // Cola 117: caixa de status. Hora de CHEGADA do ultimo arquivo de produto e do ultimo de promocao
      // (gravadas pela funcao da linha) e se ja passaram 2 h uteis sem arquivo novo (regra da Cola 104).
      produtos: chegada(controle.produtosRecebidosEm, controle.produtosAlertaEm, agora),
      promocoes: chegada(controle.promocoesRecebidasEm, controle.promocoesAlertaEm, agora),
    };
  }
}

// { recebidosEm, alerta } de um tipo de arquivo; sem nenhum recebido, null.
function chegada(recebidos, alertaEm, agora) {
  const recebidosEm = emIso(recebidos);
  if (!recebidosEm) return null;
  const alerta = emIso(alertaEm);
  return { recebidosEm, alerta: Boolean(alerta) && agora.getTime() >= Date.parse(alerta) };
}
