// Resumo diario das buscas do app, por loja, a partir de estabelecimentos/{loja}/SearchLogs.
//
// Arquivo puro: nao requer firebase-admin nem firebase-functions e recebe as
// referencias por parametro, como categoriasContagem.js e agenteConversas.js.
//
// REGRA QUE NAO SE VIOLA: o termo e guardado exatamente como foi registrado. A unica
// juncao e contar repeticao do mesmo texto. "COCA COLA 1", "COCA COLA 1 LI" e
// "COCA COLA 1 LITRO" sao tres termos, e continuam tres. Nao ha agrupamento por
// prefixo, por semelhanca nem escolha do termo mais longo: interpretar o que o cliente
// quis dizer e assunto de outra camada, depois desta.

// A janela de conversao e a mesma que a rotina do agente usa para ligar conversa a
// pedido: a constante vem de la, nao e criada de novo aqui.
const { PROBABLE_ORDER_WINDOW_MS } = require('./agenteConversas');
const { isTestOrder, orderClientId } = require('./hourlySalesAggregation');
const { idDoProduto } = require('./resumoDoMes');

// Versao 3 (cola B57-01, item C3): a conversao casa o uid da busca com o id do documento em
// Users, o que o pedido grava. Dia gravado na versao 2 e refeito enquanto o SearchLogs dele existir.
const RESUMO_VERSION = 3;
const RESUMO_DOCUMENT = 'buscasResumo';
const DIAS_SUBCOLECAO = 'dias';
// Duas janelas, de proposito. O topo guarda um ano de contagem, para o periodo "Ano" da
// tela mostrar doze meses de verdade; sao 365 linhas pequenas, uns 40 KB. O documento de
// cada dia, com termos e clientes, e a limpeza de SearchLogs ficam em 90 dias. Pedido de
// lista de termos alem de 90 dias devolve o que existe, sem erro.
const DIAS_NO_TOPO = 365;
const DIAS_COM_DOCUMENTO = 90;
const LOTE_DE_EXCLUSAO = 300;
// Teto de dias refeitos por passada, para a migracao de formato nao crescer sem limite.
const DIAS_REFEITOS_POR_PASSADA = 7;
const TIME_ZONE = 'America/Sao_Paulo';

const formatador = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function partes(data) {
  const mapa = {};
  formatador.formatToParts(data).forEach(({ type, value }) => { mapa[type] = value; });
  return mapa;
}

// Dia no fuso da loja, no formato aaaa-mm-dd.
function diaDe(data) {
  const p = partes(data);
  return `${p.year}-${p.month}-${p.day}`;
}

// Quantos minutos o fuso esta a frente do UTC naquele instante.
function deslocamentoMinutos(data) {
  const p = partes(data);
  const comoUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour === '24' ? 0 : p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return (comoUtc - data.getTime()) / 60000;
}

// Comeco e fim do dia no fuso da loja, em instantes UTC.
function limitesDoDia(dia) {
  const [ano, mes, dias] = String(dia).split('-').map(Number);
  const palpite = new Date(Date.UTC(ano, mes - 1, dias, 12, 0, 0));
  const deslocamento = deslocamentoMinutos(palpite);
  const inicio = new Date(Date.UTC(ano, mes - 1, dias, 0, 0, 0) - deslocamento * 60000);
  const fim = new Date(inicio.getTime() + 24 * 60 * 60 * 1000);
  return { inicio, fim };
}

function diaAnterior(agora = new Date()) {
  const { inicio } = limitesDoDia(diaDe(agora));
  return diaDe(new Date(inicio.getTime() - 60 * 60 * 1000));
}

function paraData(valor) {
  if (!valor) return null;
  if (typeof valor.toDate === 'function') return valor.toDate();
  if (valor instanceof Date) return valor;
  const convertido = new Date(valor);
  return Number.isNaN(convertido.getTime()) ? null : convertido;
}

const maisVezes = (a, b) => b.vezes - a.vezes || a.termo.localeCompare(b.termo);

// Pedido que conta na conversao: do mesmo cliente, criado depois da busca e dentro da
// janela de 2 horas. Pedido de teste fica fora, pela mesma regua do resto do Core.
function momentosDePedidoPorCliente(pedidos = [], testAccountIds = new Set()) {
  const porCliente = new Map();
  pedidos.forEach((pedido) => {
    const clienteId = orderClientId(pedido);
    if (!clienteId) return;
    if (isTestOrder(pedido, { testAccount: testAccountIds.has(clienteId) })) return;
    const criado = paraData(pedido?.createdAt);
    if (!criado) return;
    if (!porCliente.has(clienteId)) porCliente.set(clienteId, []);
    porCliente.get(clienteId).push(criado.getTime());
  });
  return porCliente;
}

// A busca (findProducts, no mobile_firebase_api) grava em clienteId o uid do Authentication; o
// pedido grava em clientId o id do documento em Users. Na conta antiga os dois sao diferentes
// (o uid fica no userAuthId do documento), e a busca nunca achava o pedido. Os momentos de
// pedido da busca sao os do uid e os do documento do uid em Users (indiceDeUsuarios.documentoDe,
// a mesma traducao do clienteDocId abaixo). Uid sem documento, ou com documento ambiguo, fica
// so com o proprio uid, como antes.
function momentosDaBusca(pedidosPorCliente, clienteId, clienteDocId) {
  const doUid = pedidosPorCliente.get(clienteId) || [];
  if (!clienteDocId || clienteDocId === clienteId) return doUid;
  return [...doUid, ...(pedidosPorCliente.get(clienteDocId) || [])];
}

// "Comprou" (cola do Thay B57-03p, item 2): os pedidos de cada cliente com os codigos dos produtos
// (id do documento em Products, o mesmo que a busca grava). Mesma regua da conversao: pedido de
// teste e de conta de teste fora.
function comprasPorCliente(pedidos = [], testAccountIds = new Set()) {
  const porCliente = new Map();
  pedidos.forEach((pedido) => {
    const clienteId = orderClientId(pedido);
    if (!clienteId) return;
    if (isTestOrder(pedido, { testAccount: testAccountIds.has(clienteId) })) return;
    const criado = paraData(pedido?.createdAt);
    if (!criado) return;
    const itens = Array.isArray(pedido.productsCart)
      ? pedido.productsCart
      : (Array.isArray(pedido.items) ? pedido.items : []);
    const produtos = new Set(itens.map((item) => idDoProduto(item || {})).filter(Boolean));
    if (!porCliente.has(clienteId)) porCliente.set(clienteId, []);
    porCliente.get(clienteId).push({ criado: criado.getTime(), produtos });
  });
  return porCliente;
}

function comprasDaBusca(comprasPorClienteId, clienteId, clienteDocId) {
  const doUid = comprasPorClienteId.get(clienteId) || [];
  if (!clienteDocId || clienteDocId === clienteId) return doUid;
  return [...doUid, ...(comprasPorClienteId.get(clienteDocId) || [])];
}

// Comprou: pedido do mesmo cliente, criado depois da busca e em ate 2 horas, com pelo menos um
// produto que apareceu disponivel no resultado daquela busca (produtosDisponiveis do registro).
function comprouDaBusca(compras = [], quando, codigos = []) {
  if (!quando || !codigos.length) return false;
  const buscaEm = quando.getTime();
  return compras.some(({ criado, produtos }) => criado >= buscaEm
    && criado - buscaEm <= PROBABLE_ORDER_WINDOW_MS
    && codigos.some((codigo) => produtos.has(String(codigo))));
}

// AUD-01 A11 (regra do Thay de 09/12): algum produto do resultado entrou no carrinho do cliente nesta
// loja entre a busca e 2 horas depois. itens: [{ produto, em (ms) }], a hora em que o item entrou (o
// createTime do documento em Items). Item que entrou e saiu antes da leitura nao aparece: conta como
// nao adicionado (limite conhecido).
function adicionouAoCarrinho(itens = [], quando, codigos = []) {
  if (!quando || !codigos.length) return false;
  const buscaEm = quando.getTime();
  const procurados = new Set(codigos.map(String));
  return itens.some(({ produto, em }) => procurados.has(String(produto))
    && em >= buscaEm
    && em - buscaEm <= PROBABLE_ORDER_WINDOW_MS);
}

function itensDaBusca(carrinhos, clienteId, clienteDocId) {
  const doUid = carrinhos.get(clienteId) || [];
  if (!clienteDocId || clienteDocId === clienteId) return doUid;
  return [...doUid, ...(carrinhos.get(clienteDocId) || [])];
}

// Ids das contas de teste (Users/{id}.isTestAccount), pelo id do documento e pelo uid do login (a
// busca grava o uid). documentos: os de Users, com get.
function contasDeTesteDosUsuarios(documentos = []) {
  const ids = new Set();
  documentos.forEach((documento) => {
    if (documento?.get?.('isTestAccount') !== true) return;
    ids.add(String(documento.id));
    const uid = documento.get('userAuthId');
    if (uid) ids.add(String(uid));
  });
  return ids;
}

function virouPedido(momentos = [], quando) {
  if (!quando) return false;
  const buscaEm = quando.getTime();
  return momentos.some((criado) => criado >= buscaEm && criado - buscaEm <= PROBABLE_ORDER_WINDOW_MS);
}

// buscas: documentos do dia, como objetos simples. Nenhum texto alem do termo sai daqui.
// pedidos: os do dia, para o cruzamento de conversao.
function resumirBuscas({
  buscas = [], dia, pedidos = [], testAccountIds = new Set(), indiceDeUsuarios = null,
  marcaDaLoja = null,
  // AUD-01 A11: itens de carrinho por cliente (uid ou id do documento em Users) e as contas de teste.
  // Sem carrinhos (null), o "Achou e nao adicionou" fica nulo: nao foi apurado.
  carrinhos = null, contasDeTeste = new Set(),
}) {
  const pedidosPorCliente = momentosDePedidoPorCliente(pedidos, testAccountIds);
  const compras = comprasPorCliente(pedidos, testAccountIds);
  const termos = new Map();
  const clientes = new Map();
  let semResultado = 0;
  let convertidas = 0;
  let semPedido = 0;
  let semCliente = 0;
  // "Comprou": so as buscas com cliente gravadas com pelo menos um codigo em produtosDisponiveis,
  // isto e, depois da publicacao da busca nova (cola do Thay B57-03p, item 2, e B57-03r, item 1).
  // As de antes e as sem produto disponivel ficam fora das duas contas.
  let comprou = 0;
  let semCompra = 0;
  let naoAdicionou = 0;
  // Id do documento em Users de cada uid, calculado uma vez por uid.
  const documentos = new Map();
  const documentoDoCliente = (clienteId) => {
    if (!indiceDeUsuarios) return null;
    if (!documentos.has(clienteId)) documentos.set(clienteId, indiceDeUsuarios.documentoDe(clienteId, marcaDaLoja));
    return documentos.get(clienteId);
  };

  buscas.forEach((busca) => {
    const termo = String(busca?.termo ?? '');
    if (!termo) return;
    const quando = paraData(busca?.em);
    const vazio = Number(busca?.resultados || 0) === 0;
    if (vazio) semResultado += 1;

    if (!termos.has(termo)) {
      termos.set(termo, { termo, vezes: 0, semResultado: 0, ultima: null });
    }
    const registro = termos.get(termo);
    registro.vezes += 1;
    if (vazio) registro.semResultado += 1;
    if (quando && (!registro.ultima || quando > registro.ultima)) registro.ultima = quando;

    // Busca sem clienteId nao entra em nenhum dos dois lados da conversao: nao da para
    // saber de quem e. Fica na contagem a parte, para a tela dizer quantas ficaram fora.
    const clienteId = String(busca?.clienteId || '');
    if (!clienteId) {
      semCliente += 1;
      return;
    }

    const convertida = virouPedido(momentosDaBusca(pedidosPorCliente, clienteId, documentoDoCliente(clienteId)), quando);
    if (convertida) convertidas += 1;
    else semPedido += 1;

    // Base do "Comprou" (resposta do Thay de 20/11, cola B57-03r, item 1): so a busca com pelo
    // menos um produto disponivel. Busca so com produto sem estoque, ou sem resultado, fica fora
    // das duas contas. semCompra e tambem o "Buscas que nao viraram pedido" da tela (item 2).
    const codigos = Array.isArray(busca?.produtosDisponiveis)
      ? busca.produtosDisponiveis.map(String).filter(Boolean)
      : [];
    let comprouAgora = false;
    if (codigos.length) {
      comprouAgora = comprouDaBusca(comprasDaBusca(compras, clienteId, documentoDoCliente(clienteId)), quando, codigos);
      if (comprouAgora) comprou += 1;
      else semCompra += 1;
    }

    // AUD-01 A11: achou (produto disponivel), nao comprou em 2 horas e nada do resultado entrou no
    // carrinho em 2 horas. Busca de conta de teste (uid ou documento) fica fora.
    const docId = documentoDoCliente(clienteId);
    const deTeste = contasDeTeste.has(clienteId) || (docId && contasDeTeste.has(docId));
    const naoAdicionouAgora = Boolean(carrinhos && codigos.length && !comprouAgora && !deTeste
      && !adicionouAoCarrinho(itensDaBusca(carrinhos, clienteId, docId), quando, codigos));
    if (naoAdicionouAgora) naoAdicionou += 1;

    if (!clientes.has(clienteId)) {
      clientes.set(clienteId, {
        clienteId, buscas: 0, convertidas: 0, naoAdicionou: 0, termos: new Map(),
      });
    }
    const cliente = clientes.get(clienteId);
    cliente.buscas += 1;
    if (naoAdicionouAgora) cliente.naoAdicionou += 1;
    if (convertida) cliente.convertidas += 1;
    if (!cliente.termos.has(termo)) {
      cliente.termos.set(termo, { termo, vezes: 0, primeira: quando, ultima: quando });
    }
    const doCliente = cliente.termos.get(termo);
    doCliente.vezes += 1;
    if (quando) {
      if (!doCliente.primeira || quando < doCliente.primeira) doCliente.primeira = quando;
      if (!doCliente.ultima || quando > doCliente.ultima) doCliente.ultima = quando;
    }
  });

  return {
    version: RESUMO_VERSION,
    dia,
    buscas: buscas.length,
    semResultado,
    convertidas,
    semPedido,
    semCliente,
    comprou,
    semCompra,
    naoAdicionou: carrinhos ? naoAdicionou : null,
    termosDistintos: termos.size,
    clientes: clientes.size,
    termos: [...termos.values()].sort(maisVezes),
    porCliente: [...clientes.values()]
      .map((cliente) => ({
        clienteId: cliente.clienteId,
        // Id do documento em Users, para o painel casar a busca com o cadastro. Nulo
        // quando o uid nao tem documento, ou quando tem mais de um: escolher no escuro e
        // pior que nao ter. O clienteId segue cru, pela regra do registro bruto.
        clienteDocId: documentoDoCliente(cliente.clienteId),
        buscas: cliente.buscas,
        convertidas: cliente.convertidas,
        naoAdicionou: carrinhos ? cliente.naoAdicionou : null,
        termos: [...cliente.termos.values()].sort(maisVezes),
      }))
      .sort((a, b) => b.buscas - a.buscas || a.clienteId.localeCompare(b.clienteId)),
  };
}

function resumoReference(storeRef) {
  return storeRef.collection('Stats').doc(RESUMO_DOCUMENT);
}

function diaReference(storeRef, dia) {
  return resumoReference(storeRef).collection(DIAS_SUBCOLECAO).doc(dia);
}

async function carregarBuscasDoDia({ storeRef, dia }) {
  const { inicio, fim } = limitesDoDia(dia);
  const snapshot = await storeRef
    .collection('SearchLogs')
    .where('em', '>=', inicio)
    .where('em', '<', fim)
    .get();
  return snapshot.docs.map((documento) => documento.data());
}

// Dia no formato aaaa-mm-dd, n dias para tras.
function diaMenos(dia, n) {
  const { inicio } = limitesDoDia(dia);
  return diaDe(new Date(inicio.getTime() - n * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000));
}

// Duas partes: o documento do dia, com termos e clientes, e o resumo de topo, que guarda
// so a contagem de cada dia. A tela filtra qualquer periodo ate um ano pelo topo, numa
// leitura, e abre os dias quando quiser a lista de termos.
//
// Cada linha do topo traz `documento`, dizendo se o documento daquele dia ainda existe.
// E por isso que a limpeza nao tenta apagar de novo, toda noite, dia que ja foi apagado.
async function escreverResumoDeBuscas({
  storeRef,
  resumo,
  atualizadoEm,
  diasNoTopo = DIAS_NO_TOPO,
  diasComDocumento = DIAS_COM_DOCUMENTO,
}) {
  await diaReference(storeRef, resumo.dia).set({ ...resumo, atualizadoEm });

  const referencia = resumoReference(storeRef);
  const atual = await referencia.get();
  const anteriores = (atual.exists ? atual.get('dias') : null) || [];
  const linha = {
    dia: resumo.dia,
    buscas: resumo.buscas,
    semResultado: resumo.semResultado,
    termosDistintos: resumo.termosDistintos,
    clientes: resumo.clientes,
    // Conversao no topo tambem: qualquer periodo ate um ano sai de uma leitura, sem abrir
    // os documentos de dia. Numero absoluto, como os outros; a porcentagem e da tela.
    convertidas: resumo.convertidas,
    semPedido: resumo.semPedido,
    // "Comprou" (B57-03p): base e comprou + semCompra; zero nos dois e dia sem busca gravada
    // com os codigos dos produtos.
    comprou: resumo.comprou,
    semCompra: resumo.semCompra,
    // AUD-01 A11: "Achou e nao adicionou ao carrinho"; nulo no dia que nao leu o carrinho.
    naoAdicionou: resumo.naoAdicionou,
    documento: true,
  };
  // A janela do topo e de data, nao de quantidade: dia mais velho que ela perde a linha.
  // O corte por quantidade fica como teto, para o documento nunca crescer sem limite.
  const limiteDoTopo = diaMenos(resumo.dia, diasNoTopo);
  const dias = [...anteriores.filter((entrada) => entrada?.dia !== resumo.dia), linha]
    .filter((entrada) => entrada?.dia && String(entrada.dia) >= limiteDoTopo)
    .sort((a, b) => String(a.dia).localeCompare(String(b.dia)))
    .slice(-diasNoTopo);

  // Documento de dia mais velho que a retencao sai; a linha de contagem fica.
  const corte = diaMenos(resumo.dia, diasComDocumento);
  const semDocumento = [];
  for (const entrada of dias) {
    if (entrada.documento === false) continue;
    if (String(entrada.dia) >= corte) continue;
    await diaReference(storeRef, entrada.dia).delete();
    entrada.documento = false;
    semDocumento.push(entrada.dia);
  }

  await referencia.set({
    version: RESUMO_VERSION,
    atualizadoEm,
    primeiroDia: dias[0]?.dia || resumo.dia,
    ultimoDia: dias.at(-1)?.dia || resumo.dia,
    primeiroDiaComDocumento: dias.find((entrada) => entrada.documento !== false)?.dia || resumo.dia,
    dias,
  });

  // Linha que saiu da janela do topo: o documento dela, se ainda existia, vai embora.
  const mantidos = new Set(dias.map((entrada) => entrada.dia));
  const fora = anteriores
    .filter((entrada) => entrada?.dia && !mantidos.has(entrada.dia))
    .map((entrada) => entrada.dia);
  for (const dia of fora) {
    await diaReference(storeRef, dia).delete();
  }

  return {
    dias: dias.length,
    diasSemDocumento: semDocumento.length,
    linhasRemovidas: fora.length,
  };
}

// Chamada so depois de o resumo estar gravado: se falhar aqui, o resumo fica.
async function limparBuscasAntigas({
  storeRef, antesDe, lote = LOTE_DE_EXCLUSAO, maximo = 5000,
}) {
  let removidos = 0;
  while (removidos < maximo) {
    const snapshot = await storeRef
      .collection('SearchLogs')
      .where('em', '<', antesDe)
      .limit(lote)
      .get();
    if (snapshot.empty) break;
    for (const documento of snapshot.docs) {
      await documento.ref.delete();
      removidos += 1;
    }
    if (snapshot.size < lote) break;
  }
  return removidos;
}

function limiteDeRetencao(agora = new Date(), diasComDocumento = DIAS_COM_DOCUMENTO) {
  return new Date(agora.getTime() - diasComDocumento * 24 * 60 * 60 * 1000);
}

// Sem acento e em maiuscula, nos dois lados da comparacao.
function semAcentoEmMaiuscula(valor) {
  return String(valor ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function termosSemResultado(resumo) {
  return (resumo?.termos || []).filter((termo) => Number(termo?.semResultado || 0) > 0);
}

// A busca do app devolveu zero. Procurar o termo DENTRO do nome dos produtos ativos
// diz qual dos dois casos e: a loja tinha o produto e a busca falhou (defeito nosso,
// venda perdida), ou a loja nao tinha (decisao de compra).
//
// De proposito nao se usa wordKeys nem searchIndex: as chaves sao justamente o que
// falhou, e repetir a consulta por elas daria o mesmo zero.
function marcarTermosSemResultado({ resumo, nomes = [] }) {
  const catalogo = nomes.map(semAcentoEmMaiuscula).filter(Boolean);
  termosSemResultado(resumo).forEach((termo) => {
    const procurado = semAcentoEmMaiuscula(termo.termo);
    termo.existeNoCatalogo = Boolean(procurado)
      && catalogo.some((nome) => nome.includes(procurado));
  });
  return resumo;
}

// Nomes dos produtos ativos (isTrashed == false). Uma leitura por produto, e so nas
// noites em que o dia teve termo sem resultado.
async function carregarNomesDoCatalogo({
  storeRef, documentIdPath = null, pagina = 1000, mirroredProducts = null,
}) {
  // Produtos do espelho do catalogo (catalogoEspelho.js); ausentes, le Products direto.
  if (Array.isArray(mirroredProducts)) return mirroredProducts.map((produto) => produto?.name);
  const produtos = storeRef.collection('Products').where('isTrashed', '==', false);
  if (!documentIdPath) {
    const snapshot = await produtos.select('name').get();
    return snapshot.docs.map((documento) => documento.get('name'));
  }

  const nomes = [];
  let ultimo = null;
  while (true) {
    let consulta = produtos.orderBy(documentIdPath).select('name').limit(pagina);
    if (ultimo) consulta = consulta.startAfter(ultimo);
    const snapshot = await consulta.get();
    if (snapshot.empty) break;
    snapshot.docs.forEach((documento) => nomes.push(documento.get('name')));
    ultimo = snapshot.docs.at(-1);
    if (snapshot.size < pagina) break;
  }
  return nomes;
}

// Um dia: busca, pedido do dia para a conversao, e a marca de catalogo nos termos sem
// resultado. Usada pelo dia corrente e pelos dias refeitos.
async function resumirUmDia({
  storeRef,
  dia,
  carregarPedidos = null,
  testAccountIdsFor = null,
  documentIdPath = null,
  mirroredProducts = null,
  indiceDeUsuarios = null,
  marcaDaLoja = null,
  buscas = null,
  carregarCarrinhos = null,
  contasDeTeste = new Set(),
}) {
  const doDia = buscas || await carregarBuscasDoDia({ storeRef, dia });

  // Pedidos lidos so quando ha busca com cliente: sem cliente nao ha conversao a apurar.
  // A janela vai do comeco do dia ate 2 horas depois do fim dele, porque busca das 23h50
  // converte com pedido da meia-noite e meia.
  let pedidos = [];
  let testAccountIds = new Set();
  let pedidosLidos = 0;
  if (doDia.some((busca) => busca?.clienteId) && carregarPedidos) {
    const { inicio, fim } = limitesDoDia(dia);
    pedidos = await carregarPedidos({
      inicio,
      fim: new Date(fim.getTime() + PROBABLE_ORDER_WINDOW_MS),
    }) || [];
    pedidosLidos = pedidos.length;
    if (testAccountIdsFor) testAccountIds = await testAccountIdsFor(pedidos);
  }

  // AUD-01 A11: carrinho lido so dos clientes com busca de produto disponivel (o uid e o documento em
  // Users), uma vez por dia resumido.
  let carrinhos = null;
  if (carregarCarrinhos) {
    const ids = new Set();
    doDia.forEach((busca) => {
      const clienteId = String(busca?.clienteId || '');
      if (!clienteId || !Array.isArray(busca?.produtosDisponiveis) || !busca.produtosDisponiveis.length) return;
      ids.add(clienteId);
      const docId = indiceDeUsuarios ? indiceDeUsuarios.documentoDe(clienteId, marcaDaLoja) : null;
      if (docId) ids.add(String(docId));
    });
    carrinhos = ids.size ? await carregarCarrinhos({ clienteIds: [...ids] }) : new Map();
  }

  const resumo = resumirBuscas({
    buscas: doDia, dia, pedidos, testAccountIds, indiceDeUsuarios, marcaDaLoja, carrinhos, contasDeTeste,
  });

  // Catalogo lido uma vez por dia resumido, e so se houver termo sem resultado.
  let catalogoLido = 0;
  let origemDosProdutos = 'nao-precisou';
  if (termosSemResultado(resumo).length) {
    const nomes = await carregarNomesDoCatalogo({ storeRef, documentIdPath, mirroredProducts });
    catalogoLido = nomes.length;
    origemDosProdutos = Array.isArray(mirroredProducts) ? 'espelho' : 'recuo';
    marcarTermosSemResultado({ resumo, nomes });
  }

  return {
    resumo, buscas: doDia, pedidosLidos, catalogoLido, origemDosProdutos,
  };
}

// Dia gravado numa versao anterior a atual e refeito a partir de SearchLogs, com teto por
// passada. Dia cujo SearchLogs ja foi apagado pela retencao fica como esta: refazer com a
// colecao vazia trocaria numero por zero.
//
// Os dias sao olhados do mais novo para o mais velho, e o teto conta so os refeitos: o dia ja
// na versao atual e pulado e a passada segue para os mais velhos (cola B57-01, item C3). Antes,
// os candidatos eram so os sete dias mais novos, e um dia mais velho que eles nunca era refeito.
// Custa uma leitura por documento de dia (ate 90) por loja e por noite.
async function refazerDiasAntigos({
  storeRef,
  diaCorrente,
  atualizadoEm,
  maximoDeDias = DIAS_REFEITOS_POR_PASSADA,
  ...resto
}) {
  const indice = await resumoReference(storeRef).get();
  const linhas = (indice.exists ? indice.get('dias') : null) || [];
  const candidatos = linhas
    .filter((linha) => linha?.dia && linha.dia !== diaCorrente && linha.documento !== false)
    .map((linha) => linha.dia)
    .sort()
    .reverse();

  const refeitos = [];
  const semDadoBruto = [];
  for (const dia of candidatos) {
    if (refeitos.length >= maximoDeDias) break;
    const documento = await diaReference(storeRef, dia).get();
    if (!documento.exists) continue;
    if (Number(documento.get('version') || 0) >= RESUMO_VERSION) continue;

    const buscas = await carregarBuscasDoDia({ storeRef, dia });
    if (!buscas.length && Number(documento.get('buscas') || 0) > 0) {
      semDadoBruto.push(dia);
      continue;
    }
    const { resumo } = await resumirUmDia({ storeRef, dia, buscas, ...resto });
    await escreverResumoDeBuscas({ storeRef, resumo, atualizadoEm });
    refeitos.push(dia);
  }
  return { diasRefeitos: refeitos.sort(), diasSemDadoBruto: semDadoBruto.sort() };
}

// Resumo do dia anterior, gravacao, e so entao a limpeza.
async function rodarResumoDeBuscas({
  storeRef,
  agora = new Date(),
  atualizadoEm,
  diasNoTopo = DIAS_NO_TOPO,
  diasComDocumento = DIAS_COM_DOCUMENTO,
  documentIdPath = null,
  mirroredProducts = null,
  // Injetados pelo index.js: PurchaseRequests e colecao da raiz, nao da loja.
  carregarPedidos = null,
  testAccountIdsFor = null,
  // Indice de Users montado uma vez por passada e reaproveitado nas quatro lojas.
  indiceDeUsuarios = null,
  marcaDaLoja = null,
  diasRefeitosPorPassada = DIAS_REFEITOS_POR_PASSADA,
  limpar = true,
  // AUD-01 A11: injetados pelo index.js (o carrinho fica em Users/{cliente}/ShoppingCart).
  carregarCarrinhos = null,
  contasDeTeste = new Set(),
}) {
  const dia = diaAnterior(agora);
  const umDia = await resumirUmDia({
    storeRef,
    dia,
    carregarPedidos,
    testAccountIdsFor,
    documentIdPath,
    mirroredProducts,
    indiceDeUsuarios,
    marcaDaLoja,
    carregarCarrinhos,
    contasDeTeste,
  });
  const { resumo, pedidosLidos, catalogoLido, origemDosProdutos } = umDia;

  const gravado = await escreverResumoDeBuscas({
    storeRef, resumo, atualizadoEm, diasNoTopo, diasComDocumento,
  });

  // Depois do dia corrente: dia de versao antiga e refeito, com teto por passada.
  const migracao = await refazerDiasAntigos({
    storeRef,
    diaCorrente: dia,
    atualizadoEm,
    maximoDeDias: diasRefeitosPorPassada,
    carregarPedidos,
    testAccountIdsFor,
    documentIdPath,
    mirroredProducts,
    indiceDeUsuarios,
    marcaDaLoja,
  });

  let removidos = 0;
  let falhaNaLimpeza = null;
  if (limpar) {
    try {
      removidos = await limparBuscasAntigas({
        storeRef,
        antesDe: limiteDeRetencao(agora, diasComDocumento),
      });
    } catch (error) {
      falhaNaLimpeza = error?.message || String(error);
    }
  }

  return {
    dia,
    buscas: resumo.buscas,
    semResultado: resumo.semResultado,
    convertidas: resumo.convertidas,
    semPedido: resumo.semPedido,
    semCliente: resumo.semCliente,
    comprou: resumo.comprou,
    semCompra: resumo.semCompra,
    naoAdicionou: resumo.naoAdicionou,
    termosDistintos: resumo.termosDistintos,
    clientes: resumo.clientes,
    catalogoLido,
    pedidosLidos,
    origemDosProdutos,
    ...gravado,
    diasRefeitos: migracao.diasRefeitos.length,
    ...(migracao.diasRefeitos.length ? { diasRefeitosEm: migracao.diasRefeitos } : {}),
    ...(migracao.diasSemDadoBruto.length ? { diasSemDadoBruto: migracao.diasSemDadoBruto } : {}),
    removidos,
    ...(falhaNaLimpeza ? { falhaNaLimpeza } : {}),
  };
}

module.exports = {
  adicionouAoCarrinho,
  contasDeTesteDosUsuarios,
  DIAS_COM_DOCUMENTO,
  DIAS_NO_TOPO,
  RESUMO_DOCUMENT,
  RESUMO_VERSION,
  carregarBuscasDoDia,
  carregarNomesDoCatalogo,
  comprasPorCliente,
  comprouDaBusca,
  diaAnterior,
  diaDe,
  diaMenos,
  diaReference,
  escreverResumoDeBuscas,
  limiteDeRetencao,
  limitesDoDia,
  limparBuscasAntigas,
  marcarTermosSemResultado,
  momentosDaBusca,
  momentosDePedidoPorCliente,
  refazerDiasAntigos,
  resumirBuscas,
  resumirUmDia,
  termosSemResultado,
  virouPedido,
  resumoReference,
  rodarResumoDeBuscas,
};
