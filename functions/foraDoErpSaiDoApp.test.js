const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ORIGEM, tirarDoAppOsForaDoErp } = require('./foraDoErpSaiDoApp');

// Cola 127, item 1: produto "fora do ERP" sai do app so depois de 2 cargas completas seguidas sem o
// seu codigo de barras, e volta sozinho quando o codigo volta. Dados de exemplo, banco de mentira
// (sem emulador). Falham com o codigo de antes: foraDoErpSaiDoApp.js e o gatilho nao existiam, e o
// produto marcado fora_do_erp ficava no app para sempre.

const FieldValue = { serverTimestamp: () => ({ servidor: true }) };
const ms = (iso) => Date.parse(iso);
const carimbo = (iso) => ({ toMillis: () => ms(iso), iso });

// Cargas completas do Linear de exemplo (o integrador grava o registro depois de ler o arquivo).
const CARGA_1 = {
  fileName: 'PRODUTOS09122026020003.xml', productsRead: 5240, error: null,
  startedAt: carimbo('2026-12-09T05:02:00Z'), receivedAt: carimbo('2026-12-09T05:03:00Z'),
};
const CARGA_2 = {
  fileName: 'PRODUTOS10122026020001.xml', productsRead: 5243, error: null,
  startedAt: carimbo('2026-12-10T05:02:00Z'), receivedAt: carimbo('2026-12-10T05:03:08Z'),
};
const MARCADO_NA_1 = carimbo('2026-12-09T05:02:30Z');
const MARCADO_NA_2 = carimbo('2026-12-10T05:02:40Z');

function bancoFalso({ produtos, logs = [] }) {
  const docs = new Map(Object.entries(produtos).map(([id, dados]) => [`estabelecimentos/zg/Products/${id}`, { ...dados }]));
  const acoes = [];
  let proximo = 0;
  const ref = (caminho) => ({ id: caminho.split('/').at(-1), path: caminho, collection: (nome) => colecao(`${caminho}/${nome}`) });
  const colecao = (caminho) => {
    const filtros = [];
    let ordem = null;
    let limite = Infinity;
    const consulta = {
      doc: (id) => {
        proximo += 1;
        return ref(`${caminho}/${id || `novo-${proximo}`}`);
      },
      where: (campo, op, valor) => { filtros.push([campo, op, valor]); return consulta; },
      orderBy: (campo, direcao) => { ordem = [campo, direcao]; return consulta; },
      limit: (n) => { limite = n; return consulta; },
      get: async () => {
        if (caminho.endsWith('/IntegrationLogs')) {
          const [, , antesDe] = filtros.find(([campo]) => campo === 'receivedAt');
          assert.deepEqual(ordem, ['receivedAt', 'desc']);
          const lidos = logs.filter((log) => log.receivedAt.toMillis() < antesDe.toMillis())
            .sort((a, b) => b.receivedAt.toMillis() - a.receivedAt.toMillis()).slice(0, limite);
          return { docs: lidos.map((log) => ({ data: () => ({ ...log }) })) };
        }
        assert.deepEqual(filtros, [['offReasons', 'array-contains', 'fora_do_erp'], ['isTrashed', '==', false]]);
        return {
          docs: [...docs.entries()]
            .filter(([chave, dados]) => chave.startsWith(`${caminho}/`)
              && (dados.offReasons || []).includes('fora_do_erp') && dados.isTrashed === false)
            .map(([chave, dados]) => ({ id: chave.split('/').at(-1), ref: ref(chave), data: () => ({ ...dados }) })),
        };
      },
    };
    return consulta;
  };
  const db = {
    collection: (nome) => colecao(nome),
    runTransaction: async (corpo) => {
      const escritas = [];
      const transacao = {
        get: async (alvo) => {
          const dados = docs.get(alvo.path);
          return { exists: dados !== undefined, data: () => ({ ...dados }) };
        },
        update: (alvo, dados) => escritas.push(() => Object.assign(docs.get(alvo.path), dados)),
        create: (alvo, dados) => escritas.push(() => acoes.push({ caminho: alvo.path, ...dados })),
      };
      const resultado = await corpo(transacao);
      escritas.forEach((escrever) => escrever());
      return resultado;
    },
  };
  return { db, acoes, produto: (id) => docs.get(`estabelecimentos/zg/Products/${id}`) };
}

const produto = (extra) => ({ name: 'Carne Moída Bovina 1kg', isActive: true, isTrashed: false, currentPrice: 21.99, quantityInStock: 5, ...extra });

test('Cola 127: 1 carga completa sem o codigo nao tira do app', async () => {
  const banco = bancoFalso({
    produtos: { a: produto({ offReasons: ['fora_do_erp'], offReasonsSince: { fora_do_erp: MARCADO_NA_1 } }) },
    logs: [CARGA_1],
  });
  const resultado = await tirarDoAppOsForaDoErp({ db: banco.db, FieldValue, lojaId: 'zg', carga: CARGA_1 });
  assert.equal(banco.produto('a').isActive, true);
  assert.equal(resultado.tirados, 0);
  assert.equal(banco.acoes.length, 0);
});

test('Cola 127: 2 cargas completas seguidas sem o codigo tiram do app, com o registro no log', async () => {
  const banco = bancoFalso({
    produtos: {
      a: produto({ offReasons: ['fora_do_erp'], offReasonsSince: { fora_do_erp: MARCADO_NA_1 } }),
      // marcado so nesta carga (primeira falta): fica
      b: produto({ name: 'Pão', offReasons: ['fora_do_erp'], offReasonsSince: { fora_do_erp: MARCADO_NA_2 } }),
    },
    logs: [CARGA_1, CARGA_2],
  });
  const resultado = await tirarDoAppOsForaDoErp({ db: banco.db, FieldValue, lojaId: 'zg', carga: CARGA_2 });
  assert.equal(banco.produto('a').isActive, false);
  assert.deepEqual(banco.produto('a').offReasons, ['fora_do_erp'], 'motivo nao muda');
  assert.equal(banco.produto('a').isTrashed, false, 'nao vai para a lixeira');
  assert.equal(banco.produto('b').isActive, true);
  assert.deepEqual(resultado, { conta: true, candidatos: 1, tirados: 1, falhas: 0 });
  assert.equal(banco.acoes.length, 1);
  const [acao] = banco.acoes;
  assert.equal(acao.acao, 'produto.saiuDoApp');
  assert.equal(acao.quem, 'Linear');
  assert.equal(acao.origem, 'integrador');
  assert.deepEqual(acao.depois, { isActive: false, offReasons: ['fora_do_erp'] });
  assert.equal(acao.origemDaAcao.tela, ORIGEM);
  // Carga completa pequena demais (menos de 90% da anterior) nao conta.
  const outro = bancoFalso({
    produtos: { a: produto({ offReasons: ['fora_do_erp'], offReasonsSince: { fora_do_erp: MARCADO_NA_1 } }) },
    logs: [CARGA_1],
  });
  const pequena = { ...CARGA_2, productsRead: 100 };
  const semEfeito = await tirarDoAppOsForaDoErp({ db: outro.db, FieldValue, lojaId: 'zg', carga: pequena });
  assert.equal(outro.produto('a').isActive, true);
  assert.equal(semEfeito.motivo, 'carga_pequena');
});

test('Cola 127: o codigo voltando religa (o integrador tira o motivo) e a rotina nao desliga de novo', async () => {
  // O integrador, ao receber o codigo de novo, grava offReasons sem fora_do_erp e isActive pelas
  // regras de sempre (integration_controller.dart hasChangesToSync, offReasons diferentes).
  const banco = bancoFalso({ produtos: { a: produto({ isActive: true, offReasons: [], offReasonsSince: {} }) }, logs: [CARGA_1, CARGA_2] });
  const resultado = await tirarDoAppOsForaDoErp({ db: banco.db, FieldValue, lojaId: 'zg', carga: CARGA_2 });
  assert.equal(banco.produto('a').isActive, true);
  assert.equal(resultado.candidatos, 0);
  // E o gatilho so roda em carga completa do Linear: arquivo parcial e de promocao nao fazem nada.
  const indice = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(indice, /exports\.tirarDoAppForaDoErp = onDocumentCreated\(\s*'estabelecimentos\/\{lojaId\}\/IntegrationLogs\/\{logId\}'/);
  const parcial = { ...CARGA_2, fileName: 'PRODUTOSPARCIAL10122026135927.xml' };
  const nada = await tirarDoAppOsForaDoErp({ db: banco.db, FieldValue, lojaId: 'zg', carga: parcial });
  assert.equal(nada.conta, false);
});

test('Cola 127: produto com outro motivo nao e afetado; desligado, lixeira e sem motivo ficam como estao', async () => {
  const banco = bancoFalso({
    produtos: {
      estoque: produto({ isActive: false, offReasons: ['abaixo_estoque_seguranca'], offReasonsSince: { abaixo_estoque_seguranca: MARCADO_NA_1 } }),
      ligadoSemMotivo: produto({ offReasons: [] }),
      jaDesligado: produto({ isActive: false, offReasons: ['fora_do_erp', 'inativo_na_web'], offReasonsSince: { fora_do_erp: MARCADO_NA_1 } }),
      lixeira: produto({ isTrashed: true, offReasons: ['fora_do_erp'], offReasonsSince: { fora_do_erp: MARCADO_NA_1 } }),
    },
    logs: [CARGA_1, CARGA_2],
  });
  const resultado = await tirarDoAppOsForaDoErp({ db: banco.db, FieldValue, lojaId: 'zg', carga: CARGA_2 });
  assert.equal(resultado.tirados, 0);
  assert.equal(banco.produto('estoque').isActive, false);
  assert.deepEqual(banco.produto('estoque').offReasons, ['abaixo_estoque_seguranca']);
  assert.equal(banco.produto('ligadoSemMotivo').isActive, true);
  assert.equal(banco.produto('jaDesligado').isActive, false);
  assert.equal(banco.produto('lixeira').isActive, true);
  assert.equal(banco.acoes.length, 0);
});
