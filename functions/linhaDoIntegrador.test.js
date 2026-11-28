const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ESTADOS, limitesDoMes, mesDe, pintar, pinturasDaPassada, pinturasDosLogs, porMes, registrarLinhaDaLoja, substituir,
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

test('Cola 102: sem arquivo do Linear = integrador lendo e nenhuma carga ha mais de 12 h, desde a ultima carga', () => {
  const status = { lastSeenAt: new Date(AGORA - MIN), lastReadFinishedAt: new Date(AGORA - 2 * MIN), readClockOn: true };
  const base = { agora: AGORA, inicio: AGORA - 5 * MIN, comeco: AGORA - 20 * 24 * H, status };
  // Noite comum (10 h 30 sem arquivo): normal.
  assert.equal(pinturasDaPassada({ ...base, ultimaCargaEm: AGORA - 10.5 * H }).estado, 'normal');
  const semArquivo = pinturasDaPassada({ ...base, ultimaCargaEm: AGORA - 3 * 24 * H });
  assert.equal(semArquivo.estado, 'sem_arquivo');
  assert.deepEqual(semArquivo.pinturas[0], { estado: 'sem_arquivo', de: AGORA - 3 * 24 * H, ate: AGORA });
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
    [`${L}/IntegrationLogs/c2`]: { startedAt: new Date(AGORA - 2 * H), receivedAt: new Date(AGORA - 2 * H + MIN) },
    'estabelecimentos/loja-velha/IntegrationStatus/current': { lastSeenAt: new Date(AGORA - 40 * 24 * H) },
  });
  const quando = (ms) => new Date(ms);
  const antes = banco.docs.size;
  const primeira = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: AGORA, quando });
  assert.deepEqual(primeira, { estado: 'normal', meses: ['2026-11'] });
  const mes = banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`);
  // 28 h entre as leituras: sem trecho; da ultima leitura ate agora: normal.
  assert.deepEqual(mes.segmentos.map((s) => [s.estado, s.de.toISOString(), s.ate.toISOString()]), [
    ['normal', new Date(AGORA - 2 * H).toISOString(), new Date(AGORA).toISOString()],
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
    // 16/11 12:00 a 13:30: normal pela regra (8 h entre leituras); o provado parado passa por cima do resto.
    ['normal', '11-16T12:00', '11-16T13:30'],
    ['parado', '11-16T13:30', '11-18T14:17'],
    // Provado sem arquivo; 16/11 20:00 a 28/11 14:30 nao tem leitura com ate 12 h fora dele: sem trecho.
    ['sem_arquivo', '11-21T23:36', '11-28T14:26'],
    // 14:30 a 19:40 (5 h 10) e 19:40 ao fim: normal; depois do FIM, o que a passada ja tinha gravado.
    ['normal', '11-28T14:30', '11-28T20:00'],
  ]);
  const controle = banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle.preenchidoPelosLogs.versao, 2);
  assert.equal(controle.preenchidoPelosLogs.ate.getTime(), FIM);
  assert.equal(controle.trechosProvados.length, 2);
  // A passada seguinte nao refaz de novo.
  const leituras = banco.leituras;
  await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: agora + 5 * MIN, quando });
  assert.deepEqual(banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`).segmentos.slice(0, 3).map((s) => s.estado), ['normal', 'parado', 'sem_arquivo']);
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
