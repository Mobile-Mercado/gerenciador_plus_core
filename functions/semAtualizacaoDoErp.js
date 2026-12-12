// Cola 143: "Deixar indisponivel o produto que ficar N dias sem receber atualizacoes do ERP".
//
// Opcao da loja (gravada pela tela "Sem atualizacao do ERP" do Gerenciador Web, pelo proxy de dados
// do Core, o mesmo caminho do ofertasComPrecoIgual):
//   estabelecimentos/{loja}.semAtualizacaoDoErp = { ligado, dias, saemAoSalvar, salvoEm }
//   - ligado: boolean (sem o campo = desligado, o comeco de toda loja);
//   - dias: N, inteiro de 1 a 60;
//   - saemAoSalvar: o numero "A" que a tela mostrava quando o lojista salvou;
//   - salvoEm: texto ISO do momento em que salvou (aqui so e comparado com o da ultima noite).
//
// Tarefa da madrugada (tirarSemAtualizacaoDoErpNightly, index.js), so nas lojas com ligado true:
//   - "a venda": isActive true e isTrashed false;
//   - "marca fora do ERP": offReasons contem 'fora_do_erp' e offReasonsSince.fora_do_erp tem data.
//     Quem grava a marca e so o integrador (1.0.35 em diante), num arquivo completo que traga pelo
//     menos 90% dos produtos do ultimo completo aceito (integration_controller.dart:596-635 e
//     FullFileReference.decide :165-205 na 1.0.39); a nuvem guarda a data em offReasonsSince
//     (mobile_old_web_platform, services/products/off-reasons.ts). Sem data (null) nao conta;
//   - sai o produto a venda com a marca ha N dias ou mais (dias de calendario de Sao Paulo, como o
//     desenho aprovado: marcado em 28/11, com N = 7, sai a partir de 05/12);
//   - "sair": isActive false, offReasons ganha 'fora_do_erp_prazo' e offReasonsSince ganha a data.
//     Nao e desligamento manual: nao grava retiradoPelaEquipe. Produto com retiradoPelaEquipe, ou
//     que ja tem 'fora_do_erp_prazo' (o lojista religou a mao depois de sair), fica como esta.
//
// Travas:
//   - carga completa: sem arquivo completo do integrador recebido nas ultimas 24 h, sem erro e com
//     pelo menos 90% dos produtos do completo anterior, a loja fica sem a tarefa naquela noite. A
//     nuvem nao recebe a decisao dos 90% do integrador (ela fica no computador da loja,
//     SharedPreferences); a conta aqui e a mesma regra feita com os registros de ciclo
//     (IntegrationLogs, 15 dias), sem o caso do catalogo que encolheu: na duvida, nao tira;
//   - carga em andamento: o integrador com uma etapa de ciclo aberta (IntegrationStatus/current
//     .cycleStage) e sinal de vida nos ultimos 30 min: a loja fica sem a tarefa naquela noite;
//   - primeira noite (depois de ligar ou de mudar o N, ou seja, salvoEm diferente do que a ultima
//     noite guardou): tira no maximo saemAoSalvar, os de marca mais antiga primeiro;
//   - outras noites: se fossem sair mais de 10% dos produtos a venda da loja, nao sai nenhum.
//
// Resultado de cada noite em estabelecimentos/{loja}.semAtualizacaoDoErpNoite (so esta tarefa
// grava; o proxy de dados recusa da tela) e uma linha em Stats/rotinasNoturnas.
//
// A volta e da carga do integrador: o produto que vier em qualquer arquivo de produtos sai da memoria
// com outros motivos (sem fora_do_erp), a nuvem troca a lista inteira de offReasons e offReasonsSince
// (offReasonsWrite) e grava o isActive das regras da carga. Nada aqui religa produto.
//
// Arquivo puro: recebe db e FieldValue por parametro.

const CAMPO_DA_OPCAO = 'semAtualizacaoDoErp';
const CAMPO_DA_NOITE = 'semAtualizacaoDoErpNoite';
const MARCA_FORA_DO_ERP = 'fora_do_erp';
const MOTIVO_DO_PRAZO = 'fora_do_erp_prazo';
const ORIGEM = 'tirarSemAtualizacaoDoErpNightly';
const DIAS_MINIMO = 1;
const DIAS_MAXIMO = 60;
const DIAS_PADRAO = 7;
const PARTE_MAXIMA_POR_NOITE = 0.1;
const JANELA_DA_CARGA_COMPLETA_MS = 24 * 60 * 60 * 1000;
const PARTE_MINIMA_DO_COMPLETO = 0.9;
const CARGA_EM_ANDAMENTO_MS = 30 * 60 * 1000;
const TIME_ZONE = 'America/Sao_Paulo';
const DIA_MS = 24 * 60 * 60 * 1000;

const SITUACOES = Object.freeze({
  tirou: 'tirou',
  nadaATirar: 'nada_a_tirar',
  tetoDaPrimeiraNoite: 'teto_da_primeira_noite',
  acimaDe10PorCento: 'acima_de_10_por_cento',
  semCargaCompleta: 'sem_carga_completa_aceita_24h',
  cargaEmAndamento: 'carga_em_andamento',
});

const CHAVES_DA_OPCAO = Object.freeze(['ligado', 'dias', 'saemAoSalvar', 'salvoEm']);

// null quando a opcao gravada esta no formato certo; senao, o motivo.
function erroDaOpcao(valor) {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return 'formato';
  const chaves = Object.keys(valor);
  if (chaves.some((chave) => !CHAVES_DA_OPCAO.includes(chave))
    || CHAVES_DA_OPCAO.some((chave) => !chaves.includes(chave))) return 'campos';
  if (typeof valor.ligado !== 'boolean') return 'ligado';
  if (!Number.isInteger(valor.dias) || valor.dias < DIAS_MINIMO || valor.dias > DIAS_MAXIMO) return 'dias';
  if (!Number.isInteger(valor.saemAoSalvar) || valor.saemAoSalvar < 0) return 'saemAoSalvar';
  if (typeof valor.salvoEm !== 'string' || Number.isNaN(Date.parse(valor.salvoEm))) return 'salvoEm';
  return null;
}

// A opcao da loja ligada e valida, ou null.
function opcaoLigada(loja) {
  const opcao = loja?.[CAMPO_DA_OPCAO];
  if (erroDaOpcao(opcao) !== null || opcao.ligado !== true) return null;
  return { ...opcao };
}

function emMs(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor.toMillis === 'function') return valor.toMillis();
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  if (typeof valor === 'string') {
    const ms = Date.parse(valor);
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof valor.seconds === 'number') return valor.seconds * 1000;
  if (typeof valor._seconds === 'number') return valor._seconds * 1000;
  return null;
}

const formatador = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

function diaDeSaoPaulo(ms) {
  const partes = {};
  formatador.formatToParts(new Date(ms)).forEach(({ type, value }) => { partes[type] = value; });
  return `${partes.year}-${partes.month}-${partes.day}`;
}

// Dias de calendario de Sao Paulo entre a data e agora (mesmo dia = 0).
function diasDesde(desdeMs, agoraMs) {
  const dia = (ms) => Date.parse(`${diaDeSaoPaulo(ms)}T00:00:00Z`);
  return Math.round((dia(agoraMs) - dia(desdeMs)) / DIA_MS);
}

function marcaDesde(produto) {
  return emMs(produto?.offReasonsSince?.[MARCA_FORA_DO_ERP]);
}

function motivos(produto) {
  return Array.isArray(produto?.offReasons) ? produto.offReasons : [];
}

// Produto a venda, com a marca fora do ERP ha N dias ou mais, sem marca da equipe e que ainda nao
// saiu por esta tarefa.
function saiPeloPrazo(produto, dias, agoraMs) {
  if (!produto || produto.isActive !== true || produto.isTrashed === true) return false;
  const lista = motivos(produto);
  if (!lista.includes(MARCA_FORA_DO_ERP) || lista.includes(MOTIVO_DO_PRAZO)) return false;
  if (produto.retiradoPelaEquipe) return false;
  const desde = marcaDesde(produto);
  if (desde === null) return false;
  return diasDesde(desde, agoraMs) >= dias;
}

// Os que sairiam, os de marca mais antiga primeiro (empate pelo id).
function quemSai(produtos, dias, agoraMs) {
  return produtos
    .filter((produto) => saiPeloPrazo(produto, dias, agoraMs))
    .sort((a, b) => (marcaDesde(a) - marcaDesde(b)) || String(a.id).localeCompare(String(b.id)));
}

// Carga completa aceita nas ultimas 24 h, pelos registros de ciclo do integrador.
function cargaCompletaAceita(registros, agoraMs) {
  const completos = (registros || [])
    .filter((registro) => registro?.kind === 'full')
    .map((registro) => ({ ...registro, recebidoMs: emMs(registro.receivedAt) ?? emMs(registro.finishedAt) }))
    .filter((registro) => registro.recebidoMs !== null)
    .sort((a, b) => b.recebidoMs - a.recebidoMs);
  const ultimo = completos[0];
  if (!ultimo || agoraMs - ultimo.recebidoMs > JANELA_DA_CARGA_COMPLETA_MS) return { aceita: false, motivo: 'sem_completo_24h' };
  if (ultimo.error) return { aceita: false, motivo: 'completo_com_erro', arquivo: ultimo.fileName || null };
  const lidos = Number(ultimo.productsRead);
  if (!(lidos > 0)) return { aceita: false, motivo: 'completo_vazio', arquivo: ultimo.fileName || null };
  const anterior = completos.slice(1).find((registro) => !registro.error && Number(registro.productsRead) > 0);
  if (!anterior) return { aceita: false, motivo: 'sem_completo_anterior', arquivo: ultimo.fileName || null };
  if (lidos < Number(anterior.productsRead) * PARTE_MINIMA_DO_COMPLETO) {
    return { aceita: false, motivo: 'completo_abaixo_de_90', arquivo: ultimo.fileName || null };
  }
  return { aceita: true, arquivo: ultimo.fileName || null, lidos };
}

function cargaEmAndamento(status, agoraMs) {
  if (!status || !status.cycleStage) return false;
  const sinal = emMs(status.lastSeenAt) ?? emMs(status.machineClockAt) ?? emMs(status.cycleStageStartedAt);
  return sinal !== null && agoraMs - sinal <= CARGA_EM_ANDAMENTO_MS;
}

// Quantos saem esta noite. candidatos ja vem na ordem de saida.
function decidir({ opcao, noiteAnterior, candidatos, aVenda }) {
  const primeiraNoite = !noiteAnterior || noiteAnterior.salvoEm !== opcao.salvoEm;
  const encontrados = candidatos.length;
  if (!encontrados) return { situacao: SITUACOES.nadaATirar, tirar: [], restantes: 0, primeiraNoite };
  if (primeiraNoite) {
    const tirar = candidatos.slice(0, opcao.saemAoSalvar);
    const restantes = encontrados - tirar.length;
    return {
      situacao: restantes > 0 ? SITUACOES.tetoDaPrimeiraNoite : SITUACOES.tirou, tirar, restantes, primeiraNoite,
    };
  }
  if (encontrados > aVenda * PARTE_MAXIMA_POR_NOITE) {
    return { situacao: SITUACOES.acimaDe10PorCento, tirar: [], restantes: encontrados, primeiraNoite };
  }
  return { situacao: SITUACOES.tirou, tirar: candidatos, restantes: 0, primeiraNoite };
}

// Cola 145, item 3a (texto aprovado): linha do historico do produto, no Log das acoes da equipe
// (estabelecimentos/{loja}/AcoesEquipe), na mesma transacao da saida, como promocaoVencida.js. O
// historico do produto (Core, HistoricoDoProduto.js) mostra quem como gravado (texto com espaco) e o
// motivo embaixo da mudanca "No app: sim -> nao".
const AUTOR_DO_HISTORICO = 'Rotina da madrugada';
const formatadorDiaMes = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit' });

function textoDoHistorico(produto, agoraMs) {
  const desde = marcaDesde(produto);
  return `Ficou indisponível: ${diasDesde(desde, agoraMs)} dias sem receber atualizações do ERP (desde ${formatadorDiaMes.format(new Date(desde))})`;
}

function registroDaSaida({ produtoId, produto, agoraMs, FieldValue }) {
  return {
    em: FieldValue.serverTimestamp(),
    quem: AUTOR_DO_HISTORICO,
    tela: 'produtos',
    acao: 'produto.editar',
    alvo: { tipo: 'produto', id: produtoId, rotulo: produto.name || produtoId },
    antes: { isActive: true },
    depois: { isActive: false },
    motivo: textoDoHistorico(produto, agoraMs),
    origem: ORIGEM,
    origemDaAcao: { tipo: 'rotina', tela: ORIGEM, caminho: [], rota: null },
  };
}

function atualizacaoDaSaida(FieldValue) {
  return {
    isActive: false,
    offReasons: FieldValue.arrayUnion(MOTIVO_DO_PRAZO),
    [`offReasonsSince.${MOTIVO_DO_PRAZO}`]: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

async function gravarNoite({ lojaRef, FieldValue, agoraMs, salvoEm, situacao, numeros = {} }) {
  const noite = {
    noite: diaDeSaoPaulo(agoraMs),
    em: FieldValue.serverTimestamp(),
    salvoEm: salvoEm ?? null,
    situacao,
    encontrados: numeros.encontrados ?? null,
    tirados: numeros.tirados ?? 0,
    restantes: numeros.restantes ?? null,
    aVenda: numeros.aVenda ?? null,
  };
  await lojaRef.update({ [CAMPO_DA_NOITE]: noite });
  return noite;
}

// Uma loja. Devolve o resultado da noite (o que foi gravado em semAtualizacaoDoErpNoite) ou
// { situacao: 'desligada' } sem gravar nada.
async function tirarSemAtualizacaoDaLoja({ db, FieldValue, lojaId, agora = new Date() }) {
  const agoraMs = agora.getTime();
  const lojaRef = db.collection('estabelecimentos').doc(lojaId);
  const loja = await lojaRef.get();
  const dados = loja.exists ? loja.data() || {} : null;
  const opcao = opcaoLigada(dados);
  if (!opcao) return { situacao: 'desligada', tirados: 0 };
  const noiteAnterior = dados[CAMPO_DA_NOITE] || null;
  // Noite pulada: guarda o salvoEm da ultima noite que rodou, para a proxima ainda ser a "primeira".
  const salvoEmAnterior = noiteAnterior?.salvoEm ?? null;

  const status = await lojaRef.collection('IntegrationStatus').doc('current').get();
  if (cargaEmAndamento(status.exists ? status.data() : null, agoraMs)) {
    return gravarNoite({ lojaRef, FieldValue, agoraMs, salvoEm: salvoEmAnterior, situacao: SITUACOES.cargaEmAndamento });
  }
  const registros = await lojaRef.collection('IntegrationLogs').where('kind', '==', 'full').get();
  const carga = cargaCompletaAceita(registros.docs.map((documento) => documento.data()), agoraMs);
  if (!carga.aceita) {
    return gravarNoite({ lojaRef, FieldValue, agoraMs, salvoEm: salvoEmAnterior, situacao: SITUACOES.semCargaCompleta });
  }

  const produtos = lojaRef.collection('Products');
  const [marcados, contagem] = await Promise.all([
    produtos
      .where('offReasons', 'array-contains', MARCA_FORA_DO_ERP)
      .where('isTrashed', '==', false)
      .where('isActive', '==', true)
      .get(),
    produtos.where('isTrashed', '==', false).where('isActive', '==', true).count().get(),
  ]);
  const aVenda = Number(contagem.data().count) || 0;
  const candidatos = quemSai(marcados.docs.map((documento) => ({ ...documento.data(), id: documento.id })), opcao.dias, agoraMs);
  const decisao = decidir({ opcao, noiteAnterior, candidatos, aVenda });

  let tirados = 0;
  let falhas = 0;
  for (const produto of decisao.tirar) {
    try {
      const referencia = produtos.doc(produto.id);
      // eslint-disable-next-line no-await-in-loop
      const saiu = await db.runTransaction(async (transacao) => {
        const atual = await transacao.get(referencia);
        // O integrador ou o lojista mudou o produto entre a consulta e a gravacao: fica.
        if (!atual.exists || !saiPeloPrazo(atual.data(), opcao.dias, agoraMs)) return false;
        transacao.update(referencia, atualizacaoDaSaida(FieldValue));
        transacao.create(
          lojaRef.collection('AcoesEquipe').doc(),
          registroDaSaida({ produtoId: produto.id, produto: atual.data(), agoraMs, FieldValue }),
        );
        return true;
      });
      if (saiu) tirados += 1;
    } catch (error) {
      falhas += 1;
      console.error(`[${ORIGEM}] Falha no produto`, { establishmentId: lojaId, productId: produto.id, error: error.message });
    }
  }
  const noite = await gravarNoite({
    lojaRef,
    FieldValue,
    agoraMs,
    salvoEm: opcao.salvoEm,
    situacao: decisao.situacao,
    numeros: { encontrados: candidatos.length, tirados, restantes: decisao.restantes, aVenda },
  });
  return { ...noite, falhas, primeiraNoite: decisao.primeiraNoite, dias: opcao.dias };
}

module.exports = {
  AUTOR_DO_HISTORICO,
  CAMPO_DA_NOITE,
  CAMPO_DA_OPCAO,
  CARGA_EM_ANDAMENTO_MS,
  DIAS_MAXIMO,
  DIAS_MINIMO,
  DIAS_PADRAO,
  JANELA_DA_CARGA_COMPLETA_MS,
  MARCA_FORA_DO_ERP,
  MOTIVO_DO_PRAZO,
  ORIGEM,
  PARTE_MAXIMA_POR_NOITE,
  PARTE_MINIMA_DO_COMPLETO,
  SITUACOES,
  atualizacaoDaSaida,
  cargaCompletaAceita,
  cargaEmAndamento,
  decidir,
  diaDeSaoPaulo,
  diasDesde,
  erroDaOpcao,
  opcaoLigada,
  quemSai,
  registroDaSaida,
  saiPeloPrazo,
  textoDoHistorico,
  tirarSemAtualizacaoDaLoja,
};
