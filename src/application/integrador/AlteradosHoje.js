import { AppError } from '../../domain/errors/AppError.js';
import { contarPartes, diaEmSaoPaulo, limitesDoDia } from '../../domain/integrador/alteradosHoje.js';

// Cola 100, item 6: "Alterados hoje" da faixa da aba Integrador, contado no Core (o integrador nao
// muda). A tela pergunta a cada minuto; o resultado de cada loja fica guardado por 60 s nesta
// instancia, para nao reler os itens do dia (milhares em dia de carga grande) a cada pergunta.
export const GUARDA_MS = 60_000;
// Cola 103, item 2: a lista "Hoje" e o cabecalho de cada dia pedem o mesmo numero da faixa para o dia
// dela. Dia que ja acabou nao muda mais: fica guardado por 10 min.
export const GUARDA_DO_DIA_PASSADO_MS = 10 * 60_000;
const FORMATO_DO_DIA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class AlteradosHoje {
  constructor({ repositorio, clock = () => new Date() }) {
    this.repositorio = repositorio;
    this.clock = clock;
    this.guardados = new Map();
  }

  async contar({ lojaId, dia: pedido = null }) {
    const agora = this.clock();
    const hoje = diaEmSaoPaulo(agora);
    const dia = pedido ?? hoje;
    if (!FORMATO_DO_DIA.test(dia) || dia > hoje) {
      throw new AppError('Dia inválido.', { statusCode: 400, code: 'dia_invalido' });
    }
    const chave = `${lojaId}/${dia}`;
    const guardado = this.guardados.get(chave);
    if (guardado && guardado.ate > agora.getTime()) return guardado.resposta;
    const { desde, ate } = limitesDoDia(dia);
    const itens = await this.repositorio.itensDesde({ lojaId, desde, ate });
    // Cola 102, item 2: o total e a divisao por preco, estoque e situacao (produtos distintos).
    const partes = contarPartes(itens);
    const resposta = { dia, alterados: partes.total, preco: partes.preco, estoque: partes.estoque, situacao: partes.situacao };
    if (this.guardados.size > 2000) this.guardados.clear();
    this.guardados.set(chave, { resposta, ate: agora.getTime() + (dia === hoje ? GUARDA_MS : GUARDA_DO_DIA_PASSADO_MS) });
    return resposta;
  }
}
