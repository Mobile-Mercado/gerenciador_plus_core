import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CarrinhoDoCliente } from '../src/application/loja/CarrinhoDoCliente.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Tela Clientes (mockup "Perfil do cliente" aprovado em 03/12): "Carrinho agora" na gaveta do cliente.
// Falha com o codigo de antes: nao havia leitura do carrinho para o painel.
test('carrinho do cliente: so o da loja de quem chama, com os itens e a data mais recente', async () => {
  const banco = new FirestoreEmMemoria({ 'estabelecimentos/loja-1': { name: 'L1' }, 'estabelecimentos/loja-2': { name: 'L2' } });
  const loja1 = banco.collection('estabelecimentos').doc('loja-1');
  const loja2 = banco.collection('estabelecimentos').doc('loja-2');
  const carrinhos = banco.collection('Users').doc('cli-1').collection('ShoppingCart');
  await carrinhos.doc('c1').set({ companyRef: loja1, createdAt: new Date('2026-11-30T12:00:00Z') });
  await carrinhos.doc('c1').collection('Items').doc('p1').set({ product: { name: 'Café Exemplo 500 g' }, quantity: 1 });
  await carrinhos.doc('c1').collection('Items').doc('p2').set({ product: { name: 'Leite Integral 1 L' }, quantity: 2 });
  await carrinhos.doc('c2').set({ companyRef: loja2, createdAt: new Date('2026-12-01T12:00:00Z') });
  await carrinhos.doc('c2').collection('Items').doc('p9').set({ product: { name: 'Outra loja' }, quantity: 1 });
  const servico = new CarrinhoDoCliente({ firestore: banco });
  const resultado = await servico.doCliente('loja-1', 'cli-1');
  assert.deepEqual(resultado.itens.map((item) => item.nome).sort(), ['Café Exemplo 500 g', 'Leite Integral 1 L']);
  assert.equal(resultado.itens.find((item) => item.nome.startsWith('Leite')).quantidade, 2);
  assert.equal(resultado.desde, '2026-11-30T12:00:00.000Z');
  assert.deepEqual(await servico.doCliente('loja-1', 'sem-carrinho'), { itens: [], desde: null });
  await assert.rejects(servico.doCliente('loja-1', 'a/b'), (falha) => falha.code === 'cliente_invalido');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /'\/api\/loja\/clientes',\s+createFirebaseAuthMiddleware\(\{ required: true \}\),\s+sessaoWeb,/);
  assert.ok(readFileSync(new URL('../src/http/routes/clientesDaLojaRoutes.js', import.meta.url), 'utf8').includes("requirePermission('clients.view')"));
});
