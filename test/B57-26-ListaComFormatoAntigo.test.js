import assert from 'node:assert/strict';
import test from 'node:test';
import { ManageCatalogoPadrao } from '../src/application/catalogo/ManageCatalogoPadrao.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-26, item 2: na lista de Estabelecimentos do Admin, o numero de produtos de cada loja
// soma o formato antigo (colecoes de topo produtos e produtosInconsistentes com estabelecimentoId igual
// a loja), como a ficha (previa da exclusao, LojaNoAdmin.contagemDoFormatoAntigo). O texto nao muda.
function produtosAntigos(loja, quantos, colecao = 'produtos', prefixo = 'pa') {
  return Object.fromEntries(Array.from({ length: quantos }, (_, indice) => [`${colecao}/${prefixo}-${loja}-${indice}`, { estabelecimentoId: loja, nomeCurto: 'ITEM' }]));
}

test('B57-26 2: loja so com o formato antigo mostra os produtos antigos (2 Irmaos: 0 no novo, 1402 no antigo)', async () => {
  const firestore = new FirestoreEmMemoria({
    'estabelecimentos/gdVwtPcY36xd3sfjPyAW': { name: '2 Irmãos Mercearia' },
    ...produtosAntigos('gdVwtPcY36xd3sfjPyAW', 1400),
    ...produtosAntigos('gdVwtPcY36xd3sfjPyAW', 2, 'produtosInconsistentes', 'pi'),
  });
  const lista = await new ManageCatalogoPadrao({ firestore }).estabelecimentos();
  assert.equal(lista.find((loja) => loja.id === 'gdVwtPcY36xd3sfjPyAW').produtos, 1402);
});

test('B57-26 2: soma o formato novo e o antigo, so da propria loja (o mesmo comeco no id nao entra)', async () => {
  const firestore = new FirestoreEmMemoria({
    'estabelecimentos/loja-1': { name: 'Loja 1' },
    'estabelecimentos/loja-10': { name: 'Loja 10' },
    'estabelecimentos/loja-2': { name: 'Loja 2' },
    'estabelecimentos/loja-1/Products/p1': { name: 'Novo 1' },
    'estabelecimentos/loja-1/Products/p2': { name: 'Novo 2' },
    ...produtosAntigos('loja-1', 3),
    ...produtosAntigos('loja-1', 1, 'produtosInconsistentes', 'pi'),
    ...produtosAntigos('loja-10', 5),
    // Outras colecoes do formato antigo nao sao produtos e nao entram no numero.
    'categoriasProdutosEstabelecimentos/c1': { estabelecimentoId: 'loja-1' },
    'destaques/d1': { estabelecimentoId: 'loja-1' },
    // produtos com a loja so por referencia nao e o formato antigo de produtos.
    'produtos/sem-campo': { nomeCurto: 'SEM LOJA' },
  });
  const lista = await new ManageCatalogoPadrao({ firestore }).estabelecimentos();
  const produtosDe = (id) => lista.find((loja) => loja.id === id).produtos;
  assert.equal(produtosDe('loja-1'), 6);
  assert.equal(produtosDe('loja-10'), 5);
  assert.equal(produtosDe('loja-2'), 0);
});

// Banco falso com demora de rede em cada contagem, para medir a rota da lista com ~80 lojas.
async function medirLista({ lojas = 80, demoraMs = 40 } = {}) {
  const dados = {};
  for (let indice = 0; indice < lojas; indice += 1) {
    dados[`estabelecimentos/loja-${indice}`] = { name: `Loja ${indice}` };
    dados[`estabelecimentos/loja-${indice}/Products/p1`] = { name: 'Novo' };
    dados[`produtos/pa-${indice}`] = { estabelecimentoId: `loja-${indice}` };
  }
  const firestore = new FirestoreEmMemoria(dados);
  const prototipo = Object.getPrototypeOf(Object.getPrototypeOf(firestore.collection('estabelecimentos')));
  const contagemOriginal = prototipo.count;
  let contagens = 0;
  let abertas = 0;
  let maximoAbertas = 0;
  prototipo.count = function contagemComDemora() {
    const agregada = contagemOriginal.call(this);
    return {
      get: async () => {
        contagens += 1;
        abertas += 1;
        maximoAbertas = Math.max(maximoAbertas, abertas);
        await new Promise((resolver) => { setTimeout(resolver, demoraMs); });
        abertas -= 1;
        return agregada.get();
      },
    };
  };
  try {
    const inicio = performance.now();
    const lista = await new ManageCatalogoPadrao({ firestore }).estabelecimentos();
    return { ms: performance.now() - inicio, contagens, maximoAbertas, lista };
  } finally {
    prototipo.count = contagemOriginal;
  }
}

test('B57-26 2: tempo da lista com 80 lojas e 40 ms por contagem: as contagens saem em paralelo', async (t) => {
  const medidas = [];
  for (let vez = 0; vez < 5; vez += 1) medidas.push(await medirLista());
  const tempos = medidas.map((medida) => medida.ms).sort((a, b) => a - b);
  const { contagens, maximoAbertas } = medidas[0];
  t.diagnostic(`lista com 80 lojas: ${contagens} contagens, ate ${maximoAbertas} ao mesmo tempo, mediana ${tempos[2].toFixed(1)} ms (min ${tempos[0].toFixed(1)}, max ${tempos[4].toFixed(1)})`);
  // Em fila seriam contagens x 40 ms; em paralelo, perto de uma demora so.
  assert.ok(tempos[2] < 4 * 40, `mediana ${tempos[2]} ms`);
  assert.equal(medidas[0].lista.length, 80);
});
