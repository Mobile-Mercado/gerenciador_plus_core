import { JANELA_24H_MS, resumoDas24h } from '../../domain/integrador/ultimas24h.js';

// Cola AUD-01, item A36: numeros do card "Integrador · 24 h" da Home, pelos itens das cargas das
// ultimas 24 h (le no Core, em paginas, so os campos da contagem: FirestoreAlteradosHojeRepository).
// O resultado de cada loja fica guardado 60 s nesta instancia, como o "Alterados hoje".
export const GUARDA_24H_MS = 60_000;

export class Integrador24h {
  constructor({ repositorio, clock = () => new Date() }) {
    this.repositorio = repositorio;
    this.clock = clock;
    this.guardados = new Map();
  }

  async contar({ lojaId }) {
    const agora = this.clock();
    const guardado = this.guardados.get(lojaId);
    if (guardado && guardado.ate > agora.getTime()) return guardado.resposta;
    const desde = new Date(agora.getTime() - JANELA_24H_MS);
    const itens = await this.repositorio.itensDesde({ lojaId, desde });
    const resposta = { desde: desde.toISOString(), ...resumoDas24h(itens) };
    if (this.guardados.size > 2000) this.guardados.clear();
    this.guardados.set(lojaId, { resposta, ate: agora.getTime() + GUARDA_24H_MS });
    return resposta;
  }
}
