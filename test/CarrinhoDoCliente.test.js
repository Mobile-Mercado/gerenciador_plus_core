import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CarrinhoDoCliente, achaNaBusca } from '../src/application/loja/CarrinhoDoCliente.js';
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

// Thay, 03/12: "Sem compra" na tela Clientes. Falha com o codigo de antes: so entrava quem tinha pedido.
test('sem compra: cadastros do app da marca e quem tem carrinho na loja, sem quem ja comprou', async () => {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/zg': { name: 'ZG', whitelabelId: 'br.com.zero.grau' },
    'estabelecimentos/zg/ResumoClientes/00': { clientes: { 'u-comprou': { userId: 'u-comprou', nome: 'Comprou' } } },
    'Users/u-comprou': { name: 'Comprou', whitelabelId: 'br.com.zero.grau' },
    'Users/u-marca': { name: 'Ana Cadastro', whitelabelId: 'br.com.zero.grau', email: 'ana@exemplo.com', provedoresDeLogin: ['google.com'] },
    'Users/u-outra': { name: 'Outra Marca', whitelabelId: 'br.com.gsatacarejo' },
    'Users/u-movel': { name: 'Bia Carrinho', phone: '27999990000' },
    'Users/u-vazio': { name: 'Carrinho Vazio' },
  });
  const loja = banco.collection('estabelecimentos').doc('zg');
  await banco.collection('Users').doc('u-movel').collection('ShoppingCart').doc('c1').set({ companyRef: loja, createdAt: new Date('2026-12-01T10:00:00Z') });
  await banco.collection('Users').doc('u-movel').collection('ShoppingCart').doc('c1').collection('Items').doc('p1').set({ product: { name: 'Café' }, quantity: 1 });
  await banco.collection('Users').doc('u-vazio').collection('ShoppingCart').doc('c2').set({ companyRef: loja });
  let agora = 0;
  const servico = new CarrinhoDoCliente({ firestore: banco, agora: () => agora });
  const { clientes } = await servico.semCompra('zg');
  assert.deepEqual(clientes.map((c) => c.userId).sort(), ['u-marca', 'u-movel']);
  const ana = clientes.find((c) => c.userId === 'u-marca');
  assert.equal(ana.nome, 'Ana Cadastro');
  assert.deepEqual(ana.provedoresDeLogin, ['google.com']);
  assert.equal(clientes.find((c) => c.userId === 'u-movel').carrinhoDesde, '2026-12-01T10:00:00.000Z');
  // Quem comprou e tem carrinho tambem aparece em carrinhos (filtro "Deixaram produtos no carrinho").
  await banco.collection('Users').doc('u-comprou').collection('ShoppingCart').doc('c3').set({ companyRef: loja, createdAt: new Date('2026-12-02T10:00:00Z') });
  await banco.collection('Users').doc('u-comprou').collection('ShoppingCart').doc('c3').collection('Items').doc('p2').set({ product: { name: 'Leite' }, quantity: 1 });
  // Guardada por 10 minutos.
  await banco.collection('Users').doc('u-novo').set({ name: 'Novo', whitelabelId: 'br.com.zero.grau' });
  assert.equal((await servico.semCompra('zg')).clientes.length, 2);
  agora = 11 * 60 * 1000;
  const depois = await servico.semCompra('zg');
  assert.equal(depois.clientes.length, 3);
  assert.deepEqual(Object.keys(depois.carrinhos).sort(), ['u-comprou', 'u-movel']);
  assert.equal(depois.carrinhos['u-comprou'], '2026-12-02T10:00:00.000Z');
  assert.ok(readFileSync(new URL('../src/http/routes/clientesDaLojaRoutes.js', import.meta.url), 'utf8').includes("router.get('/sem-compra', requirePermission('clients.view')"));
});

test('todos da loja: quem comprou e quem nunca comprou, uma vez cada; busca por nome, telefone ou e-mail', async () => {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/zg': { name: 'ZG', whitelabelId: 'br.com.zero.grau' },
    'estabelecimentos/zg/ResumoClientes/00': { clientes: { 'u-comprou': { userId: 'u-comprou', nome: 'Comprou', telefone: '27993110000', email: 'compra@exemplo.com' } } },
    'Users/u-comprou': { name: 'Comprou', whitelabelId: 'br.com.zero.grau' },
    'Users/u-marca': { name: 'Ana Cadastro', whitelabelId: 'br.com.zero.grau', email: 'ana@exemplo.com', phone: '+5527990001234' },
  });
  const todos = await new CarrinhoDoCliente({ firestore: banco }).todosDaLoja('zg');
  assert.deepEqual(todos.map((c) => [c.userId, c.comprou]).sort(), [['u-comprou', true], ['u-marca', false]]);
  const ana = todos.find((c) => c.userId === 'u-marca');
  assert.equal(achaNaBusca(ana, 'ANA@exemplo.com'), true);
  assert.equal(achaNaBusca(ana, 'cadastro'), true);
  assert.equal(achaNaBusca(ana, '27990001234'), true);
  assert.equal(achaNaBusca(ana, 'outra'), false);
  assert.equal(achaNaBusca(ana, '123'), false);
});

// Thay, 09/12: coluna "Sem abrir o app". Falha com o codigo de antes: nao havia o metodo.
test('sem abrir o app: dias em Brasilia pelo lastRefreshTime (ou lastSignInTime), so clientes da loja, em lotes de 100', async () => {
  const { diasSemAbrir } = await import('../src/application/loja/CarrinhoDoCliente.js');
  const agora = Date.parse('2026-12-09T15:00:00Z'); // 12:00 em Brasilia
  assert.equal(diasSemAbrir('2026-12-09T03:00:00Z', agora), 0, 'meia-noite de hoje em Brasilia');
  assert.equal(diasSemAbrir('2026-12-09T02:59:00Z', agora), 1, '23:59 de ontem em Brasilia');
  assert.equal(diasSemAbrir('Mon, 07 Dec 2026 20:00:00 GMT', agora), 2, 'formato do Auth');
  assert.equal(diasSemAbrir(null, agora), null);
  assert.equal(diasSemAbrir('lixo', agora), null);

  const banco = new FirestoreEmMemoria({
    'estabelecimentos/loja-1': { name: 'L1' },
    'estabelecimentos/loja-1/ResumoClientes/00': { clientes: { a: { userId: 'u-a', nome: 'A' }, b: { userId: 'u-b', nome: 'B' }, c: { userId: 'u-c', nome: 'C' }, d: { userId: 'u-d', nome: 'D' } } },
    'Users/u-a': { userAuthId: 'auth-a' },
    'Users/u-b': { userAuthId: 'auth-b' },
    'Users/u-c': {},
    'Users/u-fora': { userAuthId: 'auth-fora' },
  });
  const chamadas = [];
  const auth = {
    getUsers: async (ids) => {
      chamadas.push(ids.length);
      const metadados = { 'auth-a': { lastRefreshTime: '2026-12-09T13:00:00Z', lastSignInTime: '2026-11-01T00:00:00Z' }, 'auth-b': { lastRefreshTime: null, lastSignInTime: '2026-11-20T12:00:00Z' }, 'auth-fora': { lastRefreshTime: '2026-12-09T13:00:00Z' } };
      return { users: ids.filter(({ uid }) => metadados[uid]).map(({ uid }) => ({ uid, metadata: metadados[uid] })) };
    },
  };
  const servico = new CarrinhoDoCliente({ firestore: banco, auth, agora: () => agora });
  assert.deepEqual(await servico.semAbrirOApp('loja-1', ['u-a', 'u-b', 'u-c', 'u-d', 'u-fora', 'u-a']), { 'u-a': 0, 'u-b': 19, 'u-c': null, 'u-d': null });
  assert.deepEqual(chamadas, [2], 'so os uids que existem, uma chamada');
  assert.deepEqual(await servico.semAbrirOApp('loja-1', ['u-fora']), {}, 'cliente de outra loja fica de fora');
  assert.deepEqual(await new CarrinhoDoCliente({ firestore: banco, agora: () => agora }).semAbrirOApp('loja-1', ['u-a']), {}, 'sem Auth, nada');
  const rotas = readFileSync(new URL('../src/http/routes/clientesDaLojaRoutes.js', import.meta.url), 'utf8');
  assert.match(rotas, /router\.post\('\/sem-abrir', requirePermission\('clients\.view'\)/);
});
