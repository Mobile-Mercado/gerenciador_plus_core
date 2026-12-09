// Cola 102, itens 4 a 6 (aprovada pelo Thay em 28/11; mockup mockup-mes-integrador-aprovado.html):
// linha do tempo do mes do integrador na aba Integrador dos Logs do Gerenciador Web.
//
// Guarda por loja o inicio e o fim de cada estado em
// estabelecimentos/{loja}/LinhaDoIntegrador/{aaaa-mm} = { mes, segmentos: [{ estado, de, ate }], atualizadoEm }
// e o controle em estabelecimentos/{loja}/LinhaDoIntegrador/controle. So esta rotina grava; o Core le
// (GET /api/integrador/mes) e o BFF nao passa (SUBCOLECOES_SO_DO_CORE). Nada e apagado.
//
// Roda numa funcao agendada propria (registrarLinhaDoIntegrador, a cada 5 min), fora da importacao:
// so le o sinal de vida (IntegrationStatus/current) e as cargas (IntegrationLogs) e grava a linha. Se
// falhar, so a barra fica sem aquele trecho ("Sem registro" na tela). O integrador nao muda.
//
// Estados (prioridade: parado > sem_arquivo > normal; um estado maior pinta por cima de um menor):
// - parado ("Integrador parado"): sem sinal de vida ha mais de 10 min (o mesmo limite do selo da
//   faixa), ou sinal com o relogio de leitura desligado (readClockOn false, 1.0.39), ou sinal sem
//   leitura terminada ha mais de 15 min (lastReadFinishedAt; o relogio le a cada 5 min). Comeca no
//   ultimo sinal (ou na ultima leitura) e vai ate agora.
// - sem_arquivo ("Sem arquivo do Linear"): o integrador esta lendo, mas o Linear nao manda arquivo ha
//   2 h, contando so os minutos entre 07:00 e 21:00 de Sao Paulo (Cola 104, item 1; antes eram 12 h
//   corridas). Ex.: ultimo arquivo as 22:00 vira alerta as 09:00 do dia seguinte; as 13:42, as 15:42.
//   Comeca na hora do ultimo arquivo (a hora do nome, DDMMAAAAHHMMSS, gravada pelo Linear; sem ela, a
//   chegada da carga). A noite comum (ultimo perto das 20:40, primeiro perto das 07:15) fica normal.
// - normal: o resto do tempo registrado.
//
// Primeira passada de cada loja (sem controle): preenche os ultimos 15 dias pelas cargas que ainda
// existem em IntegrationLogs (duram 15 dias). Regra aprovada pelo Thay (Cola 102, continuacao, item 1):
// leituras seguidas com intervalo de ate 12 h = normal; lacuna maior fica sem trecho ("Sem registro"
// na tela). Pelas cargas nao da para separar parado de sem arquivo: em 16-18/11 e em 28/11 a Zero
// Grau teve o mesmo sinal (arquivos de varios dias criados na pasta de uma vez e lidos em seguida) e as
// causas provadas foram opostas (Colas 87 e 99). A versao 1 desta regra usava a chegada na pasta e
// errava nos dois casos; a loja ja gravada com ela e regravada (so antes do fim do preenchimento).
//
// Trechos provados (controle.trechosProvados: [{ estado, de, ate, origem }]), gravados a mao com a
// origem (Cola 102, continuacao, item 2): pintados por cima de tudo no preenchimento e em cada passada.
//
// Regravacao pela regra das 2 h (Cola 104, item 4; controle.semArquivoPelosLogs): uma vez por loja,
// pelas horas dos arquivos nas cargas dos ultimos 15 dias, pinta "sem arquivo" onde o Linear ficou 2 h
// uteis sem mandar arquivo, so por cima do que ja esta "normal" (onde se sabe que o integrador lia;
// "Sem registro" continua sem trecho) e com os trechos provados por cima. Nada e apagado.
//
// Cola 110, item 1: para dizer que o catalogo atualiza, conta so arquivo de produto (parcial ou
// completo, ehArquivoDeProduto). O arquivo de promocao (REGRASPRECOS) nao conta: a G&S recebia so
// promocao de 02/12 a 04/12 e a faixa ficava normal com o catalogo parado desde 01/12 16:41. A
// regravacao (regra 2h_uteis_07_21_produto) refaz, uma vez por loja, o mes anterior e o atual pelas
// cargas que ainda existem. A hora do ultimo arquivo de produto fica no controle (ultimoArquivoEm) e
// cada passada so olha as cargas que chegaram desde a anterior. O controle tambem guarda
// alertaSemArquivoEm (quando a parada atinge as 2 h uteis), lido pelo push "Integrador sem atualizar o
// catalogo" (notifyStaleIntegrations, mobile_firebase_api), que segue esta mesma regra.

const ESTADOS = Object.freeze({ NORMAL: 'normal', SEM_ARQUIVO: 'sem_arquivo', PARADO: 'parado' });
const PRIORIDADE = Object.freeze({ normal: 1, sem_arquivo: 2, parado: 3 });

const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;
const LIMITE_DO_SINAL_MS = 10 * MINUTO;
const LIMITE_DA_LEITURA_MS = 15 * MINUTO;
// Leituras seguidas com ate 12 h de intervalo = normal no preenchimento pelas cargas (Cola 102).
const LIMITE_SEM_ARQUIVO_MS = 12 * HORA;
// Cola 104: 2 h sem arquivo, contando so de 07:00 a 21:00 de Sao Paulo.
const LIMITE_UTIL_SEM_ARQUIVO_MS = 2 * HORA;
const ABRE_MS = 7 * HORA;
const FECHA_MS = 21 * HORA;
// Cola 110: so arquivo de produto (antes, '2h_uteis_07_21', contava tambem a promocao).
const REGRA_DO_ARQUIVO = '2h_uteis_07_21_produto';
// Folga ao procurar as cargas que chegaram desde a passada anterior.
const FOLGA_DAS_CARGAS_MS = 30 * MINUTO;
const DIAS_DOS_LOGS = 15;
// Loja que nunca teve linha e esta sem sinal ha mais disto nao entra (integrador desinstalado).
const SEM_SINAL_PARA_COMECAR_MS = 30 * DIA;
const FUSO_MS = 3 * HORA; // Sao Paulo, UTC-3 (sem horario de verao desde 2019)
const COLECAO = 'LinhaDoIntegrador';
const CONTROLE = 'controle';
const ORIGEM = 'registrarLinhaDoIntegrador';
const VERSAO_DO_PREENCHIMENTO = 2;

function emMs(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor.toMillis === 'function') return valor.toMillis();
  if (typeof valor.toDate === 'function') return valor.toDate().getTime();
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  if (typeof valor === 'string' || typeof valor === 'number') {
    const ms = typeof valor === 'number' ? valor : Date.parse(valor);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function juntar(segmentos) {
  const ordenados = segmentos.filter((s) => s.ate > s.de).sort((a, b) => a.de - b.de);
  const saida = [];
  for (const s of ordenados) {
    const ultimo = saida[saida.length - 1];
    if (ultimo && ultimo.estado === s.estado && s.de <= ultimo.ate) {
      ultimo.ate = Math.max(ultimo.ate, s.ate);
    } else {
      saida.push({ ...s });
    }
  }
  return saida;
}

// Pinta [de, ate) com o estado; onde ja ha estado de prioridade igual ou maior, ele fica.
function pintar(segmentos, de, ate, estado) {
  if (!(ate > de) || !PRIORIDADE[estado]) return juntar(segmentos);
  const saida = [];
  const mantidos = [];
  for (const s of segmentos) {
    if (s.ate <= de || s.de >= ate) { saida.push(s); continue; }
    if (s.de < de) saida.push({ ...s, ate: de });
    if (s.ate > ate) saida.push({ ...s, de: ate });
    if (PRIORIDADE[s.estado] >= PRIORIDADE[estado]) mantidos.push({ ...s, de: Math.max(s.de, de), ate: Math.min(s.ate, ate) });
  }
  mantidos.sort((a, b) => a.de - b.de);
  let cursor = de;
  for (const s of mantidos) {
    if (s.de > cursor) saida.push({ estado, de: cursor, ate: s.de });
    saida.push(s);
    cursor = Math.max(cursor, s.ate);
  }
  if (cursor < ate) saida.push({ estado, de: cursor, ate });
  return juntar(saida);
}

// Pinta [de, ate) com o estado por cima de qualquer outro (trecho provado).
function substituir(segmentos, de, ate, estado) {
  if (!(ate > de) || !PRIORIDADE[estado]) return juntar(segmentos);
  const saida = [];
  for (const s of segmentos) {
    if (s.ate <= de || s.de >= ate) { saida.push(s); continue; }
    if (s.de < de) saida.push({ ...s, ate: de });
    if (s.ate > ate) saida.push({ ...s, de: ate });
  }
  saida.push({ estado, de, ate });
  return juntar(saida);
}

// Mes de Sao Paulo de um instante: "aaaa-mm", e o comeco e o fim dele em ms.
function mesDe(ms) {
  return new Date(ms - FUSO_MS).toISOString().slice(0, 7);
}

function limitesDoMes(mes) {
  const [ano, numero] = mes.split('-').map(Number);
  return { de: Date.UTC(ano, numero - 1, 1) + FUSO_MS, ate: Date.UTC(ano, numero, 1) + FUSO_MS };
}

// Pinturas [{ estado, de, ate }] separadas por mes de Sao Paulo: { 'aaaa-mm': [pinturas] }.
function porMes(pinturas) {
  const meses = {};
  for (const p of pinturas) {
    let de = p.de;
    while (de < p.ate) {
      const mes = mesDe(de);
      const fim = Math.min(p.ate, limitesDoMes(mes).ate);
      (meses[mes] ??= []).push({ estado: p.estado, de, ate: fim });
      de = fim;
    }
  }
  return meses;
}

// Cola 104, item 1: instante em que um arquivo de `ultimo` vira "sem arquivo": quando somam 2 h sem
// arquivo contando so os minutos entre 07:00 e 21:00 de Sao Paulo.
function alertaSemArquivoEm(ultimo) {
  let restante = LIMITE_UTIL_SEM_ARQUIVO_MS;
  let cursor = ultimo;
  for (let dias = 0; dias < 400; dias += 1) {
    const meiaNoite = Math.floor((cursor - FUSO_MS) / DIA) * DIA + FUSO_MS;
    const de = Math.max(cursor, meiaNoite + ABRE_MS);
    const fecha = meiaNoite + FECHA_MS;
    if (de < fecha) {
      if (fecha - de >= restante) return de + restante;
      restante -= fecha - de;
    }
    cursor = meiaNoite + DIA;
  }
  return cursor;
}

// Hora do arquivo de uma carga: a do nome (DDMMAAAAHHMMSS, hora de Sao Paulo, gravada pelo Linear),
// nunca depois da chegada (leitura ou recebimento, o que vier antes); sem nome valido (ou nome de mais de 30 dias antes da chegada), a chegada.
function horaDoArquivo(carga) {
  const lida = [emMs(carga?.startedAt), emMs(carga?.receivedAt)].filter((ms) => ms !== null);
  const chegada = lida.length ? Math.min(...lida) : null;
  const m = /(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})/.exec(typeof carga?.fileName === 'string' ? carga.fileName : '');
  if (!m) return chegada;
  const [dd, mm, aaaa, hh, mi, ss] = m.slice(1).map(Number);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return chegada;
  const nome = Date.UTC(aaaa, mm - 1, dd, hh, mi, ss) + FUSO_MS;
  if (chegada === null) return nome;
  if (nome < chegada - 30 * DIA) return chegada;
  return Math.min(nome, chegada);
}

// Cola 110, item 1: arquivo de produto = carga parcial ou completa (kind 'partial' ou 'full'). A de
// promocao (kind 'promotions', REGRASPRECOS) e qualquer outro tipo nao contam. Carga sem kind (gravada
// antes do campo existir): conta, salvo o nome de promocao.
function ehArquivoDeProduto(carga) {
  const tipo = carga?.kind;
  if (typeof tipo === 'string' && tipo) return tipo === 'full' || tipo === 'partial';
  return !/REGRAS/i.test(typeof carga?.fileName === 'string' ? carga.fileName : '');
}

// Hora do ultimo arquivo de produto entre as cargas (null sem nenhum).
function ultimoArquivoDasCargas(cargas, ate = Infinity) {
  const horas = cargas.filter(ehArquivoDeProduto).map(horaDoArquivo).filter((ms) => ms !== null && ms <= ate);
  return horas.length ? Math.max(...horas) : null;
}

// Cola 104, item 4: trechos "sem arquivo" pelas horas dos arquivos ate `ate` (entre um arquivo e o
// seguinte, quando o seguinte veio depois do alerta; e do ultimo ate `ate`). Cola 110: so os de produto.
function semArquivoPelosArquivos(cargas, ate) {
  const horas = [...new Set(cargas.filter(ehArquivoDeProduto).map(horaDoArquivo).filter((ms) => ms !== null && ms <= ate))].sort((a, b) => a - b);
  const pinturas = [];
  const seguidas = [...horas, ate];
  for (let i = 1; i < seguidas.length; i += 1) {
    if (alertaSemArquivoEm(seguidas[i - 1]) <= seguidas[i]) {
      pinturas.push({ estado: ESTADOS.SEM_ARQUIVO, de: seguidas[i - 1], ate: seguidas[i] });
    }
  }
  return { pinturas, arquivos: horas.length };
}

// Estado agora e as pinturas desta passada. `inicio`: fim da passada anterior (ou agora, na primeira);
// `comeco`: comeco do registro da loja (nada e pintado antes dele).
function pinturasDaPassada({ agora, inicio, comeco, status, ultimaCargaEm }) {
  const visto = emMs(status?.lastSeenAt);
  const leitura = emMs(status?.lastReadFinishedAt);
  const semSinal = visto === null || agora - visto > LIMITE_DO_SINAL_MS;
  const relogioDesligado = !semSinal && status?.readClockOn === false;
  const leituraVelha = !semSinal && leitura !== null && agora - leitura > LIMITE_DA_LEITURA_MS;
  if (semSinal || relogioDesligado || leituraVelha) {
    let desde = inicio;
    if (semSinal && visto !== null) desde = visto;
    else if (leituraVelha) desde = leitura;
    return { estado: ESTADOS.PARADO, pinturas: [{ estado: ESTADOS.PARADO, de: Math.max(Math.min(desde, inicio), comeco), ate: agora }] };
  }
  const pinturas = [];
  let estado = ESTADOS.NORMAL;
  // `ultimaCargaEm`: hora do ultimo arquivo (horaDoArquivo).
  if (ultimaCargaEm === null || agora >= alertaSemArquivoEm(ultimaCargaEm)) {
    estado = ESTADOS.SEM_ARQUIVO;
    const desde = ultimaCargaEm === null ? inicio : Math.min(ultimaCargaEm, inicio);
    pinturas.push({ estado, de: Math.max(desde, comeco), ate: agora });
  }
  pinturas.push({ estado: ESTADOS.NORMAL, de: Math.max(inicio, comeco), ate: agora });
  return { estado, pinturas };
}

// Preenchimento pelas cargas (ver o topo): normal entre leituras seguidas com ate 12 h de intervalo,
// e da ultima leitura ate `ate` se tambem for ate 12 h. Lacuna maior fica sem trecho.
function pinturasDosLogs(cargas, ate) {
  const lidas = cargas
    .map((c) => emMs(c.startedAt) ?? emMs(c.receivedAt))
    .filter((ms) => ms !== null && ms <= ate)
    .sort((a, b) => a - b);
  if (!lidas.length) return { comeco: null, pinturas: [], cargas: 0 };
  const pinturas = [];
  const seguidas = [...lidas, ate];
  for (let i = 1; i < seguidas.length; i += 1) {
    if (seguidas[i] - seguidas[i - 1] <= LIMITE_SEM_ARQUIVO_MS) {
      pinturas.push({ estado: ESTADOS.NORMAL, de: seguidas[i - 1], ate: seguidas[i] });
    }
  }
  return { comeco: lidas[0], pinturas, cargas: lidas.length };
}

// Trechos provados validos do controle (estado conhecido, de < ate).
function trechosProvados(controle) {
  return (Array.isArray(controle?.trechosProvados) ? controle.trechosProvados : [])
    .map((t) => ({ estado: t.estado, de: emMs(t.de), ate: emMs(t.ate) }))
    .filter((t) => PRIORIDADE[t.estado] && t.de !== null && t.ate !== null && t.ate > t.de);
}

function lerSegmentos(dados) {
  return (Array.isArray(dados?.segmentos) ? dados.segmentos : [])
    .map((s) => ({ estado: s.estado, de: emMs(s.de), ate: emMs(s.ate) }))
    .filter((s) => PRIORIDADE[s.estado] && s.de !== null && s.ate !== null && s.ate > s.de);
}

// Aplica as pinturas aos documentos de cada mes, em transacao (duas passadas ao mesmo tempo nao se
// sobrepoem).
// `refazerAntesDe`: o que estava gravado antes deste instante sai (antes dele so existe o
// preenchimento pelas cargas, feito por esta rotina) e e pintado de novo. `provados`: por cima de tudo.
// `sobreNormal` (Cola 104, item 4): pinturas que so entram onde ja esta "normal". Os provados entram
// em todos os meses que esta passada grava; `todosOsProvados`, tambem nos meses so deles.
async function gravarPinturas({
  db, lojaId, pinturas, quando, agora, refazerAntesDe = null, provados = [], sobreNormal = [], todosOsProvados = false,
}) {
  const meses = porMes(pinturas.filter((p) => p.ate > p.de));
  const sobreNormalPorMes = porMes(sobreNormal.filter((p) => p.ate > p.de));
  Object.keys(sobreNormalPorMes).forEach((mes) => { meses[mes] ??= []; });
  const provadosPorMes = porMes(provados);
  if (todosOsProvados) Object.keys(provadosPorMes).forEach((mes) => { meses[mes] ??= []; });
  if (refazerAntesDe !== null) {
    for (let ms = refazerAntesDe - (DIAS_DOS_LOGS + 1) * DIA; ms < refazerAntesDe; ms += DIA) meses[mesDe(ms)] ??= [];
    meses[mesDe(refazerAntesDe)] ??= [];
  }
  const colecao = db.collection('estabelecimentos').doc(lojaId).collection(COLECAO);
  for (const [mes, doMes] of Object.entries(meses)) {
    const ref = colecao.doc(mes);
    // eslint-disable-next-line no-await-in-loop
    await db.runTransaction(async (tx) => {
      const lido = await tx.get(ref);
      if (!lido.exists && !doMes.length && !(provadosPorMes[mes] || []).length) return;
      let segmentos = lerSegmentos(lido.exists ? lido.data() : null);
      if (refazerAntesDe !== null) {
        segmentos = segmentos.filter((s) => s.ate > refazerAntesDe).map((s) => ({ ...s, de: Math.max(s.de, refazerAntesDe) }));
      }
      // Estado maior por ultimo nao importa: pintar respeita a prioridade.
      for (const p of doMes) segmentos = pintar(segmentos, p.de, p.ate, p.estado);
      const normais = segmentos.filter((s) => s.estado === ESTADOS.NORMAL);
      for (const p of sobreNormalPorMes[mes] || []) {
        for (const n of normais) {
          segmentos = pintar(segmentos, Math.max(p.de, n.de), Math.min(p.ate, n.ate), p.estado);
        }
      }
      for (const p of provadosPorMes[mes] || []) segmentos = substituir(segmentos, p.de, p.ate, p.estado);
      tx.set(ref, {
        mes,
        segmentos: segmentos.map((s) => ({ estado: s.estado, de: quando(s.de), ate: quando(s.ate) })),
        atualizadoEm: quando(agora),
      });
    });
  }
  return Object.keys(meses);
}

async function cargasDesde({ db, lojaId, desde, quando }) {
  const lidas = await db.collection('estabelecimentos').doc(lojaId).collection('IntegrationLogs')
    .where('receivedAt', '>=', quando(desde))
    .select('receivedAt', 'startedAt', 'fileName', 'kind')
    .get();
  return lidas.docs.map((doc) => doc.data());
}

// Hora do ultimo arquivo de produto (Cola 110; antes, Cola 104, de qualquer arquivo entre as 20
// ultimas cargas, e 20 promocoes seguidas escondiam o produto). Com a regravacao, vem das cargas dela;
// senao, a do controle mais as cargas que chegaram desde a passada anterior. Sem nenhuma das duas, as
// cargas dos ultimos 15 dias.
// Cola 117: tambem a hora de CHEGADA (receivedAt; sem ela, a leitura) do ultimo arquivo de produto e
// do ultimo de promocao, para a caixa de status da aba Integrador. Uma leitura so das cargas por
// passada para as tres horas.
function ehArquivoDePromocao(carga) {
  const tipo = carga?.kind;
  if (typeof tipo === 'string' && tipo) return tipo === 'promotions';
  return /REGRAS/i.test(typeof carga?.fileName === 'string' ? carga.fileName : '');
}

function chegadaDaCarga(carga) {
  return emMs(carga?.receivedAt) ?? emMs(carga?.startedAt);
}

function ultimaChegada(cargas, filtro, ate) {
  const horas = cargas.filter(filtro).map(chegadaDaCarga).filter((ms) => ms !== null && ms <= ate);
  return horas.length ? Math.max(...horas) : null;
}

const maior = (a, b) => (a === null ? b : b === null ? a : Math.max(a, b));

async function ultimasHorasDosArquivos({ db, lojaId, controle, inicio, agora, quando, cargasDaRegravacao = null }) {
  const guardados = {
    ultimo: cargasDaRegravacao ? null : emMs(controle?.ultimoArquivoEm),
    produtos: emMs(controle?.produtosRecebidosEm),
    promocoes: emMs(controle?.promocoesRecebidasEm),
  };
  let cargas = cargasDaRegravacao;
  if (!cargas) {
    // Na primeira passada depois da Cola 117 (sem chegadasConferidas), as horas de chegada vem dos 15 dias;
    // depois, so das cargas novas (loja sem promocao nao rele os 15 dias a cada passada).
    const faltaAlguma = guardados.ultimo === null || controle?.chegadasConferidas !== true;
    const desde = faltaAlguma ? agora - DIAS_DOS_LOGS * DIA : Math.min(inicio ?? agora, agora) - FOLGA_DAS_CARGAS_MS;
    cargas = await cargasDesde({ db, lojaId, desde, quando });
  }
  return {
    ultimo: maior(guardados.ultimo, ultimoArquivoDasCargas(cargas, agora)),
    produtos: maior(guardados.produtos, ultimaChegada(cargas, ehArquivoDeProduto, agora)),
    promocoes: maior(guardados.promocoes, ultimaChegada(cargas, ehArquivoDePromocao, agora)),
  };
}

// Comeco do mes anterior ao de `agora` (Sao Paulo): a regravacao da Cola 110 refaz os dois meses.
function comecoDoMesAnterior(agora) {
  const { de } = limitesDoMes(mesDe(agora));
  return limitesDoMes(mesDe(de - 1)).de;
}

// Uma passada de uma loja. Devolve { estado, meses } ou { pulada }.
async function registrarLinhaDaLoja({ db, lojaId, agora = Date.now(), quando }) {
  const loja = db.collection('estabelecimentos').doc(lojaId);
  const [statusLido, controleLido] = await Promise.all([
    loja.collection('IntegrationStatus').doc('current').get(),
    loja.collection(COLECAO).doc(CONTROLE).get(),
  ]);
  const status = statusLido.exists ? statusLido.data() : null;
  const controle = controleLido.exists ? controleLido.data() : null;
  if (!status) return { pulada: 'sem_sinal_de_vida' };
  const visto = emMs(status.lastSeenAt);
  if (!controle && (visto === null || agora - visto > SEM_SINAL_PARA_COMECAR_MS)) return { pulada: 'integrador_antigo' };

  const pinturas = [];
  let comeco = emMs(controle?.comecouEm);
  let inicio = emMs(controle?.ultimaPassadaEm);
  let preenchido = null;
  let refazerAntesDe = null;
  if (!controle) {
    const doLogs = pinturasDosLogs(await cargasDesde({ db, lojaId, desde: agora - DIAS_DOS_LOGS * DIA, quando }), agora);
    comeco = doLogs.comeco ?? agora;
    inicio = agora;
    pinturas.push(...doLogs.pinturas);
    preenchido = { cargas: doLogs.cargas, ate: quando(agora), versao: VERSAO_DO_PREENCHIMENTO };
  } else if (controle.preenchidoPelosLogs && controle.preenchidoPelosLogs.versao !== VERSAO_DO_PREENCHIMENTO) {
    // Loja preenchida com a versao 1: refaz so o que ficou antes do fim do preenchimento.
    const ate = emMs(controle.preenchidoPelosLogs.ate) ?? inicio ?? agora;
    const doLogs = pinturasDosLogs(await cargasDesde({ db, lojaId, desde: ate - DIAS_DOS_LOGS * DIA, quando }), ate);
    comeco = doLogs.comeco ?? comeco ?? ate;
    pinturas.push(...doLogs.pinturas);
    refazerAntesDe = ate;
    preenchido = { cargas: doLogs.cargas, ate: quando(ate), versao: VERSAO_DO_PREENCHIMENTO };
  }
  // Cola 104, item 4, e Cola 110, item 1: uma vez por loja, "sem arquivo" pela regra das 2 h uteis
  // sem arquivo de produto, desde o comeco do mes anterior (pelas cargas que ainda existem), so por
  // cima do normal, com os provados por cima de tudo.
  const sobreNormal = [];
  let regravado = null;
  let cargasDaRegravacao = null;
  if (controle?.semArquivoPelosLogs?.regra !== REGRA_DO_ARQUIVO) {
    const desde = comecoDoMesAnterior(agora);
    cargasDaRegravacao = await cargasDesde({ db, lojaId, desde, quando });
    const pelosArquivos = semArquivoPelosArquivos(cargasDaRegravacao, agora);
    sobreNormal.push(...pelosArquivos.pinturas);
    regravado = { regra: REGRA_DO_ARQUIVO, arquivos: pelosArquivos.arquivos, desde: quando(desde), ate: quando(agora) };
  }
  // Cola 104, item 2: os trechos provados ficam por cima de tudo em toda passada.
  const provados = trechosProvados(controle);
  if (inicio === null || inicio > agora) inicio = agora;
  const horas = await ultimasHorasDosArquivos({ db, lojaId, controle, inicio, agora, quando, cargasDaRegravacao });
  const ultimo = horas.ultimo;
  const passada = pinturasDaPassada({ agora, inicio, comeco, status, ultimaCargaEm: ultimo });
  pinturas.push(...passada.pinturas);
  const meses = await gravarPinturas({
    db, lojaId, pinturas, quando, agora, refazerAntesDe, provados, sobreNormal,
    todosOsProvados: refazerAntesDe !== null || regravado !== null,
  });
  await loja.collection(COLECAO).doc(CONTROLE).set({
    comecouEm: quando(comeco),
    ultimaPassadaEm: quando(agora),
    estadoAgora: passada.estado,
    // Cola 104, item 3: a faixa mostra "Sem arquivo do Linear desde HH:MM" com esta hora.
    // Cola 110: so arquivo de produto.
    ultimoArquivoEm: ultimo === null ? null : quando(ultimo),
    // Cola 110, item 2: quando a parada atinge as 2 h uteis (o push "Integrador sem atualizar o
    // catalogo" sai a partir daqui). Sem arquivo de produto conhecido, null.
    alertaSemArquivoEm: ultimo === null ? null : quando(alertaSemArquivoEm(ultimo)),
    // Cola 117: caixa de status da aba Integrador. Hora de chegada do ultimo arquivo de produto e do
    // ultimo de promocao, e quando cada um atinge 2 h uteis sem arquivo novo (regra da Cola 104).
    produtosRecebidosEm: horas.produtos === null ? null : quando(horas.produtos),
    produtosAlertaEm: horas.produtos === null ? null : quando(alertaSemArquivoEm(horas.produtos)),
    promocoesRecebidasEm: horas.promocoes === null ? null : quando(horas.promocoes),
    promocoesAlertaEm: horas.promocoes === null ? null : quando(alertaSemArquivoEm(horas.promocoes)),
    chegadasConferidas: true,
    ...(preenchido ? { preenchidoPelosLogs: preenchido } : {}),
    ...(regravado ? { semArquivoPelosLogs: regravado } : {}),
  }, { merge: true });
  return { estado: passada.estado, meses };
}

module.exports = {
  CONTROLE,
  COLECAO,
  ESTADOS,
  LIMITE_DA_LEITURA_MS,
  LIMITE_DO_SINAL_MS,
  LIMITE_SEM_ARQUIVO_MS,
  LIMITE_UTIL_SEM_ARQUIVO_MS,
  ORIGEM,
  REGRA_DO_ARQUIVO,
  VERSAO_DO_PREENCHIMENTO,
  alertaSemArquivoEm,
  comecoDoMesAnterior,
  ehArquivoDePromocao,
  ehArquivoDeProduto,
  emMs,
  horaDoArquivo,
  limitesDoMes,
  mesDe,
  pintar,
  pinturasDaPassada,
  pinturasDosLogs,
  porMes,
  registrarLinhaDaLoja,
  semArquivoPelosArquivos,
  substituir,
  trechosProvados,
};
