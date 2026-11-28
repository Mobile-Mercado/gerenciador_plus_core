const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ESTADOS, limitesDoMes, mesDe, pintar, pinturasDaPassada, pinturasDosLogs, porMes, registrarLinhaDaLoja,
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

test('Cola 102: primeira passada preenche os 15 dias pelas cargas (arquivo esperando = parado; 12 h sem chegada = sem arquivo)', () => {
  const carga = (chegada, lida) => ({ generatedAt: new Date(chegada), startedAt: new Date(lida), receivedAt: new Date(lida + MIN) });
  const cargas = [
    carga(t('2026-11-16T10:00:00Z'), t('2026-11-16T10:03:00Z')),
    // Chegou as 16:30 e so foi lido dois dias depois: integrador parado.
    carga(t('2026-11-16T16:30:00Z'), t('2026-11-18T14:00:00Z')),
    carga(t('2026-11-18T14:05:00Z'), t('2026-11-18T14:08:00Z')),
    // Nada chega por 6 dias: sem arquivo do Linear.
    carga(t('2026-11-24T14:00:00Z'), t('2026-11-24T14:03:00Z')),
  ];
  const { comeco, pinturas } = pinturasDosLogs(cargas, AGORA);
  assert.equal(comeco, t('2026-11-16T10:00:00Z'));
  let s = [];
  for (const p of pinturas) s = pintar(s, p.de, p.ate, p.estado);
  assert.deepEqual(s, [
    { estado: 'normal', de: t('2026-11-16T10:00:00Z'), ate: t('2026-11-16T16:30:00Z') },
    { estado: 'parado', de: t('2026-11-16T16:30:00Z'), ate: t('2026-11-18T14:00:00Z') },
    // A chegada seguinte foi as 14:05: o intervalo sem chegada (16:30 ate 14:05) passa de 12 h e o que o
    // parado nao cobre fica sem arquivo.
    { estado: 'sem_arquivo', de: t('2026-11-18T14:00:00Z'), ate: t('2026-11-24T14:00:00Z') },
    { estado: 'normal', de: t('2026-11-24T14:00:00Z'), ate: AGORA },
  ]);
  assert.deepEqual(pinturasDosLogs([], AGORA), { comeco: null, pinturas: [], cargas: 0 });
});

test('Cola 102: passadas gravam a linha por mes, sem apagar nada, e a loja sem sinal ha 30 dias nao entra', async () => {
  const { FirestoreEmMemoria } = await import('../test/apoio/firestoreEmMemoria.js');
  const L = 'estabelecimentos/loja-1';
  const banco = new FirestoreEmMemoria({
    [`${L}/IntegrationStatus/current`]: { lastSeenAt: new Date(AGORA - MIN), lastReadFinishedAt: new Date(AGORA - 2 * MIN), readClockOn: true },
    [`${L}/IntegrationLogs/c1`]: { generatedAt: new Date(AGORA - 30 * H), startedAt: new Date(AGORA - 30 * H + 2 * MIN), receivedAt: new Date(AGORA - 30 * H + 3 * MIN) },
    [`${L}/IntegrationLogs/c2`]: { generatedAt: new Date(AGORA - 2 * H), startedAt: new Date(AGORA - 2 * H + 2 * MIN), receivedAt: new Date(AGORA - 2 * H + 3 * MIN) },
    'estabelecimentos/loja-velha/IntegrationStatus/current': { lastSeenAt: new Date(AGORA - 40 * 24 * H) },
  });
  const quando = (ms) => new Date(ms);
  const antes = banco.docs.size;
  const primeira = await registrarLinhaDaLoja({ db: banco, lojaId: 'loja-1', agora: AGORA, quando });
  assert.deepEqual(primeira, { estado: 'normal', meses: ['2026-11'] });
  const mes = banco.docs.get(`${L}/LinhaDoIntegrador/2026-11`);
  // 30 h atras ate 2 h atras sem chegada (28 h > 12 h): sem arquivo; depois normal.
  assert.deepEqual(mes.segmentos.map((s) => [s.estado, s.de.toISOString(), s.ate.toISOString()]), [
    ['sem_arquivo', new Date(AGORA - 30 * H).toISOString(), new Date(AGORA - 2 * H).toISOString()],
    ['normal', new Date(AGORA - 2 * H).toISOString(), new Date(AGORA).toISOString()],
  ]);
  const controle = banco.docs.get(`${L}/LinhaDoIntegrador/controle`);
  assert.equal(controle.estadoAgora, 'normal');
  assert.equal(controle.preenchidoPelosLogs.cargas, 2);
  // Passada seguinte, 5 min depois, sem sinal ha 12 min: parado desde o ultimo sinal.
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
