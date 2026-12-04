// Cola do Thay B57-77, item 9: o app registra cada abertura (cliente, loja, versao, plataforma,
// aparelho, data e hora) pela rota POST /api/app/aberturas; o Core soma o total por loja, por cliente
// e os aparelhos iPhone e Android distintos (GET /api/admin/aberturas e /api/admin/aberturas/:loja).
// Antes nao havia registro de abertura: as rotas respondiam 404.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AberturasDoApp, MAXIMO_POR_ENVIO } from '../src/application/app/AberturasDoApp.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

const AGORA = new Date('2026-12-04T15:00:00Z').getTime();
const FieldValue = { increment: (operand) => ({ methodName: 'FieldValue.increment', operand }) };
const CLIENTE = { uid: 'cliente-1', firebase: { sign_in_provider: 'password' } };
const ANONIMO = { uid: 'anon-1', firebase: { sign_in_provider: 'anonymous' } };

function minutosAtras(minutos) {
  return new Date(AGORA - minutos * 60 * 1000).toISOString();
}

function montar() {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/loja-a': { name: 'Loja A' },
    'estabelecimentos/loja-b': { name: 'Loja B' },
  });
  return { banco, aberturas: new AberturasDoApp({ firestore: banco, FieldValue, clock: () => AGORA }) };
}

function corpo(mudancas = {}) {
  return {
    lojaId: 'loja-a',
    versao: '1.0.40',
    plataforma: 'android',
    aparelho: { id: 'aparelho-1', modelo: 'SM-A325M' },
    aberturas: [minutosAtras(10)],
    ...mudancas,
  };
}

test('grava a abertura com cliente, loja, versao, plataforma, aparelho e hora, e soma o total da loja', async () => {
  const { banco, aberturas } = montar();
  const resposta = await aberturas.registrar({ auth: CLIENTE, corpo: corpo() });
  assert.deepEqual(resposta, { recebidas: 1, repetidas: 0, foraDoPrazo: 0 });

  const ms = AGORA - 10 * 60 * 1000;
  const registro = banco.dados(`AberturasDoApp/loja-a/Registros/aparelho-1_${ms}`);
  assert.equal(registro.lojaId, 'loja-a');
  assert.equal(registro.uid, 'cliente-1');
  assert.equal(registro.anonimo, false);
  assert.equal(registro.versao, '1.0.40');
  assert.equal(registro.plataforma, 'android');
  assert.equal(registro.aparelhoId, 'aparelho-1');
  assert.equal(registro.modelo, 'SM-A325M');
  assert.equal(registro.em.toISOString(), minutosAtras(10));

  const total = await aberturas.totais();
  assert.deepEqual(total.lojas, [{
    lojaId: 'loja-a', aberturas: 1, clientes: 1, aparelhos: { android: 1, ios: 0 }, ultimaAbertura: minutosAtras(10),
  }]);
});

test('o mesmo aparelho e o mesmo cliente contam uma vez; as aberturas somam', async () => {
  const { aberturas } = montar();
  await aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aberturas: [minutosAtras(30), minutosAtras(20)] }) });
  await aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aberturas: [minutosAtras(5)] }) });
  // Outro aparelho, iPhone, do mesmo cliente.
  await aberturas.registrar({ auth: CLIENTE, corpo: corpo({ plataforma: 'ios', aparelho: { id: 'iphone-1' }, aberturas: [minutosAtras(4)] }) });
  const loja = await aberturas.daLoja('loja-a');
  assert.equal(loja.aberturas, 4);
  assert.equal(loja.clientes, 1);
  assert.deepEqual(loja.aparelhos, { android: 1, ios: 1 });
  assert.equal(loja.porCliente.length, 1);
  assert.equal(loja.porCliente[0].uid, 'cliente-1');
  assert.equal(loja.porCliente[0].aberturas, 4);
  assert.equal(loja.porCliente[0].ultimaPlataforma, 'ios');
});

test('reenvio da fila do aparelho (mesma hora, mesmo aparelho) nao conta duas vezes', async () => {
  const { aberturas } = montar();
  const envio = corpo({ aberturas: [minutosAtras(3), minutosAtras(2)] });
  await aberturas.registrar({ auth: CLIENTE, corpo: envio });
  const segunda = await aberturas.registrar({ auth: CLIENTE, corpo: { ...envio, aberturas: [minutosAtras(3), minutosAtras(2), minutosAtras(1)] } });
  assert.deepEqual(segunda, { recebidas: 1, repetidas: 2, foraDoPrazo: 0 });
  assert.equal((await aberturas.daLoja('loja-a')).aberturas, 3);
});

test('a conta anonima conta a abertura e o aparelho, mas nao como cliente', async () => {
  const { aberturas } = montar();
  await aberturas.registrar({ auth: ANONIMO, corpo: corpo() });
  const loja = await aberturas.daLoja('loja-a');
  assert.equal(loja.aberturas, 1);
  assert.equal(loja.clientes, 0);
  assert.deepEqual(loja.aparelhos, { android: 1, ios: 0 });
  assert.deepEqual(loja.porCliente, []);
});

test('cada loja tem o seu total; o total geral soma as lojas', async () => {
  const { aberturas } = montar();
  await aberturas.registrar({ auth: CLIENTE, corpo: corpo() });
  await aberturas.registrar({ auth: CLIENTE, corpo: corpo({ lojaId: 'loja-b', plataforma: 'ios', aparelho: { id: 'iphone-9' }, aberturas: [minutosAtras(1), minutosAtras(2)] }) });
  const { lojas, total } = await aberturas.totais();
  assert.deepEqual(lojas.map((loja) => [loja.lojaId, loja.aberturas]), [['loja-b', 2], ['loja-a', 1]]);
  assert.deepEqual(total, { aberturas: 3, clientes: 2, aparelhos: { android: 1, ios: 1 } });
});

test('hora fora do prazo (mais de 30 dias ou no futuro) fica de fora; loja que nao existe e corpo invalido sao recusados', async () => {
  const { aberturas } = montar();
  const velha = new Date(AGORA - 31 * 24 * 60 * 60 * 1000).toISOString();
  const futura = new Date(AGORA + 60 * 60 * 1000).toISOString();
  assert.deepEqual(
    await aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aberturas: [velha, futura, 'x'] }) }),
    { recebidas: 0, repetidas: 0, foraDoPrazo: 3 },
  );
  await assert.rejects(aberturas.registrar({ auth: CLIENTE, corpo: corpo({ lojaId: 'nao-existe' }) }), { statusCode: 404 });
  await assert.rejects(aberturas.registrar({ auth: CLIENTE, corpo: corpo({ plataforma: 'web' }) }), { statusCode: 400 });
  await assert.rejects(aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aparelho: {} }) }), { statusCode: 400 });
  await assert.rejects(aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aberturas: [] }) }), { statusCode: 400 });
  await assert.rejects(
    aberturas.registrar({ auth: CLIENTE, corpo: corpo({ aberturas: Array.from({ length: MAXIMO_POR_ENVIO + 1 }, (_, i) => minutosAtras(i)) }) }),
    { statusCode: 400 },
  );
});

test('rotas: POST /api/app/aberturas pede login; com login grava; GET /api/admin/aberturas devolve o total', async () => {
  const { default: express } = await import('express');
  const { createApp } = await import('../src/app.js');
  const { createAppUsuarioRoutes } = await import('../src/http/routes/appUsuarioRoutes.js');
  const { createAdminRoutes } = await import('../src/http/routes/adminRoutes.js');
  const { errorHandler } = await import('../src/http/middlewares/errorHandler.js');
  const { aberturas } = montar();

  // Sem login: 401, pelo app inteiro.
  const appInteiro = createApp({
    maisVendidosDaLoja: { listar: async () => ({}) }, aberturasDoApp: aberturas,
    verificarAppCheck: async () => {}, adminAuditMiddleware: (_q, _r, next) => next(),
  });
  const servidor1 = await new Promise((resolve) => { const s = appInteiro.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const sem = await fetch(`http://127.0.0.1:${servidor1.address().port}/api/app/aberturas`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo()),
    });
    assert.equal(sem.status, 401);
  } finally {
    servidor1.close();
  }

  // Com login (o token ja conferido): grava e o Admin le.
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.auth = CLIENTE; next(); });
  app.use('/api/app', createAppUsuarioRoutes({ maisVendidosDaLoja: null, aberturasDoApp: aberturas }));
  app.use('/api/admin', createAdminRoutes({ aberturasDoApp: aberturas }));
  app.use(errorHandler);
  const servidor2 = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${servidor2.address().port}`;
  try {
    const ok = await fetch(`${base}/api/app/aberturas`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo()),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).data, { recebidas: 1, repetidas: 0, foraDoPrazo: 0 });
    const totais = await (await fetch(`${base}/api/admin/aberturas`)).json();
    assert.deepEqual(totais.data.total, { aberturas: 1, clientes: 1, aparelhos: { android: 1, ios: 0 } });
    const daLoja = await (await fetch(`${base}/api/admin/aberturas/loja-a`)).json();
    assert.equal(daLoja.data.porCliente[0].aberturas, 1);
  } finally {
    servidor2.close();
  }
});
