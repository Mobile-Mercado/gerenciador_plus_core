const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ESTADOS, limitesDoMes, mesDe, pintar, pinturasDaPassada, pinturasDosLogs, porMes, registrarLinhaDaLoja, substituir,
  alertaSemArquivoEm, horaDoArquivo, semArquivoPelosArquivos,
} = require('./linhaDoIntegrador');

// Cola 102, itens 4 a 6: linha do tempo do mes do integrador, guardada pela funcao agendada
// registrarLinhaDoIntegrador. Dados de exemplo. Falham com o codigo de antes: linhaDoIntegrador.js e a
// funcao nao existiam.

const MIN = 60 * 1000;
const H = 60 * MIN;
const t = (iso) => Date.parse(iso);
const AGORA = t('2026-11-28T15:00:00Z'); // 12:00 em Sao Paulo

test('Cola 102: pintar respeita a prioridade (parado > sem arquivo > normal) e junta trechos iguais', () => {
  let s = pintar([], 0, 10, ESTADOS.NORMAL);
  s = pintar(s, 3, 6, ESTADOS.PARADO);
  assert.deepEqual(s, [
    { estado: 'normal', de: 0, ate: 3 }, { estado: 'parado', de: 3, ate: 6 }, { estado: 'normal', de: 6, ate: 10 },
  ]);
  // Sem arquivo nao pinta por cima do parado, so do normal.
  s = pintar(s, 2, 8, ESTADOS.SEM_ARQUIVO);
  assert.deepEqual(s, [
    { estado: 'normal', de: 0, ate: 2 }, { estado: 'sem_arquivo', de: 2, ate: 3 }, { estado: 'parado', de: 3, ate: 6 },
    { estado: 'sem_arquivo', de: 6, ate: 8 }, { estado: 'normal', de: 8, ate: 10 },
  ]);
  // Normal so preenche o que falta; repetir a mesma pintura nao muda nada.
  assert.deepEqual(pintar(s, 0, 12, ESTADOS.NORMAL), [...s.slice(0, 4), { estado: 'normal', de: 8, ate: 12 }]);
  assert.deepEqual(pintar(s, 3, 6, ESTADOS.PARADO), s);
});

test('Cola 102: mes de Sao Paulo e corte das pinturas na virada do mes', () => {
  assert.equal(mesDe(t('2026-12-01T02:59:59Z')), '2026-11');
  assert.equal(mesDe(t('2026-12-01T03:00:00Z')), '2026-12');
  assert.deepEqual(limitesDoMes('2026-11'), { de: t('2026-11-01T03:00:00Z'), ate: t('2026-12-01T03:00:00Z') });
  assert.deepEqual(porMes([{ estado: 'parado', de: t('2026-11-30T20:00:00Z'), ate: t('2026-12-01T05:00:00Z') }]), {
    '2026-11': [{ estado: 'parado', de: t('2026-11-30T20:00:00Z'), ate: t('2026-12-01T03:00:00Z') }],
    '2026-12': [{ estado: 'parado', de: t('2026-12-01T03:00:00Z'), ate: t('2026-12-01T05:00:00Z') }],
  });
});

test('Cola 102: integrador parado = sem sinal ha mais de 10 min, relogio desligado ou leitura parada ha mais de 15 min', () => {
  const base = { agora: AGORA, inicio: AGORA - 5 * MIN, comeco: AGORA - 10 * 24 * H, ultimaCargaEm: AGORA - H };
  const normal = { lastSeenAt: new Date(AGORA - 2 * MIN), lastReadFinishedAt: new Date(AGORA - 4 * MIN), readClockOn: true };
  assert.equal(pinturasDaPassada({ ...base, status: normal }).estado, 'normal');
  // Sem sinal: vermelho desde o ultimo sinal.
  const semSinal = pinturasDaPassada({ ...base, status: { ...normal, lastSeenAt: new Date(AGORA - 3 * H) } });
  assert.equal(semSinal.estado, 'parado');
  assert.deepEqual(semSinal.pinturas, [{ estado: 'parado', de: AGORA - 3 * H, ate: AGORA }]);
  // 9 min sem sinal ainda e normal.
  assert.equal(pinturasDaPassada({ ...base, status: { ...normal, lastSeenAt: new Date(AGORA - 9 * MIN) } }).estado, 'normal');
  // Relogio desligado: vermelho desde a passada anterior.
  const desligado = pinturasDaPassada({ ...base, status: { ...normal, readClockOn: false } });
  assert.deepEqual(desligado.pinturas, [{ estado: 'parado', de: AGORA - 5 * MIN, ate: AGORA }]);
  // Sinal chegando, mas sem leitura ha 40 min: vermelho desde a ultima leitura.
  const semLeitura = pinturasDaPassada({ ...base, status: { ...normal, lastReadFinishedAt: new Date(AGORA - 40 * MIN) } });
  assert.deepEqual(semLeitura.pinturas, [{ estado: 'parado', de: AGORA - 40 * MIN, ate: AGORA }]);
  // Nunca antes do comeco do registro.
  const antigo = pinturasDaPassada({ ...base, comeco: AGORA - H, status: { ...normal, lastSeenAt: new Date(AGORA - 30 * H) } });
  assert.deepEqual(antigo.pinturas, [{ estado: 'parado', de: AGORA - H, ate: AGORA }]);
});

// Cola 104, itens 1 e 6: "sem arquivo" quando somam 2 h sem arquivo do Linear, contando so de 07:00 a
// 21:00 de Sao Paulo, desde a hora do ultimo arquivo. Cada teste falha com o codigo de antes (12 h corridas).
const sp = (diaHora) => t(`${diaHora}:00-03:00`); // hora de Sao Paulo
const LENDO = (agora) => ({ lastSeenAt: new Date(agora - MIN), lastReadFinishedAt: new Date(agora - 2 * MIN), readClockOn: true });
const passadaEm = (agora, ultimo) => pinturasDaPassada({ agora, inicio: agora - 5 * MIN, comeco: agora - 20 * 24 * H, status: LENDO(agora), ultimaCargaEm: ultimo });

test('Cola 104: a parada as 13:42 de 28/11 vira alerta as 15:42, com o amarelo desde 13:42', () => {
  const ultimo = sp('2026-11-28T13:42');
  assert.equal(passadaEm(sp('2026-11-28T15:41'), ultimo).estado, 'normal');
  const alerta = passadaEm(sp('2026-11-28T15:42'), ultimo);
  assert.equal(alerta.estado, 'sem_arquivo');
  assert.deepEqual(alerta.pinturas[0], { estado: 'sem_arquivo', de: ultimo, ate: sp('2026-11-28T15:42') });
});

test('Cola 104: uma parada as 22:00 vira alerta as 09:00 do dia seguinte', () => {
  const ultimo = sp('2026-11-27T22:00');
  assert.equal(passadaEm(sp('2026-11-28T08:59'), ultimo).estado, 'normal');
  const alerta = passadaEm(sp('2026-11-28T09:00'), ultimo);
  assert.equal(alerta.estado, 'sem_arquivo');
  assert.equal(alerta.pinturas[0].de, ultimo);
  // A noite nao conta: 20:00 vira alerta as 08:00 (1 h antes das 21:00 e 1 h depois das 07:00).
  assert.equal(passadaEm(sp('2026-11-28T08:00'), sp('2026-11-27T20:00')).estado, 'sem_arquivo');
  assert.equal(passadaEm(sp('2026-11-28T07:59'), sp('2026-11-27T20:00')).estado, 'normal');
});

test('Cola 104: uma pausa de 1h15 a partir das 07:00 nao vira alerta', () => {
  // Ultimo arquivo as 07:00, o seguinte as 08:15: nas passadas ate 08:15 fica normal.
  assert.equal(passadaEm(sp('2026-11-28T08:15'), sp('2026-11-28T07:00')).estado, 'normal');
  // O alerta seria so as 09:00.
  assert.equal(alertaSemArquivoEm(sp('2026-11-28T07:00')), sp('2026-11-28T09:00'));
  // Pelos arquivos (regravacao): 07:00 e 08:15 seguidos nao pintam amarelo.
  const arquivo = (diaHora) => ({ fileName: `PARCIAL${diaHora.slice(8, 10)}${diaHora.slice(5, 7)}${diaHora.slice(0, 4)}${diaHora.slice(11, 13)}${diaHora.slice(14, 16)}00.txt`, receivedAt: new Date(sp(diaHora) + 2 * MIN) });
  assert.deepEqual(semArquivoPelosArquivos([arquivo('2026-11-28T07:00'), arquivo('2026-11-28T08:15')], sp('2026-11-28T08:20')).pinturas, []);
  // A hora do arquivo e a do nome (Sao Paulo), nunca depois da chegada.
  assert.equal(horaDoArquivo(arquivo('2026-11-28T13:42')), sp('2026-11-28T13:42'));
  assert.equal(horaDoArquivo({ receivedAt: new Date(sp('2026-11-28T13:43')) }), sp('2026-11-28T13:43'));
  assert.equal(horaDoArquivo({ fileName: 'X29112026134200.txt', receivedAt: new Date(sp('2026-11-28T13:43')) }), sp('2026-11-28T13:43'));
});

test('Cola 102 (continuacao, item 1): preenchimento pelas cargas = normal entre leituras com ate 12 h; lacuna maior fica sem trecho', () => {
  const lida = (iso) => ({ startedAt: new Date(t(iso)), receivedAt: new Date(t(iso) + MIN) });
  const cargas = [
    lida('2026-11-16T10:03:00Z'),
    lida('2026-11-16T20:30:00Z'), // 10 h 27 depois: normal (noite comum)
    lida('2026-11-18T14:00:00Z'), // 41 h 30 depois: sem trecho (nao da para saber se foi parado ou sem arquivo)
    lida('2026-11-18T14:08:00Z'),
  ];
  const { comeco, pinturas, cargas: total } = pinturasDosLogs(cargas, t('2026-11-18T20:00:00Z'));
  assert.equal(comeco, t('2026-11-16T10:03:00Z'));
  assert.equal(total, 4);
  let s = [];
  for (const p of pinturas) s = pintar(s, p.de, p.ate, p.estado);
  assert.deepEqual(s, [
    { estado: 'normal', de: t('2026-11-16T10:03:00Z'), ate: t('2026-11-16T20:30:00Z') },
    { estado: 'normal', de: t('2026-11-18T14:00:00Z'), ate: t('2026-11-18T20:00:00Z') },
  ]);
  // Nunca pinta parado nem sem arquivo pelas cargas.
  assert.ok(pinturas.every((p) => p.estado === 'normal'));
  assert.deepEqual(pinturasDosLogs([], AGORA), { comeco: null, pinturas: [], cargas: 0 });
});

test('Cola 102 (continuacao, item 2): trecho provado pinta por cima de qualquer estado', () => {
  const s = [{ estado: 'normal', de: 0, ate: 10 }, { estado: 'parado', de: 10, ate: 20 }];
  assert.deepEqual(substituir(s, 5, 15, 'sem_arquivo'), [
    { estado: 'normal', de: 0, ate: 5 }, { estado: 'sem_arquivo', de: 5, ate: 15 }, { estado: 'parado', de: 15, ate: 20 },
  ]);
});

test('Cola 102: primeira passada grava a linha por mes, sem apagar nada, e a loja sem sinal ha 30 dias nao entra', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-1';
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: { lastSeenAt: new Date(AGORA - MIN), lastReadFinishedAt: new Date(AGORA - 2 * MIN), readClockOn: true },
    [`${L}/IntegrationLogs/c1`]: { startedAt: new Date(AGORA - 30 * H), receivedAt: new Date(AGORA - 30 * H + MIN) },
    [`${L}/IntegrationLogs/c2`]: { startedAt: new Date(AGORA - 90 * MIN), receivedAt: new Date(AGORA - 90 * MIN + MIN) },
    'estabelecimentos/loja-velha/IntegrationStatus/current': { lastSeenAt: new Date(AGORA - 40 * 24 * H) },
  });
  const quando = (ms) => new Date(ms);
  const antes = banco.docs.size;
  const primeira = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: AGORA, quando });
  assert.deepEqual(primeira, { estado: 'normal', meses: ['2026-11'] });
  const mes = banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`);
  // 28 h entre as leituras: sem trecho; da ultima leitura ate agora: normal.
  assert.deepEqual(mes.segmentos.map((s) => [s.estado, s.de.toISOString(), s.ate.toISOString()]), [
    ['normal', new Date(AGORA - 90 * MIN).toISOString(), new Date(AGORA).toISOString()],
  ]);
  const controle = banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle.estadoAgora, 'normal');
  assert.deepEqual([controle.preenchidoPelosLogs.cargas, controle.preenchidoPelosLogs.versao], [2, 2]);
  // Passada seguinte, sem sinal ha 12 min: parado desde o ultimo sinal.
  const depois = AGORA + 11 * MIN;
  const segunda = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: depois, quando });
  assert.equal(segunda.estado, 'parado');
  const fim = banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`).segmentos.at(-1);
  assert.deepEqual([fim.estado, fim.de.toISOString(), fim.ate.toISOString()], ['parado', new Date(AGORA - MIN).toISOString(), new Date(depois).toISOString()]);
  // Nada foi apagado: so documentos novos (o mes e o controle).
  assert.equal(banco.docs.size, antes + 2);
  assert.deepEqual(await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-velha', agora: AGORA, quando }), { pulada: 'integrador_antigo' });
  assert.deepEqual(await registrarLinhaDaLoja({ db: banco, lojaId: 'sem-integrador', agora: AGORA, quando }), { pulada: 'sem_sinal_de_vida' });
});

test('Cola 102 (continuacao, itens 1 e 2): loja da versao 1 e regravada so antes do fim do preenchimento, com os trechos provados por cima', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-1';
  const FIM = t('2026-11-28T19:50:00Z'); // fim do preenchimento da versao 1 (16:50 de Sao Paulo)
  const d = (iso) => new Date(t(iso));
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: { lastSeenAt: new Date(FIM + 3 * MIN), lastReadFinishedAt: new Date(FIM + 2 * MIN), readClockOn: true },
    [`${L}/IntegrationLogs/c1`]: { startedAt: d('2026-11-16T12:00:00Z'), receivedAt: d('2026-11-16T12:01:00Z') },
    [`${L}/IntegrationLogs/c2`]: { startedAt: d('2026-11-16T20:00:00Z'), receivedAt: d('2026-11-16T20:01:00Z') },
    [`${L}/IntegrationLogs/c3`]: { startedAt: d('2026-11-28T14:30:00Z'), receivedAt: d('2026-11-28T14:31:00Z') },
    [`${L}/IntegrationLogs/c4`]: { startedAt: d('2026-11-28T19:40:00Z'), receivedAt: d('2026-11-28T19:41:00Z') },
    // Gravado pela versao 1: errado antes do FIM; depois do FIM, a passada normal.
    [`${L}/LinhaDoIntegrador/2026-11`]: {
      mes: '2026-11',
      segmentos: [
        { estado: 'sem_arquivo', de: d('2026-11-16T12:00:00Z'), ate: d('2026-11-28T13:41:00Z') },
        { estado: 'parado', de: d('2026-11-28T13:41:00Z'), ate: d('2026-11-28T14:32:00Z') },
        { estado: 'normal', de: d('2026-11-28T14:32:00Z'), ate: new Date(FIM + 5 * MIN) },
      ],
    },
    [`${L}/LinhaDoIntegrador/controle`]: {
      comecouEm: d('2026-11-16T12:00:00Z'),
      ultimaPassadaEm: new Date(FIM + 5 * MIN),
      preenchidoPelosLogs: { cargas: 4, ate: new Date(FIM) },
      trechosProvados: [
        { estado: 'parado', de: d('2026-11-16T13:30:00Z'), ate: d('2026-11-18T14:17:00Z'), origem: 'Cola 87' },
        { estado: 'sem_arquivo', de: d('2026-11-21T23:36:00Z'), ate: d('2026-11-28T14:26:00Z'), origem: 'Cola 99' },
      ],
    },
  });
  const quando = (ms) => new Date(ms);
  const agora = FIM + 10 * MIN;
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora, quando });
  const segmentos = banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`).segmentos
    .map((s) => [s.estado, s.de.toISOString().slice(5, 16), s.ate.toISOString().slice(5, 16)]);
  assert.deepEqual(segmentos, [
    // 16/11 12:00 a 13:30: lido (8 h entre leituras) e, pela regra das 2 h (Cola 104), sem arquivo; o
    // provado parado passa por cima do resto.
    ['sem_arquivo', '11-16T12:00', '11-16T13:30'],
    ['parado', '11-16T13:30', '11-18T14:17'],
    // Provado sem arquivo; 16/11 20:00 a 28/11 14:30 nao tem leitura com ate 12 h fora dele: sem trecho.
    ['sem_arquivo', '11-21T23:36', '11-28T14:26'],
    // 14:30 a 19:40 (5 h 10 de dia): sem arquivo; 19:40 ao fim: normal.
    ['sem_arquivo', '11-28T14:30', '11-28T19:40'],
    ['normal', '11-28T19:40', '11-28T20:00'],
  ]);
  const controle = banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle.preenchidoPelosLogs.versao, 2);
  assert.equal(controle.preenchidoPelosLogs.ate.getTime(), FIM);
  assert.equal(controle.trechosProvados.length, 2);
  // A passada seguinte nao refaz de novo.
  const leituras = banco.leituras;
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: agora + 5 * MIN, quando });
  assert.deepEqual(banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`).segmentos.slice(0, 3).map((s) => s.estado), ['sem_arquivo', 'parado', 'sem_arquivo']);
  assert.ok(banco.leituras - leituras < 10);
});

test('Cola 102: funcao propria a cada 5 min, fora da importacao, que nao apaga nada', () => {
  const indice = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const trecho = indice.slice(indice.indexOf('exports.registrarLinhaDoIntegrador'), indice.indexOf('exports.visitasPorMesNightly'));
  assert.match(trecho, /schedule: '\*\/5 \* \* \* \*'/);
  assert.match(trecho, /registrarLinhaDaLoja\(\{ db, lojaId, agora, quando \}\)/);
  const modulo = fs.readFileSync(path.join(__dirname, 'linhaDoIntegrador.js'), 'utf8');
  assert.doesNotMatch(modulo, /\.delete\(|recursiveDelete|FieldValue\.delete/);
  // So grava na colecao da linha.
  const gravacoes = modulo.match(/\.collection\(([A-Z_]+|'[^']+')\)\.doc\([^)]*\)\.set\(|tx\.set\(/g) || [];
  assert.ok(gravacoes.length >= 2);
  assert.doesNotMatch(modulo, /IntegrationStatus'\)\.doc\('current'\)\.(set|update)|IntegrationLogs'\)[^;]*\.(set|update|add)\(/);
});

// Cola 104, itens 2, 4 e 6: novembro regravado pela regra das 2 h, uma vez, so por cima do que esta
// normal, sem sobrescrever trecho provado e sem apagar nada. Falha com o codigo de antes (nao regravava).
test('Cola 104: regravacao pela regra das 2 h nao sobrescreve trecho provado nem o sem registro', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-1';
  const d = (diaHora) => new Date(sp(diaHora));
  const agora = sp('2026-11-28T16:00');
  const arquivo = (diaHora) => ({
    fileName: `PARCIAL${diaHora.slice(8, 10)}${diaHora.slice(5, 7)}${diaHora.slice(0, 4)}${diaHora.slice(11, 13)}${diaHora.slice(14, 16)}00.txt`,
    startedAt: new Date(sp(diaHora) + MIN), receivedAt: new Date(sp(diaHora) + 2 * MIN),
  });
  const serie = (de, ate) => {
    const lista = [];
    for (let ms = sp(de); ms <= sp(ate); ms += 30 * MIN) lista.push(new Date(ms - 3 * H).toISOString().slice(0, 16));
    return lista;
  };
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: LENDO(agora),
    // 26/11: a cada 30 min de 07:00 a 10:00 e nada ate 27/11 07:00 (lacuna dentro do provado parado);
    // 27/11: 07:00 a 08:00, 12:00 a 14:00 (08:00 a 12:00 sem arquivo) e nada ate 28/11 07:30 (cai no sem
    // registro); 28/11: 07:30 a 13:30 e 13:42, e mais nada (alerta as 15:42).
    ...Object.fromEntries([
      ...serie('2026-11-26T07:00', '2026-11-26T10:00'), ...serie('2026-11-27T07:00', '2026-11-27T08:00'),
      ...serie('2026-11-27T12:00', '2026-11-27T14:00'), ...serie('2026-11-28T07:30', '2026-11-28T13:30'), '2026-11-28T13:42',
    ].map((diaHora, n) => [`${L}/IntegrationLogs/a${n}`, arquivo(diaHora)])),
    [`${L}/LinhaDoIntegrador/2026-11`]: {
      mes: '2026-11',
      segmentos: [
        { estado: 'normal', de: d('2026-11-26T08:00'), ate: d('2026-11-26T10:00') },
        { estado: 'parado', de: d('2026-11-26T10:00'), ate: d('2026-11-27T07:00') },
        { estado: 'normal', de: d('2026-11-27T07:00'), ate: d('2026-11-27T14:00') },
        // 27/11 14:00 a 28/11 08:00: sem registro (fica sem trecho).
        { estado: 'normal', de: d('2026-11-28T08:00'), ate: new Date(agora - 5 * MIN) },
      ],
    },
    [`${L}/LinhaDoIntegrador/controle`]: {
      comecouEm: d('2026-11-26T08:00'),
      ultimaPassadaEm: new Date(agora - 5 * MIN),
      preenchidoPelosLogs: { cargas: 6, ate: d('2026-11-26T09:00'), versao: 2 },
      trechosProvados: [{ estado: 'parado', de: d('2026-11-26T10:00'), ate: d('2026-11-27T07:00'), origem: 'Cola 87' }],
    },
  });
  const quando = (ms) => new Date(ms);
  const antes = banco.docs.size;
  const feito = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora, quando });
  assert.equal(feito.estado, 'sem_arquivo');
  const segmentos = () => banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`).segmentos
    .map((s) => [s.estado, new Date(s.de.getTime() - 3 * H).toISOString().slice(5, 16), new Date(s.ate.getTime() - 3 * H).toISOString().slice(5, 16)]);
  assert.deepEqual(segmentos(), [
    ['normal', '11-26T08:00', '11-26T10:00'],
    // Provado: a lacuna de 16:55 em diante nao pinta por cima.
    ['parado', '11-26T10:00', '11-27T07:00'],
    ['normal', '11-27T07:00', '11-27T08:00'],
    // 08:00 a 12:00 de 27/11 (4 h de dia): sem arquivo; depois, ate 14:00, o que ja era normal. De 14:00
    // a 28/11 08:00 fica sem trecho (sem registro), mesmo sem arquivo.
    ['sem_arquivo', '11-27T08:00', '11-27T12:00'],
    ['normal', '11-27T12:00', '11-27T14:00'],
    ['normal', '11-28T08:00', '11-28T13:42'],
    // 13:42 em diante: sem arquivo (alerta as 15:42), comecando na hora do ultimo arquivo.
    ['sem_arquivo', '11-28T13:42', '11-28T16:00'],
  ].reduce((saida, s) => {
    const ultimo = saida[saida.length - 1];
    if (ultimo && ultimo[0] === s[0] && ultimo[2] === s[1]) ultimo[2] = s[2]; else saida.push([...s]);
    return saida;
  }, []));
  const controle = banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle.semArquivoPelosLogs.regra, '2h_uteis_07_21_produto');
  assert.equal(controle.ultimoArquivoEm.getTime(), sp('2026-11-28T13:42'));
  assert.equal(controle.trechosProvados.length, 1);
  assert.equal(banco.docs.size, antes);
  // Um trecho provado pintado depois (sem arquivo por cima do parado) tambem fica em toda passada.
  controle.trechosProvados.push({ estado: 'normal', de: d('2026-11-28T14:00'), ate: d('2026-11-28T15:00'), origem: 'teste' });
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: agora + 5 * MIN, quando });
  const depois = segmentos();
  assert.deepEqual(depois.slice(-3), [
    ['sem_arquivo', '11-28T13:42', '11-28T14:00'], ['normal', '11-28T14:00', '11-28T15:00'], ['sem_arquivo', '11-28T15:00', '11-28T16:05'],
  ]);
  assert.deepEqual(depois.slice(0, 2), [['normal', '11-26T08:00', '11-26T10:00'], ['parado', '11-26T10:00', '11-27T07:00']]);
});

// Cola 110, itens 1 e 4: para dizer que o catalogo atualiza, so conta arquivo de produto (parcial ou
// completo); a promocao (REGRASPRECOS) nao conta. Caso da G&S: produto ate 01/12 16:41 e promocao ate
// 04/12 09:17 vira "sem arquivo" desde 01/12 16:41. Falha com o codigo de antes (a promocao contava:
// ultimo arquivo 04/12 09:17 e normal de 04/12 05:20 a 09:17).
const nomeDoLinear = (prefixo, diaHora) => `${prefixo}${diaHora.slice(8, 10)}${diaHora.slice(5, 7)}${diaHora.slice(0, 4)}${diaHora.slice(11, 13)}${diaHora.slice(14, 16)}00.xml`;
const cargaDoLinear = (kind, prefixo, diaHora, lidaEm = diaHora) => ({
  kind, fileName: nomeDoLinear(prefixo, diaHora), startedAt: new Date(sp(lidaEm) + MIN), receivedAt: new Date(sp(lidaEm) + MIN + 5000),
});

test('Cola 110: arquivo de produto = parcial ou completo; promocao e outros tipos nao contam', () => {
  const { ehArquivoDeProduto } = require('./linhaDoIntegrador');
  assert.equal(ehArquivoDeProduto({ kind: 'partial', fileName: 'PRODUTOSPARCIAL01122026164128.xml' }), true);
  assert.equal(ehArquivoDeProduto({ kind: 'full', fileName: 'PRODUTOS01122026020000.xml' }), true);
  assert.equal(ehArquivoDeProduto({ kind: 'promotions', fileName: 'REGRASPRECOS04122026091743.xml' }), false);
  assert.equal(ehArquivoDeProduto({ kind: 'outro', fileName: 'PRODUTOS01122026020000.xml' }), false);
  // Carga sem kind: conta, salvo o nome de promocao.
  assert.equal(ehArquivoDeProduto({ fileName: 'PRODUTOSPARCIAL01122026164128.xml' }), true);
  assert.equal(ehArquivoDeProduto({ fileName: 'REGRASPRECOS04122026091743.xml' }), false);
  // A regra das 2 h tambem: promocao depois do produto nao tira o "sem arquivo".
  const cargas = [
    cargaDoLinear('partial', 'PRODUTOSPARCIAL', '2026-12-01T16:41'),
    cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-02T11:15'),
    cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-04T09:17'),
  ];
  const ate = sp('2026-12-07T08:05');
  assert.deepEqual(semArquivoPelosArquivos(cargas, ate).pinturas.map((p) => [p.estado, p.de, p.ate]), [['sem_arquivo', sp('2026-12-01T16:41'), ate]]);
});

test('Cola 110: G&S com promocao ate 04/12 e produto so ate 01/12 16:41 vira "sem arquivo" desde 01/12 16:41; volta ao normal com arquivo de produto', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-gs';
  const d = (diaHora) => new Date(sp(diaHora));
  const agora = sp('2026-12-07T08:05');
  const promocoes = ['2026-12-02T11:15', '2026-12-02T15:16', '2026-12-02T20:16', '2026-12-03T11:16', '2026-12-03T12:16',
    '2026-12-04T04:17', '2026-12-04T08:17', '2026-12-04T09:17'];
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: LENDO(agora),
    // Produto de 01/12 lido em 02/12 11:45 (rajada); depois so promocao (mais de 20 cargas de promocao
    // nao escondem o produto).
    [`${L}/IntegrationLogs/full`]: cargaDoLinear('full', 'PRODUTOS', '2026-12-01T02:00', '2026-12-02T11:44'),
    [`${L}/IntegrationLogs/parcial1`]: cargaDoLinear('partial', 'PRODUTOSPARCIAL', '2026-12-01T08:08', '2026-12-02T11:44'),
    [`${L}/IntegrationLogs/parcial2`]: cargaDoLinear('partial', 'PRODUTOSPARCIAL', '2026-12-01T16:41', '2026-12-02T11:45'),
    ...Object.fromEntries(promocoes.map((diaHora, n) => [`${L}/IntegrationLogs/promo${n}`, cargaDoLinear('promotions', 'REGRASPRECOS', diaHora)])),
    ...Object.fromEntries(Array.from({ length: 25 }, (_, n) => [`${L}/IntegrationLogs/promoExtra${n}`, cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-04T09:17')])),
    // Gravado pela regra da Cola 104 (contava a promocao).
    [`${L}/LinhaDoIntegrador/2026-12`]: {
      mes: '2026-12',
      segmentos: [
        { estado: 'sem_arquivo', de: d('2026-12-01T00:00'), ate: d('2026-12-02T11:45') },
        { estado: 'normal', de: d('2026-12-02T11:45'), ate: d('2026-12-02T20:16') },
        { estado: 'sem_arquivo', de: d('2026-12-02T20:16'), ate: d('2026-12-03T11:16') },
        { estado: 'normal', de: d('2026-12-03T11:16'), ate: d('2026-12-03T13:13') },
        { estado: 'parado', de: d('2026-12-03T13:13'), ate: d('2026-12-04T05:20') },
        { estado: 'normal', de: d('2026-12-04T05:20'), ate: d('2026-12-04T09:17') },
        { estado: 'sem_arquivo', de: d('2026-12-04T09:17'), ate: new Date(agora - 5 * MIN) },
      ],
    },
    [`${L}/LinhaDoIntegrador/controle`]: {
      comecouEm: d('2026-11-13T16:58'),
      ultimaPassadaEm: new Date(agora - 5 * MIN),
      estadoAgora: 'sem_arquivo',
      ultimoArquivoEm: d('2026-12-04T09:17'),
      semArquivoPelosLogs: { regra: '2h_uteis_07_21', arquivos: 1281, ate: d('2026-11-28T23:25') },
      preenchidoPelosLogs: { versao: 2, cargas: 1325, ate: d('2026-11-28T16:50') },
    },
  });
  const quando = (ms) => new Date(ms);
  const antes = banco.docs.size;
  const feito = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-gs', agora, quando });
  assert.equal(feito.estado, 'sem_arquivo');
  const controle = () => banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle().ultimoArquivoEm.getTime(), sp('2026-12-01T16:41'));
  assert.equal(controle().alertaSemArquivoEm.getTime(), sp('2026-12-01T18:41'));
  assert.equal(controle().semArquivoPelosLogs.regra, '2h_uteis_07_21_produto');
  assert.equal(controle().semArquivoPelosLogs.desde.getTime(), sp('2026-11-01T00:00'));
  const segmentos = () => banco.docs.get(`${L}/LinhaDoIntegrador/2026-12`).segmentos
    .map((s) => [s.estado, new Date(s.de.getTime() - 3 * H).toISOString().slice(5, 16), new Date(s.ate.getTime() - 3 * H).toISOString().slice(5, 16)]);
  assert.deepEqual(segmentos(), [
    ['sem_arquivo', '12-01T00:00', '12-03T13:13'],
    // O parado (prioridade maior) fica.
    ['parado', '12-03T13:13', '12-04T05:20'],
    ['sem_arquivo', '12-04T05:20', '12-07T08:05'],
  ]);
  // Nada apagado: so os mesmos documentos.
  assert.equal(banco.docs.size, antes);
  // Mais uma promocao nao muda nada; um arquivo de produto volta ao normal.
  banco.docs.set(`${L}/IntegrationLogs/promoHoje`, cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-07T08:06'));
  assert.equal((await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-gs', agora: agora + 5 * MIN, quando })).estado, 'sem_arquivo');
  assert.equal(controle().ultimoArquivoEm.getTime(), sp('2026-12-01T16:41'));
  banco.docs.set(`${L}/IntegrationLogs/produtoHoje`, cargaDoLinear('partial', 'PRODUTOSPARCIAL', '2026-12-07T08:12'));
  banco.docs.set(`${L}/IntegrationStatus/current`, LENDO(agora + 10 * MIN));
  assert.equal((await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-gs', agora: agora + 10 * MIN, quando })).estado, 'normal');
  assert.equal(controle().ultimoArquivoEm.getTime(), sp('2026-12-07T08:12'));
  assert.equal(controle().alertaSemArquivoEm.getTime(), sp('2026-12-07T10:12'));
});

// Cola 117, item 2: o controle guarda a hora de CHEGADA (receivedAt) do ultimo arquivo de produto e do
// ultimo de promocao, e quando cada um atinge 2 h uteis sem arquivo novo, para a caixa de status da aba
// Integrador. A hora do nome do arquivo nao entra. Falha com o codigo de antes (os campos nao existiam).
test('Cola 117: hora de chegada do ultimo produto e da ultima promocao, com o alerta de 2 h uteis de cada um', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-c';
  const agora = sp('2026-12-04T10:00');
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: LENDO(agora),
    // Produto de 01/12 16:41 (nome) que so chegou em 02/12 11:45; promocao de 04/12 09:17 que chegou 09:18.
    [`${L}/IntegrationLogs/p1`]: cargaDoLinear('partial', 'PRODUTOSPARCIAL', '2026-12-01T16:41', '2026-12-02T11:45'),
    [`${L}/IntegrationLogs/r1`]: cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-04T09:17', '2026-12-04T09:18'),
  });
  const quando = (ms) => new Date(ms);
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-c', agora, quando });
  const controle = () => banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  const chegou = (diaHora) => sp(diaHora) + MIN + 5000; // receivedAt de cargaDoLinear
  assert.equal(controle().produtosRecebidosEm.getTime(), chegou('2026-12-02T11:45'));
  assert.equal(controle().produtosAlertaEm.getTime(), chegou('2026-12-02T13:45'));
  assert.equal(controle().promocoesRecebidasEm.getTime(), chegou('2026-12-04T09:18'));
  assert.equal(controle().promocoesAlertaEm.getTime(), chegou('2026-12-04T11:18'));
  // A barra continua pela hora do nome (Cola 110): nao muda.
  assert.equal(controle().ultimoArquivoEm.getTime(), sp('2026-12-01T16:41'));
  // Nova promocao: so a de promocoes anda; produto igual.
  banco.docs.set(`${L}/IntegrationLogs/r2`, cargaDoLinear('promotions', 'REGRASPRECOS', '2026-12-04T10:02', '2026-12-04T10:03'));
  banco.docs.set(`${L}/IntegrationStatus/current`, LENDO(agora + 5 * MIN));
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-c', agora: agora + 5 * MIN, quando });
  assert.equal(controle().promocoesRecebidasEm.getTime(), chegou('2026-12-04T10:03'));
  assert.equal(controle().produtosRecebidosEm.getTime(), chegou('2026-12-02T11:45'));
});
