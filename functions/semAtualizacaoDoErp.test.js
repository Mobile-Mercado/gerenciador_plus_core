const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  CAMPO_DA_NOITE,
  CAMPO_DA_OPCAO,
  MOTIVO_DO_PRAZO,
  SITUACOES,
  cargaCompletaAceita,
  cargaEmAndamento,
  decidir,
  diasDesde,
  erroDaOpcao,
  opcaoLigada,
  quemSai,
  saiPeloPrazo,
  tirarSemAtualizacaoDaLoja,
} = require('./semAtualizacaoDoErp');

// Cola 143. Falham com o codigo de antes: semAtualizacaoDoErp.js e a rotina nao existiam.

const AGORA = new Date('2026-12-10T07:45:00.000Z'); // 04:45 de 10/12 em Sao Paulo
const AGORA_MS = AGORA.getTime();
const DIA = 24 * 60 * 60 * 1000;
const carimbo = (iso) => ({ toMillis: () => Date.parse(iso) });
const FieldValue = {
  serverTimestamp: () => ({ servidor: true }),
  arrayUnion: (...valores) => ({ arrayUnion: valores }),
};

const marcado = (desdeIso, extra = {}) => ({
  name: 'Produto',
  isActive: true,
  isTrashed: false,
  offReasons: ['fora_do_erp'],
  offReasonsSince: { fora_do_erp: carimbo(desdeIso) },
  ...extra,
});

const opcao = (extra = {}) => ({ ligado: true, dias: 7, saemAoSalvar: 3, salvoEm: '2026-12-09T15:00:00.000Z', ...extra });

const completo = (horasAtras, lidos, extra = {}) => ({
  kind: 'full',
  fileName: `PRODUTOS-${horasAtras}.xml`,
  receivedAt: carimbo(new Date(AGORA_MS - horasAtras * 3600 * 1000).toISOString()),
  productsRead: lidos,
  error: null,
  ...extra,
});

// Banco em memoria com o que a tarefa usa: doc, collection, where encadeado, count e transacao.
function bancoFalso(inicial, { aoLerNaTransacao = null } = {}) {
  const docs = new Map(Object.entries(inicial).map(([caminho, dados]) => [caminho, { ...dados }]));
  const aplicar = (atual, dados) => {
    Object.entries(dados).forEach(([chave, valor]) => {
      if (valor && valor.arrayUnion) {
        const lista = Array.isArray(atual[chave]) ? atual[chave] : [];
        atual[chave] = [...lista, ...valor.arrayUnion.filter((item) => !lista.includes(item))];
      } else if (chave.includes('.')) {
        const [mapa, campo] = chave.split('.');
        atual[mapa] = { ...(atual[mapa] || {}), [campo]: valor };
      } else {
        atual[chave] = valor;
      }
    });
  };
  const snapshot = (caminho) => {
    const dados = docs.get(caminho);
    return { id: caminho.split('/').at(-1), exists: dados !== undefined, data: () => (dados === undefined ? undefined : { ...dados }), ref: ref(caminho) };
  };
  const ref = (caminho) => ({
    id: caminho.split('/').at(-1),
    path: caminho,
    get: async () => snapshot(caminho),
    update: async (dados) => {
      if (!docs.has(caminho)) throw new Error(`sem documento ${caminho}`);
      aplicar(docs.get(caminho), dados);
    },
    collection: (nome) => colecao(`${caminho}/${nome}`),
  });
  const valorDe = (dados, campo) => campo.split('.').reduce((valor, parte) => valor?.[parte], dados);
  const consulta = (caminho, filtros) => ({
    where: (campo, op, valor) => consulta(caminho, [...filtros, [campo, op, valor]]),
    select: () => consulta(caminho, filtros),
    get: async () => ({
      docs: [...docs.keys()]
        .filter((chave) => chave.startsWith(`${caminho}/`) && chave.split('/').length === caminho.split('/').length + 1)
        .filter((chave) => filtros.every(([campo, op, valor]) => {
          const atual = valorDe(docs.get(chave), campo);
          if (op === '==') return atual === valor;
          if (op === 'array-contains') return Array.isArray(atual) && atual.includes(valor);
          throw new Error(`op ${op}`);
        }))
        .map(snapshot),
    }),
    count: () => ({ get: async () => { const lidos = await consulta(caminho, filtros).get(); return { data: () => ({ count: lidos.docs.length }) }; } }),
  });
  let novos = 0;
  const colecao = (caminho) => ({ doc: (id) => { novos += 1; return ref(`${caminho}/${id || `novo-${novos}`}`); }, ...consulta(caminho, []) });
  const db = {
    collection: (nome) => colecao(nome),
    runTransaction: async (corpo) => {
      const escritas = [];
      const resultado = await corpo({
        get: async (alvo) => {
          if (aoLerNaTransacao) aoLerNaTransacao(alvo, docs);
          return snapshot(alvo.path);
        },
        update: (alvo, dados) => escritas.push(() => aplicar(docs.get(alvo.path), dados)),
        create: (alvo, dados) => escritas.push(() => docs.set(alvo.path, { ...dados })),
      });
      escritas.forEach((escrever) => escrever());
      return resultado;
    },
  };
  const acoes = () => [...docs.entries()].filter(([chave]) => chave.startsWith('estabelecimentos/zg/AcoesEquipe/')).map(([, dados]) => dados);
  return { db, docs, acoes, loja: () => docs.get('estabelecimentos/zg'), produto: (id) => docs.get(`estabelecimentos/zg/Products/${id}`) };
}

// O completo das 02:00 da noite seguinte.
const completoDaNoiteSeguinte = (banco) => banco.docs.set('estabelecimentos/zg/IntegrationLogs/seguinte', completo(-21, 5000));

function lojaCom({ opcaoDaLoja = opcao(), noite = undefined, produtos = {}, logs = [completo(3, 5000), completo(27, 5000)], status = { cycleStage: null } } = {}) {
  const inicial = { 'estabelecimentos/zg': { name: 'ZG', ...(opcaoDaLoja ? { [CAMPO_DA_OPCAO]: opcaoDaLoja } : {}), ...(noite ? { [CAMPO_DA_NOITE]: noite } : {}) } };
  Object.entries(produtos).forEach(([id, dados]) => { inicial[`estabelecimentos/zg/Products/${id}`] = dados; });
  logs.forEach((registro, i) => { inicial[`estabelecimentos/zg/IntegrationLogs/c${i}`] = registro; });
  if (status) inicial['estabelecimentos/zg/IntegrationStatus/current'] = status;
  return bancoFalso(inicial);
}

// Seis a venda marcados em datas diferentes, mais outros a venda sem marca (quatro: dez a venda).
function catalogo(semMarca = 4) {
  return {
    m28: marcado('2026-11-28T05:00:00.000Z'),
    m01: marcado('2026-12-01T05:00:00.000Z'),
    m03: marcado('2026-12-03T05:00:00.000Z'), // 03/12 02:00 em SP: 7 dias em 10/12
    m04: marcado('2026-12-04T05:00:00.000Z'), // 6 dias: fica
    m09: marcado('2026-12-09T05:00:00.000Z'),
    semData: { ...marcado('2026-11-28T05:00:00.000Z'), offReasonsSince: { fora_do_erp: null } },
    ...Object.fromEntries(Array.from({ length: semMarca }, (_, i) => [`a${i + 1}`, { isActive: true, isTrashed: false }])),
  };
}

test('1e: a opcao vai inteira, com N de 1 a 60, A inteiro e salvoEm em data', () => {
  assert.equal(erroDaOpcao(opcao()), null);
  assert.equal(erroDaOpcao(opcao({ ligado: false, dias: 1, saemAoSalvar: 0 })), null);
  assert.equal(erroDaOpcao(opcao({ dias: 60 })), null);
  assert.equal(erroDaOpcao(opcao({ dias: 0 })), 'dias');
  assert.equal(erroDaOpcao(opcao({ dias: 61 })), 'dias');
  assert.equal(erroDaOpcao(opcao({ dias: 7.5 })), 'dias');
  assert.equal(erroDaOpcao(opcao({ dias: '7' })), 'dias');
  assert.equal(erroDaOpcao(opcao({ ligado: 'sim' })), 'ligado');
  assert.equal(erroDaOpcao(opcao({ saemAoSalvar: -1 })), 'saemAoSalvar');
  assert.equal(erroDaOpcao(opcao({ salvoEm: 'ontem' })), 'salvoEm');
  assert.equal(erroDaOpcao({ ligado: true, dias: 7, saemAoSalvar: 3 }), 'campos');
  assert.equal(erroDaOpcao({ ...opcao(), extra: 1 }), 'campos');
  assert.equal(erroDaOpcao(null), 'formato');
  assert.equal(opcaoLigada({}), null, 'sem o campo: desligada (o comeco de toda loja)');
  assert.equal(opcaoLigada({ [CAMPO_DA_OPCAO]: opcao({ ligado: false }) }), null);
  assert.equal(opcaoLigada({ [CAMPO_DA_OPCAO]: opcao({ dias: 99 }) }), null, 'invalida: nao roda');
  assert.equal(opcaoLigada({ [CAMPO_DA_OPCAO]: opcao() }).dias, 7);
});

test('2a: dias de calendario de Sao Paulo, como o desenho (28/11 com N = 7 sai em 05/12)', () => {
  const em = (iso) => Date.parse(iso);
  assert.equal(diasDesde(em('2026-11-28T03:00:00Z'), em('2026-12-05T02:59:00Z')), 6, '04/12 23:59 em SP');
  assert.equal(diasDesde(em('2026-11-28T03:00:00Z'), em('2026-12-05T03:00:00Z')), 7, '05/12 00:00 em SP');
  assert.equal(diasDesde(em('2026-11-29T02:59:00Z'), em('2026-12-05T03:00:00Z')), 7, '28/11 23:59 em SP conta como 28/11');
  assert.equal(diasDesde(em('2026-12-10T05:00:00Z'), AGORA_MS), 0);
});

test('2a: sai so o produto a venda com a marca ha N dias ou mais; equipe, lixeira, sem data e ja tirado ficam', () => {
  const dias = 7;
  assert.equal(saiPeloPrazo(marcado('2026-12-03T05:00:00Z'), dias, AGORA_MS), true);
  assert.equal(saiPeloPrazo(marcado('2026-12-04T05:00:00Z'), dias, AGORA_MS), false, '6 dias');
  assert.equal(saiPeloPrazo(marcado('2026-11-01T05:00:00Z', { isActive: false }), dias, AGORA_MS), false, 'ja fora do app');
  assert.equal(saiPeloPrazo(marcado('2026-11-01T05:00:00Z', { isTrashed: true }), dias, AGORA_MS), false, 'lixeira');
  assert.equal(saiPeloPrazo(marcado('2026-11-01T05:00:00Z', { retiradoPelaEquipe: { tipo: 'ateRepor' } }), dias, AGORA_MS), false, 'marca da equipe');
  assert.equal(saiPeloPrazo(marcado('2026-11-01T05:00:00Z', { offReasons: ['fora_do_erp', MOTIVO_DO_PRAZO] }), dias, AGORA_MS), false, 'religado a mao depois de sair');
  assert.equal(saiPeloPrazo(marcado('2026-11-01T05:00:00Z', { offReasons: [] }), dias, AGORA_MS), false, 'sem a marca');
  assert.equal(saiPeloPrazo({ ...marcado('2026-11-01T05:00:00Z'), offReasonsSince: { fora_do_erp: null } }, dias, AGORA_MS), false, 'marca sem data');
  const ordem = quemSai([{ id: 'b', ...marcado('2026-12-01T05:00:00Z') }, { id: 'a', ...marcado('2026-11-28T05:00:00Z') }], dias, AGORA_MS);
  assert.deepEqual(ordem.map((produto) => produto.id), ['a', 'b'], 'a marca mais antiga sai primeiro');
});

test('2d: carga completa aceita nas ultimas 24 h, sem erro e com 90% do completo anterior', () => {
  assert.equal(cargaCompletaAceita([completo(3, 5248), completo(27, 5248)], AGORA_MS).aceita, true);
  assert.equal(cargaCompletaAceita([completo(3, 4724), completo(27, 5248)], AGORA_MS).aceita, true, '4724 de 5248: 90% (o integrador pede products >= referencia x 0,9)');
  assert.equal(cargaCompletaAceita([completo(3, 4723), completo(27, 5248)], AGORA_MS).motivo, 'completo_abaixo_de_90');
  assert.equal(cargaCompletaAceita([completo(25, 5248), completo(49, 5248)], AGORA_MS).motivo, 'sem_completo_24h');
  assert.equal(cargaCompletaAceita([{ ...completo(3, 5248), kind: 'partial' }, completo(30, 5248)], AGORA_MS).motivo, 'sem_completo_24h', 'parcial nao conta');
  assert.equal(cargaCompletaAceita([completo(3, 5248, { error: 'falhou' }), completo(27, 5248)], AGORA_MS).motivo, 'completo_com_erro');
  assert.equal(cargaCompletaAceita([completo(3, 0), completo(27, 5248)], AGORA_MS).motivo, 'completo_vazio');
  assert.equal(cargaCompletaAceita([completo(3, 5248)], AGORA_MS).motivo, 'sem_completo_anterior', 'sem referencia: na duvida, nao tira');
  assert.equal(cargaCompletaAceita([], AGORA_MS).aceita, false);
});

test('2b: com um ciclo do integrador aberto e sinal de vida recente, a loja fica para a noite seguinte', () => {
  assert.equal(cargaEmAndamento({ cycleStage: null }, AGORA_MS), false);
  assert.equal(cargaEmAndamento({ cycleStage: 'lendo', lastSeenAt: carimbo(new Date(AGORA_MS - 60000).toISOString()) }, AGORA_MS), true);
  assert.equal(cargaEmAndamento({ cycleStage: 'lendo', lastSeenAt: carimbo(new Date(AGORA_MS - 2 * 3600000).toISOString()) }, AGORA_MS), false, 'etapa velha de integrador fechado');
  assert.equal(cargaEmAndamento(null, AGORA_MS), false);
});

test('2e: primeira noite tira no maximo o A gravado; nas outras, mais de 10% dos a venda nao tira nenhum', () => {
  const candidatos = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => ({ id }));
  const primeira = decidir({ opcao: opcao({ saemAoSalvar: 3 }), noiteAnterior: null, candidatos, aVenda: 10 });
  assert.deepEqual(primeira.tirar.map((p) => p.id), ['p1', 'p2', 'p3']);
  assert.equal(primeira.situacao, SITUACOES.tetoDaPrimeiraNoite);
  assert.equal(primeira.restantes, 2);
  const mudouN = decidir({ opcao: opcao({ saemAoSalvar: 5, salvoEm: '2026-12-09T20:00:00.000Z' }), noiteAnterior: { salvoEm: '2026-12-01T10:00:00.000Z' }, candidatos, aVenda: 10 });
  assert.equal(mudouN.primeiraNoite, true, 'salvou de novo (ligou ou mudou o N): primeira noite');
  assert.equal(mudouN.tirar.length, 5, 'na primeira noite os 10% nao valem');
  const outra = (aVenda, total = 5) => decidir({ opcao: opcao(), noiteAnterior: { salvoEm: opcao().salvoEm }, candidatos: candidatos.slice(0, total), aVenda });
  assert.equal(outra(50).situacao, SITUACOES.tirou, '5 de 50 = 10%: tira');
  assert.equal(outra(50).tirar.length, 5);
  assert.equal(outra(49).situacao, SITUACOES.acimaDe10PorCento, '5 de 49 passa de 10%: nao tira nenhum');
  assert.equal(outra(49).tirar.length, 0);
  assert.equal(outra(49, 0).situacao, SITUACOES.nadaATirar);
});

test('2a/2e: a rotina na primeira noite tira so ate o A, com o motivo proprio e sem marca da equipe', async () => {
  const banco = lojaCom({ produtos: catalogo(30), opcaoDaLoja: opcao({ saemAoSalvar: 2 }) });
  const resultado = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  assert.equal(resultado.situacao, SITUACOES.tetoDaPrimeiraNoite);
  assert.equal(resultado.encontrados, 3, 'm28, m01 e m03 (7 dias); m04, m09 e o sem data ficam');
  assert.equal(resultado.tirados, 2);
  assert.equal(resultado.restantes, 1);
  assert.equal(resultado.aVenda, 36);
  for (const id of ['m28', 'm01']) {
    const produto = banco.produto(id);
    assert.equal(produto.isActive, false);
    assert.deepEqual(produto.offReasons, ['fora_do_erp', MOTIVO_DO_PRAZO]);
    assert.deepEqual(produto.offReasonsSince[MOTIVO_DO_PRAZO], { servidor: true });
    assert.equal(produto.offReasonsSince.fora_do_erp.toMillis(), catalogo()[id].offReasonsSince.fora_do_erp.toMillis(), 'a data da marca fica');
    assert.equal(produto.retiradoPelaEquipe, undefined, 'nao e desligamento manual');
  }
  assert.equal(banco.produto('m03').isActive, true, 'passou do teto: fica para a noite seguinte');
  assert.equal(banco.produto('m04').isActive, true);
  assert.equal(banco.produto('semData').isActive, true);
  const noite = banco.loja()[CAMPO_DA_NOITE];
  assert.deepEqual(noite, {
    noite: '2026-12-10', em: { servidor: true }, salvoEm: opcao().salvoEm, situacao: SITUACOES.tetoDaPrimeiraNoite,
    encontrados: 3, tirados: 2, restantes: 1, aVenda: 36,
  });

  // Noite seguinte, mesmo salvoEm: nao e mais a primeira. Saem o m03 e o m04 (7 dias em 11/12): 2 de 34 a venda.
  completoDaNoiteSeguinte(banco);
  const seguinte = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: new Date(AGORA_MS + DIA) });
  assert.equal(seguinte.primeiraNoite, false);
  assert.equal(seguinte.situacao, SITUACOES.tirou);
  assert.equal(seguinte.tirados, 2);
  assert.equal(banco.produto('m03').isActive, false);
  assert.equal(banco.produto('m04').isActive, false);
  assert.equal(banco.produto('m09').isActive, true);
});

test('2e: noite comum com mais de 10% dos a venda para sair nao tira nenhum', async () => {
  const banco = lojaCom({ produtos: catalogo(), noite: { salvoEm: opcao().salvoEm } });
  const resultado = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  assert.equal(resultado.situacao, SITUACOES.acimaDe10PorCento, '3 de 10 a venda');
  assert.equal(resultado.tirados, 0);
  assert.equal(resultado.restantes, 3);
  for (const id of ['m28', 'm01', 'm03']) assert.equal(banco.produto(id).isActive, true);
});

test('2d: sem carga completa aceita nas ultimas 24 h (ou com ciclo aberto) nao tira e a proxima noite segue sendo a primeira', async () => {
  for (const [logs, status, situacao] of [
    [[completo(30, 5000), completo(54, 5000)], { cycleStage: null }, SITUACOES.semCargaCompleta],
    [[completo(3, 4000), completo(27, 5000)], { cycleStage: null }, SITUACOES.semCargaCompleta],
    [[completo(3, 5000), completo(27, 5000)], { cycleStage: 'enviando', lastSeenAt: carimbo(new Date(AGORA_MS - 60000).toISOString()) }, SITUACOES.cargaEmAndamento],
  ]) {
    const banco = lojaCom({ produtos: catalogo(), logs, status, noite: { salvoEm: 'antigo' } });
    // eslint-disable-next-line no-await-in-loop
    const resultado = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
    assert.equal(resultado.situacao, situacao);
    assert.equal(resultado.tirados, 0);
    assert.equal(banco.loja()[CAMPO_DA_NOITE].salvoEm, 'antigo', 'guarda o salvoEm da ultima noite que rodou');
    assert.ok(Object.keys(catalogo()).every((id) => banco.produto(id).isActive === catalogo()[id].isActive));
  }
});

test('1b/3c: loja sem a opcao ou com ela desligada nao tem nada lido nem gravado; desligar nao religa ninguem', async () => {
  const sem = lojaCom({ produtos: catalogo(), opcaoDaLoja: null });
  assert.deepEqual(await tirarSemAtualizacaoDaLoja({ db: sem.db, FieldValue, lojaId: 'zg', agora: AGORA }), { situacao: 'desligada', tirados: 0 });
  assert.equal(sem.loja()[CAMPO_DA_NOITE], undefined);
  const tirado = marcado('2026-11-01T05:00:00Z', { isActive: false, offReasons: ['fora_do_erp', MOTIVO_DO_PRAZO] });
  const desligada = lojaCom({ produtos: { ...catalogo(), tirado }, opcaoDaLoja: opcao({ ligado: false }) });
  assert.equal((await tirarSemAtualizacaoDaLoja({ db: desligada.db, FieldValue, lojaId: 'zg', agora: AGORA })).situacao, 'desligada');
  assert.equal(desligada.produto('tirado').isActive, false, 'fica como esta');
  assert.equal(desligada.produto('m28').isActive, true);
});

test('2a/3a: produto que o integrador ou o lojista mudou entre a consulta e a gravacao fica', async () => {
  const banco = lojaCom({ produtos: catalogo(), opcaoDaLoja: opcao({ saemAoSalvar: 10 }) });
  const original = banco.db.runTransaction;
  let primeira = true;
  banco.db.runTransaction = (corpo) => original(async (transacao) => corpo({
    ...transacao,
    get: async (alvo) => {
      if (primeira && alvo.path.endsWith('/m28')) {
        primeira = false;
        // O ERP mandou o produto: a nuvem tirou a marca (offReasonsWrite troca a lista inteira).
        const produto = banco.docs.get(alvo.path);
        produto.offReasons = [];
        produto.offReasonsSince = {};
      }
      return transacao.get(alvo);
    },
  }));
  const resultado = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  assert.equal(resultado.tirados, 2);
  assert.equal(banco.produto('m28').isActive, true);
  assert.deepEqual(banco.produto('m28').offReasons, []);
});

test('3a: depois da volta pela carga (motivos trocados pela nuvem e isActive das regras) a tarefa nao tira de novo ate a marca voltar', async () => {
  const banco = lojaCom({ produtos: catalogo(), opcaoDaLoja: opcao({ saemAoSalvar: 10 }) });
  await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  assert.equal(banco.produto('m28').isActive, false);
  // A volta como a nuvem grava (mobile_old_web_platform off-reasons.ts offReasonsWrite): o integrador
  // manda o produto sem fora_do_erp; a lista inteira e trocada e o isActive vem das regras da carga.
  Object.assign(banco.produto('m28'), { isActive: true, offReasons: undefined, offReasonsSince: undefined });
  completoDaNoiteSeguinte(banco);
  const seguinte = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: new Date(AGORA_MS + DIA) });
  assert.equal(banco.produto('m28').isActive, true);
  assert.equal(seguinte.encontrados, 1, 'so o m04, que fez 7 dias');
});

test('2c/3a: o lojista que religa a mao um produto tirado pela tarefa e respeitado', async () => {
  const banco = lojaCom({ produtos: catalogo(30), opcaoDaLoja: opcao({ saemAoSalvar: 10 }) });
  await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  banco.produto('m28').isActive = true; // Religar do Gerenciador Web: so isActive
  completoDaNoiteSeguinte(banco);
  const seguinte = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: new Date(AGORA_MS + DIA) });
  assert.equal(seguinte.situacao, SITUACOES.tirou, 'rodou');
  assert.equal(banco.produto('m28').isActive, true);
});

test('index.js: tirarSemAtualizacaoDoErpNightly as 04:45 de Sao Paulo, so nas lojas com a opcao ligada', () => {
  const index = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const inicio = index.indexOf('exports.tirarSemAtualizacaoDoErpNightly = onSchedule(');
  assert.ok(inicio > 0);
  const bloco = index.slice(inicio, index.indexOf('\n);\n', inicio));
  assert.match(bloco, /schedule: '45 4 \* \* \*'/);
  assert.match(bloco, /timeZone: 'America\/Sao_Paulo'/);
  assert.match(bloco, /retryCount: 0/);
  assert.match(bloco, /\.where\(`\$\{CAMPO_DA_OPCAO_SEM_ATUALIZACAO\}\.ligado`, '==', true\)/);
  assert.match(bloco, /tirarSemAtualizacaoDaLoja\(/);
  const horarios = [...index.matchAll(/schedule: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(horarios.filter((h) => h === '45 4 * * *').length, 1, 'nenhuma outra rotina as 04:45');
});

test('Cola 145 3a: cada produto tirado ganha a linha do historico, com o autor e o texto aprovados', async () => {
  const banco = lojaCom({ produtos: catalogo(), opcaoDaLoja: opcao({ saemAoSalvar: 2 }) });
  await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  const acoes = banco.acoes();
  assert.equal(acoes.length, 2, 'uma linha por produto tirado (m28 e m01), nenhuma para quem ficou');
  const doM28 = acoes.find((acao) => acao.alvo.id === 'm28');
  assert.deepEqual(doM28, {
    em: { servidor: true },
    quem: 'Rotina da madrugada',
    tela: 'produtos',
    acao: 'produto.editar',
    alvo: { tipo: 'produto', id: 'm28', rotulo: 'Produto' },
    antes: { isActive: true },
    depois: { isActive: false },
    motivo: 'Ficou indisponível: 12 dias sem receber atualizações do ERP (desde 28/11)',
    origem: 'tirarSemAtualizacaoDoErpNightly',
    origemDaAcao: { tipo: 'rotina', tela: 'tirarSemAtualizacaoDoErpNightly', caminho: [], rota: null },
  });
  assert.equal(acoes.find((acao) => acao.alvo.id === 'm01').motivo, 'Ficou indisponível: 9 dias sem receber atualizações do ERP (desde 01/12)');
});

test('Cola 145 3a: produto que nao sai (mudou entre a consulta e a gravacao) nao ganha linha', async () => {
  const banco = lojaCom({ produtos: catalogo(), opcaoDaLoja: opcao({ saemAoSalvar: 10 }), noite: undefined });
  banco.produto('m28').isActive = false;
  banco.produto('m28').offReasons = ['fora_do_erp'];
  const resultado = await tirarSemAtualizacaoDaLoja({ db: banco.db, FieldValue, lojaId: 'zg', agora: AGORA });
  assert.equal(resultado.tirados, banco.acoes().length);
  assert.ok(banco.acoes().every((acao) => acao.alvo.id !== 'm28'));
});
