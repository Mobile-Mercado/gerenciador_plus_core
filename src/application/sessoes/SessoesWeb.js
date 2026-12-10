import { randomUUID } from 'node:crypto';
import { AppError } from '../../domain/errors/AppError.js';
import { navegadorDoAgente, nomeAutomatico, sistemaDoAgente } from '../../domain/sessoes/navegadorDoAgente.js';

// Item 5.10 "Acessos conectados" (aprovado pelo Thay em 20/11; plano construcao-acessos-conectados.md).
// Cada navegador tem uma sessao propria (sessaoId no localStorage, igual em todas as abas). O
// Gerenciador Web registra a sessao, manda X-Sessao em toda chamada e um sinal a cada 30 s; o Admin
// da plataforma lista por IP, renomeia, nomeia IP e encerra (uma, todas de um IP, todas da loja).
// Sessao encerrada ou apagada responde 401 sessao_encerrada e o navegador volta ao login.

export const DIAS_SEM_USO = 7;
// Quanto tempo o Core guarda, por instancia, se a sessao esta ativa. Com o sinal de 30 s do
// navegador, o "Sair" do Admin vale em ate 30 s mesmo com outra instancia guardando a resposta.
export const GUARDA_DA_SITUACAO_MS = 10_000;
// ultimoUso so e gravado de novo depois deste intervalo (o sinal chega a cada 30 s por aba).
export const ULTIMO_USO_A_CADA_MS = 60_000;
export const MOTIVO_ADMIN = 'admin';
export const MOTIVO_SEM_USO = 'sem_uso_7_dias';

const FORMATO_DO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORMATO_DO_RETRATO = /^[0-9a-f]{64}$/i;
const NOME_MAXIMO = 40;

// Aparelhos por usuario (mockup "Aparelhos por usuário" aprovado em 03/12; plano confirmado pelo Thay):
// o primeiro navegador de cada usuario na loja entra liberado; os seguintes entram "aguardando", a nao
// ser que o usuario tenha "Permitir mais de um aparelho". O dono libera, recusa ou desconecta em
// Usuarios e permissoes. Virada: sessao sem o campo liberacao (as de antes) conta como liberada, e o
// usuario que ja tem mais de um navegador liberado ganha a permissao ligada. So no Gerenciador Web.
export const LIBERADA = 'liberada';
export const AGUARDANDO = 'aguardando';
export const MOTIVO_RECUSADO = 'recusado';
export const MOTIVO_DESCONECTADO = 'desconectado_pelo_dono';
const liberacaoDe = (sessao) => sessao?.liberacao || LIBERADA;

export function aparelhoAguardando() {
  return new AppError('Aparelho aguardando liberação. Peça ao responsável da loja para liberar.', { statusCode: 403, code: 'aparelho_aguardando' });
}

// Cidade aproximada pelo IP (Thay, 03/12): servico gratuito, so na primeira entrada do navegador. Falhou
// ou demorou, segue sem cidade.
export function criarCidadeDoIp({ fetcher = globalThis.fetch, tempoMaximoMs = 2500 } = {}) {
  return async (ip) => {
    if (!ip || !fetcher || /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fc|fd)/i.test(ip)) return null;
    const controle = typeof AbortController === 'function' ? new AbortController() : null;
    const prazo = setTimeout(() => controle?.abort(), tempoMaximoMs);
    try {
      const resposta = await fetcher(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,region_code`, { signal: controle?.signal });
      const dados = await resposta.json();
      if (!dados?.success || !dados.city) return null;
      return [dados.city, dados.region_code].filter(Boolean).join(', ').slice(0, 80);
    } catch {
      return null;
    } finally {
      clearTimeout(prazo);
    }
  };
}

export function sessaoEncerrada() {
  return new AppError('Este acesso foi encerrado. Entre novamente.', { statusCode: 401, code: 'sessao_encerrada' });
}

function lojaValida(lojaId) {
  const id = typeof lojaId === 'string' ? lojaId.trim() : '';
  if (!id || id.length > 120 || id.includes('/')) {
    throw new AppError('Loja inválida.', { statusCode: 400, code: 'loja_invalida' });
  }
  return id;
}

export function idValido(sessaoId) {
  return typeof sessaoId === 'string' && FORMATO_DO_ID.test(sessaoId);
}

function ipValido(ip) {
  const texto = typeof ip === 'string' ? ip.trim() : '';
  if (!texto || texto.length > 64 || texto.includes('/')) {
    throw new AppError('IP inválido.', { statusCode: 400, code: 'ip_invalido' });
  }
  return texto;
}

function nomeOuNull(nome) {
  if (nome === null || nome === undefined) return null;
  if (typeof nome !== 'string') throw new AppError('Nome inválido.', { statusCode: 400, code: 'nome_invalido' });
  const texto = nome.replace(/\s+/g, ' ').trim();
  if (texto.length > NOME_MAXIMO) {
    throw new AppError(`O nome pode ter até ${NOME_MAXIMO} letras.`, { statusCode: 400, code: 'nome_invalido' });
  }
  return texto || null;
}

// Cola B57-18l, item 2: nome guardado no navegador. Invalido e ignorado (nunca impede a entrada).
function nomeDoNavegador(nome) {
  try {
    return nomeOuNull(nome);
  } catch {
    return null;
  }
}

function emData(valor) {
  const data = typeof valor?.toDate === 'function' ? valor.toDate() : valor;
  return data instanceof Date && !Number.isNaN(data.getTime()) ? data : null;
}

function emIso(valor) {
  return emData(valor)?.toISOString() ?? null;
}

export class SessoesWeb {
  constructor({ repositorio, clock = () => new Date(), novoId = () => randomUUID(), cidadeDoIp = async () => null }) {
    this.repositorio = repositorio;
    this.cidadeDoIp = cidadeDoIp;
    this.clock = clock;
    this.novoId = novoId;
    this.guardadas = new Map();
  }

  esquecer(lojaId, sessaoId) {
    this.guardadas.delete(`${lojaId}/${sessaoId}`);
  }

  // Primeira entrada do navegador (ou a volta dele): reaproveita a sessao ativa do mesmo navegador
  // na mesma loja, senao cria outra. Devolve o id que o navegador guarda, o nome dado e o nome
  // automatico. Cola B57-18l, item 2: o nome guardado no navegador vai em todo registro; a sessao nova
  // nasce com ele e a antiga sem nome recebe ele. Um nome ja dado nunca e trocado.
  async registrar({
    lojaId, uid, sessaoId = null, userAgent = '', versaoDoSistema = null, retrato = null, ip = null, nome = null,
  }) {
    const loja = lojaValida(lojaId);
    const agora = this.clock();
    const dados = {
      uid,
      ultimoUso: agora,
      navegador: navegadorDoAgente(userAgent),
      sistema: sistemaDoAgente(userAgent, versaoDoSistema),
      retrato: typeof retrato === 'string' && FORMATO_DO_RETRATO.test(retrato) ? retrato.toLowerCase() : null,
      ip: typeof ip === 'string' && ip.trim() ? ip.trim().slice(0, 64) : null,
    };
    const guardado = nomeDoNavegador(nome);
    const resposta = (id, dado, liberacao) => ({ sessaoId: id, nome: dado || null, nomeAutomatico: nomeAutomatico(dados), liberacao });
    if (idValido(sessaoId)) {
      const atual = await this.repositorio.ler({ lojaId: loja, sessaoId });
      if (atual && !atual.encerradaEm) {
        const campos = atual.nome || !guardado ? dados : { ...dados, nome: guardado };
        await this.repositorio.atualizar({ lojaId: loja, sessaoId, campos });
        return resposta(sessaoId, atual.nome || guardado, liberacaoDe(atual));
      }
    }
    const liberacao = await this.liberacaoDoNovo(loja, uid);
    const cidade = await this.cidadeDoIp(dados.ip).catch(() => null);
    const novo = this.novoId();
    await this.repositorio.criar({ lojaId: loja, sessaoId: novo, dados: { ...dados, nome: guardado, liberacao, cidade: cidade || null } });
    return resposta(novo, guardado, liberacao);
  }

  // Limite de computadores da loja (Thay, 10/12; mockup ADM-ACESSOS-LIMITE): navegadores liberados, com
  // uso nos ultimos 7 dias, somando todos os usuarios. Sem limite gravado, null.
  async usoDaLoja(loja, ativas = null) {
    const [sessoes, limite] = await Promise.all([
      ativas ? Promise.resolve(ativas) : this.repositorio.listarAtivas({ lojaId: loja }),
      typeof this.repositorio.lerLimite === 'function' ? this.repositorio.lerLimite(loja) : Promise.resolve(null),
    ]);
    const desde = this.clock().getTime() - DIAS_SEM_USO * 86_400_000;
    const emUso = sessoes.filter((sessao) => sessao.uid && liberacaoDe(sessao) === LIBERADA
      && (emData(sessao.ultimoUso)?.getTime() ?? 0) >= desde).length;
    return { limite, emUso, cheio: limite !== null && emUso >= limite };
  }

  // Navegador novo: liberado se o usuario ainda nao tem nenhum liberado, ou se pode ter mais de um.
  // Com o limite da loja cheio, aguarda (mesmo com "Permitir mais de um aparelho").
  async liberacaoDoNovo(loja, uid) {
    if (!uid) return LIBERADA;
    const limite = this.clock().getTime() - DIAS_SEM_USO * 86_400_000;
    const ativas = await this.repositorio.listarAtivas({ lojaId: loja });
    if ((await this.usoDaLoja(loja, ativas)).cheio) return AGUARDANDO;
    const doUsuario = ativas
      .filter((sessao) => sessao.uid === uid && (emData(sessao.ultimoUso)?.getTime() ?? 0) >= limite);
    const liberadas = doUsuario.filter((sessao) => liberacaoDe(sessao) === LIBERADA);
    if (!liberadas.length) return LIBERADA;
    let permissao = await this.repositorio.lerPermissao({ lojaId: loja, uid });
    if (!permissao) {
      // Virada: quem ja usa mais de um navegador continua podendo.
      permissao = { variosAparelhos: liberadas.length > 1, origem: 'virada' };
      await this.repositorio.gravarPermissao({ lojaId: loja, uid, dados: permissao });
    }
    return permissao.variosAparelhos ? LIBERADA : AGUARDANDO;
  }

  // 'ativa', 'aguardando' ou 'encerrada' (sessao apagada pela limpeza de 7 dias conta como encerrada).
  async situacao({ lojaId, sessaoId }) {
    if (!idValido(sessaoId)) return 'encerrada';
    const chave = `${lojaId}/${sessaoId}`;
    const agora = this.clock().getTime();
    const guardada = this.guardadas.get(chave);
    if (guardada && guardada.ate > agora) return guardada.situacao;
    const sessao = await this.repositorio.ler({ lojaId, sessaoId });
    let situacao = sessao && !sessao.encerradaEm ? 'ativa' : 'encerrada';
    if (situacao === 'ativa' && liberacaoDe(sessao) === AGUARDANDO) situacao = AGUARDANDO;
    if (this.guardadas.size > 5000) this.guardadas.clear();
    this.guardadas.set(chave, { situacao, ate: agora + GUARDA_DA_SITUACAO_MS });
    return situacao;
  }

  // Sinal de 30 s do navegador: le sempre o banco (sem a guarda), para o "Sair" valer em ate 30 s.
  async sinal({ lojaId, sessaoId, ip = null }) {
    const loja = lojaValida(lojaId);
    if (!idValido(sessaoId)) throw sessaoEncerrada();
    const sessao = await this.repositorio.ler({ lojaId: loja, sessaoId });
    if (!sessao || sessao.encerradaEm) {
      this.guardadas.set(`${loja}/${sessaoId}`, { situacao: 'encerrada', ate: this.clock().getTime() + GUARDA_DA_SITUACAO_MS });
      throw sessaoEncerrada();
    }
    const agora = this.clock();
    const ultimo = emData(sessao.ultimoUso);
    const ipNovo = typeof ip === 'string' && ip.trim() ? ip.trim().slice(0, 64) : null;
    if (!ultimo || agora - ultimo >= ULTIMO_USO_A_CADA_MS || (ipNovo && ipNovo !== sessao.ip)) {
      await this.repositorio.atualizar({ lojaId: loja, sessaoId, campos: { ultimoUso: agora, ...(ipNovo ? { ip: ipNovo } : {}) } });
    }
    // A tela "aguardando liberacao" pergunta por aqui e abre o painel quando o dono liberar.
    return { ativa: true, liberacao: liberacaoDe(sessao) };
  }

  // "Nome deste computador", pela propria loja, so na sessao ativa do proprio navegador. Cola B57-18l,
  // item 2: a janela saiu do web; a rota fica, sem uso, para abas antigas abertas.
  async nomearPelaLoja({ lojaId, sessaoId, nome }) {
    const loja = lojaValida(lojaId);
    const texto = nomeOuNull(nome);
    if (!texto) throw new AppError('Digite o nome deste computador.', { statusCode: 400, code: 'nome_invalido' });
    if (!idValido(sessaoId)) throw sessaoEncerrada();
    const sessao = await this.repositorio.ler({ lojaId: loja, sessaoId });
    if (!sessao || sessao.encerradaEm) throw sessaoEncerrada();
    await this.repositorio.atualizar({ lojaId: loja, sessaoId, campos: { nome: texto } });
    return { sessaoId, nome: texto };
  }

  // ===== Dono da loja: aparelhos por usuario (Usuarios e permissoes) =====

  // Navegadores em uso (nao encerrados, com uso nos ultimos 7 dias) agrupados por uid, e quem pode
  // ter mais de um aparelho.
  async aparelhosDaLoja({ lojaId }) {
    const loja = lojaValida(lojaId);
    const [sessoes, permissoes] = await Promise.all([
      this.repositorio.listarAtivas({ lojaId: loja }),
      this.repositorio.listarPermissoes({ lojaId: loja }),
    ]);
    const limite = this.clock().getTime() - DIAS_SEM_USO * 86_400_000;
    const porUid = {};
    sessoes
      .filter((sessao) => sessao.uid && (emData(sessao.ultimoUso)?.getTime() ?? 0) >= limite)
      .forEach((sessao) => {
        (porUid[sessao.uid] ||= []).push({
          sessaoId: sessao.sessaoId,
          nome: sessao.nome || null,
          nomeAutomatico: nomeAutomatico(sessao),
          navegador: sessao.navegador || 'Navegador',
          sistema: sessao.sistema || null,
          cidade: sessao.cidade || null,
          ultimoUso: emIso(sessao.ultimoUso),
          liberacao: liberacaoDe(sessao),
        });
      });
    Object.values(porUid).forEach((lista) => lista.sort((a, b) => (a.liberacao === AGUARDANDO ? 1 : 0) - (b.liberacao === AGUARDANDO ? 1 : 0)
      || String(b.ultimoUso).localeCompare(String(a.ultimoUso))));
    const variosAparelhos = Object.fromEntries(permissoes.map((item) => [item.uid, Boolean(item.variosAparelhos)]));
    return { aparelhos: porUid, variosAparelhos, limiteDaLoja: await this.usoDaLoja(loja, sessoes) };
  }

  async sessaoDaLoja(loja, sessaoId) {
    const sessao = idValido(sessaoId) ? await this.repositorio.ler({ lojaId: loja, sessaoId }) : null;
    if (!sessao || sessao.encerradaEm) throw new AppError('Aparelho não encontrado.', { statusCode: 404, code: 'sessao_nao_encontrada' });
    return sessao;
  }

  async liberar({ lojaId, sessaoId, porUid }) {
    const loja = lojaValida(lojaId);
    const sessao = await this.sessaoDaLoja(loja, sessaoId);
    const uso = await this.usoDaLoja(loja);
    if (uso.cheio && liberacaoDe(sessao) !== LIBERADA) {
      throw new AppError(`Limite de ${uso.limite} computadores da loja atingido. Desconecte um para liberar outro.`, {
        statusCode: 409, code: 'limite_de_computadores', details: { limite: uso.limite, emUso: uso.emUso },
      });
    }
    await this.repositorio.atualizar({ lojaId: loja, sessaoId, campos: { liberacao: LIBERADA, liberadaPor: porUid || null, liberadaEm: this.clock() } });
    this.esquecer(loja, sessaoId);
    return { sessaoId, liberacao: LIBERADA };
  }

  // Recusar e Desconectar encerram o navegador: ele volta ao login e, se entrar de novo, aguarda liberacao.
  async desligar({ lojaId, sessaoId, porUid, motivo }) {
    const loja = lojaValida(lojaId);
    await this.sessaoDaLoja(loja, sessaoId);
    await this.repositorio.encerrar({ lojaId: loja, sessaoIds: [sessaoId], adminUid: porUid || null, motivo });
    this.esquecer(loja, sessaoId);
    return { sessaoId, encerrada: true };
  }

  async permitirVariosAparelhos({ lojaId, uid, permitir, porUid }) {
    const loja = lojaValida(lojaId);
    if (typeof uid !== 'string' || !uid || uid.length > 128 || uid.includes('/')) {
      throw new AppError('Usuário inválido.', { statusCode: 400, code: 'usuario_invalido' });
    }
    await this.repositorio.gravarPermissao({ lojaId: loja, uid, dados: { variosAparelhos: Boolean(permitir), origem: 'dono', porUid: porUid || null } });
    return { uid, variosAparelhos: Boolean(permitir) };
  }

  // ===== Admin da plataforma =====

  // Limite de computadores da loja: numero inteiro de 1 a 999, ou null para sem limite.
  async limiteDaLoja({ lojaId }) {
    const loja = await this.assertLoja(lojaId);
    return this.usoDaLoja(loja);
  }

  async definirLimite({ lojaId, limite }) {
    const loja = await this.assertLoja(lojaId);
    if (limite !== null && !(Number.isInteger(limite) && limite >= 1 && limite <= 999)) {
      throw new AppError('Informe um número de 1 a 999, ou sem limite.', { statusCode: 400, code: 'limite_invalido' });
    }
    await this.repositorio.gravarLimite(loja, limite);
    return this.usoDaLoja(loja);
  }

  async assertLoja(lojaId) {
    const loja = lojaValida(lojaId);
    if (!(await this.repositorio.lojaExiste(loja))) {
      throw new AppError('Loja não encontrada.', { statusCode: 404, code: 'loja_nao_encontrada' });
    }
    return loja;
  }

  // Lista agrupada por IP: IP sem nome primeiro (destacado na tela), depois os nomeados; dentro de
  // cada grupo e entre grupos, o uso mais recente primeiro. Navegadores com o mesmo retrato no mesmo
  // IP saem marcados como "mesmo computador". Sessao sem uso ha mais de 7 dias nao aparece (a
  // limpeza diaria apaga).
  async listar({ lojaId }) {
    const loja = await this.assertLoja(lojaId);
    const [sessoes, ips] = await Promise.all([
      this.repositorio.listarAtivas({ lojaId: loja }),
      this.repositorio.listarIpsNomeados({ lojaId: loja }),
    ]);
    const limite = this.clock().getTime() - DIAS_SEM_USO * 86_400_000;
    const nomes = new Map(ips.map((item) => [item.ip, item.nome || null]));
    const grupos = new Map();
    sessoes
      .filter((sessao) => (emData(sessao.ultimoUso)?.getTime() ?? 0) >= limite)
      .forEach((sessao) => {
        const ip = sessao.ip || null;
        if (!grupos.has(ip)) grupos.set(ip, []);
        grupos.get(ip).push(sessao);
      });
    const lista = [...grupos.entries()].map(([ip, doIp]) => {
      const porRetrato = new Map();
      doIp.forEach((sessao) => { if (sessao.retrato) porRetrato.set(sessao.retrato, (porRetrato.get(sessao.retrato) || 0) + 1); });
      const linhas = doIp
        .map((sessao) => ({
          sessaoId: sessao.sessaoId,
          nome: sessao.nome || null,
          nomeAutomatico: nomeAutomatico(sessao),
          navegador: sessao.navegador || 'Navegador',
          sistema: sessao.sistema || null,
          ultimoUso: emIso(sessao.ultimoUso),
          criadoEm: emIso(sessao.criadoEm),
          mesmoComputador: Boolean(sessao.retrato) && porRetrato.get(sessao.retrato) > 1,
        }))
        .sort((a, b) => String(b.ultimoUso).localeCompare(String(a.ultimoUso)));
      return { ip, nome: ip ? (nomes.get(ip) ?? null) : null, sessoes: linhas, ultimoUso: linhas[0]?.ultimoUso ?? null };
    });
    lista.sort((a, b) => (Boolean(a.nome) - Boolean(b.nome)) || String(b.ultimoUso).localeCompare(String(a.ultimoUso)));
    return {
      establishmentId: loja,
      navegadores: lista.reduce((soma, grupo) => soma + grupo.sessoes.length, 0),
      diasSemUso: DIAS_SEM_USO,
      grupos: lista,
    };
  }

  async encerrarVarias(loja, escolhidas, adminUid) {
    const ids = escolhidas.map((sessao) => sessao.sessaoId);
    const encerradas = await this.repositorio.encerrar({ lojaId: loja, sessaoIds: ids, adminUid, motivo: MOTIVO_ADMIN });
    ids.forEach((id) => this.esquecer(loja, id));
    return { establishmentId: loja, encerradas };
  }

  // Thay, 03/12: o computador de uma acao (cupom criado). Nunca recusa: sem sessao valida, null.
  async computador({ lojaId, sessaoId }) {
    try {
      if (!lojaId || !idValido(sessaoId)) return null;
      const sessao = await this.repositorio.ler({ lojaId, sessaoId });
      return sessao ? { sessaoId, nome: sessao.nome || nomeAutomatico(sessao) } : null;
    } catch {
      return null;
    }
  }

  async encerrar({ lojaId, sessaoId, adminUid }) {
    const loja = await this.assertLoja(lojaId);
    const sessao = idValido(sessaoId) ? await this.repositorio.ler({ lojaId: loja, sessaoId }) : null;
    if (!sessao) throw new AppError('Acesso não encontrado.', { statusCode: 404, code: 'sessao_nao_encontrada' });
    if (sessao.encerradaEm) return { establishmentId: loja, encerradas: 0 };
    return this.encerrarVarias(loja, [sessao], adminUid);
  }

  async encerrarDoIp({ lojaId, ip, adminUid }) {
    const loja = await this.assertLoja(lojaId);
    const alvo = ipValido(ip);
    const ativas = await this.repositorio.listarAtivas({ lojaId: loja });
    return this.encerrarVarias(loja, ativas.filter((sessao) => sessao.ip === alvo), adminUid);
  }

  async encerrarTodas({ lojaId, adminUid }) {
    const loja = await this.assertLoja(lojaId);
    return this.encerrarVarias(loja, await this.repositorio.listarAtivas({ lojaId: loja }), adminUid);
  }

  async renomear({ lojaId, sessaoId, nome }) {
    const loja = await this.assertLoja(lojaId);
    const texto = nomeOuNull(nome);
    const sessao = idValido(sessaoId) ? await this.repositorio.ler({ lojaId: loja, sessaoId }) : null;
    if (!sessao || sessao.encerradaEm) throw new AppError('Acesso não encontrado.', { statusCode: 404, code: 'sessao_nao_encontrada' });
    await this.repositorio.atualizar({ lojaId: loja, sessaoId, campos: { nome: texto } });
    return { sessaoId, nome: texto };
  }

  // Nome do IP ("Loja"); nome vazio tira o nome.
  async nomearIp({ lojaId, ip, nome, adminUid }) {
    const loja = await this.assertLoja(lojaId);
    const alvo = ipValido(ip);
    const texto = nomeOuNull(nome);
    await this.repositorio.nomearIp({ lojaId: loja, ip: alvo, nome: texto, adminUid });
    return { ip: alvo, nome: texto };
  }
}
