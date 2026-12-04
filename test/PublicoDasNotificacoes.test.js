import test from 'node:test';
import assert from 'node:assert/strict';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';
import { PublicoDasNotificacoes, validarFiltros } from '../src/application/loja/PublicoDasNotificacoes.js';

const AGORA = new Date('2026-12-03T12:00:00.000Z');
const diasAtras = (dias) => new Date(AGORA.getTime() - dias * 86400000);

// Dados fictícios: loja Móbile (sem app próprio) e loja de marca (Zero Grau).
function montar() {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/movel': { name: 'Loja Móbile' },
    'estabelecimentos/marca': { name: 'Loja Marca', whitelabelId: 'br.com.zero.grau' },
    'estabelecimentos/movel/Products/p1': { categoryId: 'bebidas' },
    'estabelecimentos/movel/Products/p2': { categoryId: 'padaria' },
    'FcmTokens/t1': { clientID: 'ana', token: 'tok-ana', platform: 'android' },
    'FcmTokens/t1b': { clientID: 'ana', token: 'tok-ana' },
    'FcmTokens/t2': { clientID: 'bruno', token: 'tok-bruno', platform: 'ios' },
    'FcmTokens/t3': { clientID: 'bruno-zg', token: 'tok-bruno-zg', marca: 'br.com.zero.grau' },
    'FcmTokens/t4': { clientID: 'carla', token: 'tok-carla' },
    'FcmTokens/t5': { clientID: 'davi', token: 'tok-davi-zg', marca: 'br.com.zero.grau' },
    'FcmTokens/t6': { clientID: 'fabio', token: 'tok-fabio' },
    'Users/davi': { name: 'Davi Costa', whitelabelId: 'br.com.zero.grau', phone: '+55 27 98888-4321' },
    'Users/bruno-zg': { name: 'Bruno Reis', whitelabelId: 'br.com.zero.grau' },
    // Contas do app Móbile (sem whitelabelId): Ana, Bruno, Carla e Fábio.
    'Users/ana': { name: 'Ana Lima', phone: '27990001234' },
    'Users/bruno': { name: 'Bruno Reis' },
    'Users/carla': { name: 'Carla Dias' },
    'Users/fabio': { name: 'Fábio Nunes' },
    'Users/gil': { name: 'Gil Matos', whitelabelId: 'br.com.zero.grau' },
  });
  const movel = banco.doc('estabelecimentos/movel');
  const marca = banco.doc('estabelecimentos/marca');
  const pedido = (id, dados) => banco.docs.set(`PurchaseRequests/${id}`, dados);
  pedido('o1', { companyReference: movel, clientId: 'ana', clientName: 'Ana Lima', createdAt: diasAtras(3), total: 80, address: { neighborhood: 'Praia do Canto' }, purchasePayment: { paymentType: 'PaymentType.pix' }, productsCart: [{ product: { id: 'p1' } }] });
  pedido('o2', { companyReference: movel, clientId: 'bruno', clientName: 'Bruno Reis', clientePhoneNumber: '(27) 99000-5678', createdAt: diasAtras(45), total: 30, address: { neighborhood: 'Jardim da Penha' }, purchasePayment: { paymentType: 'PaymentType.money' }, modoRecebimento: 'retirada', productsCart: [{ product: { id: 'p2' } }] });
  pedido('o3', { companyReference: movel, clientId: 'carla', clientName: 'Carla Dias', createdAt: diasAtras(1), total: 50, isTest: true });
  pedido('o4', { companyReference: movel, clientId: 'eva', clientName: 'Eva Prado', createdAt: diasAtras(2), total: 40, currentPurchaseStatus: 'PurchaseStatus.denied' });
  pedido('o5', { companyReference: marca, clientId: 'bruno-zg', clientName: 'Bruno Reis', createdAt: diasAtras(5), total: 200 });
  // Carrinhos: Fábio nunca comprou e deixou item; Ana tem carrinho vazio; Bruno, carrinho antigo.
  banco.docs.set('Users/fabio/ShoppingCart/movel', { companyRef: movel, createdAt: diasAtras(2) });
  banco.docs.set('Users/fabio/ShoppingCart/movel/Items/p1', { quantity: 1 });
  banco.docs.set('Users/ana/ShoppingCart/movel', { companyRef: movel, createdAt: diasAtras(1) });
  banco.docs.set('Users/bruno/ShoppingCart/movel', { companyRef: movel, createdAt: diasAtras(40) });
  banco.docs.set('Users/bruno/ShoppingCart/movel/Items/p2', { quantity: 2 });
  return new PublicoDasNotificacoes({ firestore: banco, agora: () => AGORA });
}

test('App Móbile, Todos: só quem comprou na loja, sem teste, sem recusado, sem token de outra marca, token único', async () => {
  const publico = await montar().publico('movel', { tipo: 'todos' });
  assert.deepEqual(publico.tokens.map((t) => t.token).sort(), ['tok-ana', 'tok-bruno']);
  assert.equal(publico.clientes, 2);
  assert.equal(publico.aparelhos, 2);
  assert.equal(publico.marca, null);
});

test('App de marca, Todos: todos os tokens da marca, comprando ou não', async () => {
  const publico = await montar().publico('marca', { tipo: 'todos' });
  assert.deepEqual(publico.tokens.map((t) => t.token).sort(), ['tok-bruno-zg', 'tok-davi-zg']);
  assert.equal(publico.marca, 'br.com.zero.grau');
});

test('Segmento: filtros por compra recente, bairro, categoria, gasto, pagamento e recebimento', async () => {
  const servico = montar();
  const ids = async (filtros) => (await servico.publico('movel', { tipo: 'segmento', filtros })).tokens.map((t) => t.clientId).sort();
  assert.deepEqual(await ids([{ tipo: 'comprou', dias: 7 }]), ['ana']);
  assert.deepEqual(await ids([{ tipo: 'naoCompraHa', dias: 30 }]), ['bruno']);
  assert.deepEqual(await ids([{ tipo: 'bairro', bairros: ['jardim da penha'] }]), ['bruno']);
  assert.deepEqual(await ids([{ tipo: 'categoria', categoriaId: 'bebidas' }]), ['ana']);
  assert.deepEqual(await ids([{ tipo: 'gastoMedioAcima', valor: 50 }]), ['ana']);
  assert.deepEqual(await ids([{ tipo: 'pagouCom', forma: 'dinheiro' }]), ['bruno']);
  assert.deepEqual(await ids([{ tipo: 'recebimento', modo: 'entrega' }]), ['ana']);
  assert.deepEqual(await ids([{ tipo: 'comprou', dias: 90 }, { tipo: 'recebimento', modo: 'retirada' }]), ['bruno']);
  assert.deepEqual(await ids([{ tipo: 'comprou', dias: 7 }, { tipo: 'recebimento', modo: 'retirada' }]), []);
});

test('Segmento na loja de marca usa os tokens da marca dos compradores', async () => {
  const publico = await montar().publico('marca', { tipo: 'segmento', filtros: [{ tipo: 'comprou', dias: 7 }] });
  assert.deepEqual(publico.tokens.map((t) => t.token), ['tok-bruno-zg']);
});

test('Clientes escolhidos', async () => {
  const publico = await montar().publico('movel', { tipo: 'clientes', clientes: ['bruno'] });
  assert.deepEqual(publico.tokens.map((t) => t.token), ['tok-bruno']);
  await assert.rejects(montar().publico('movel', { tipo: 'clientes', clientes: [] }), { code: 'publico_sem_cliente' });
});

test('Opções: só os bairros dos pedidos da loja', async () => {
  const opcoes = await montar().opcoes('movel');
  assert.deepEqual(opcoes, { bairros: ['Jardim da Penha', 'Praia do Canto'] });
});

// Base da busca: a mesma da tela Clientes (quem comprou e quem nunca comprou), aqui fictícia.
const BASE = {
  movel: [
    { userId: 'ana', nome: 'Ana Lima', telefone: '27990001234', email: 'ana@exemplo.test', comprou: true },
    { userId: 'bruno', nome: 'Bruno Reis', telefone: '(27) 99000-5678', email: '', comprou: true },
    { userId: 'hugo', nome: 'Hugo Sem Compra', telefone: '27991112222', email: 'hugo@exemplo.test', comprou: false },
  ],
  marca: [
    { userId: 'davi', nome: 'Davi Costa', telefone: '+55 27 98888-4321', email: '', comprou: false },
    { userId: 'bruno-zg', nome: 'Bruno Reis', telefone: '', email: '', comprou: true },
    { userId: 'gil', nome: 'Gil Matos', telefone: '', email: 'gil@exemplo.test', comprou: false },
  ],
};
function comBase() {
  const servico = montar();
  servico.clientesDaLoja = { todosDaLoja: async (lojaId) => BASE[lojaId] || [] };
  return servico;
}

test('Busca de clientes no app Móbile: nome, telefone ou e-mail; devolve nome, 4 últimos dígitos e se recebe', async () => {
  const servico = comBase();
  assert.deepEqual(await servico.buscarClientes('movel', 'ana'), [{ id: 'ana', nome: 'Ana Lima', final: '1234', recebe: true }]);
  assert.deepEqual(await servico.buscarClientes('movel', 'BRUNO'), [{ id: 'bruno', nome: 'Bruno Reis', final: '5678', recebe: true }]);
  assert.deepEqual(await servico.buscarClientes('movel', '(27) 99000-5678'), [{ id: 'bruno', nome: 'Bruno Reis', final: '5678', recebe: true }]);
  assert.deepEqual(await servico.buscarClientes('movel', 'ANA@EXEMPLO'), [{ id: 'ana', nome: 'Ana Lima', final: '1234', recebe: true }]);
  // Nunca comprou e não tem aparelho: aparece, sem receber.
  assert.deepEqual(await servico.buscarClientes('movel', 'hugo@'), [{ id: 'hugo', nome: 'Hugo Sem Compra', final: '2222', recebe: false }]);
  assert.deepEqual(await servico.buscarClientes('movel', 'a'), []);
  assert.deepEqual(await servico.buscarClientes('movel', '123'), []);
  const resultado = JSON.stringify(await servico.buscarClientes('movel', 'ana'));
  assert.equal(resultado.includes('99000') || resultado.includes('@'), false);
});

test('Filtros inválidos são recusados', () => {
  assert.throws(() => validarFiltros([]), { code: 'publico_sem_filtro' });
  assert.throws(() => validarFiltros([{ tipo: 'carrinho' }]), { code: 'publico_filtro' });
  assert.throws(() => validarFiltros([{ tipo: 'comprou', dias: 3 }]), { code: 'publico_filtro' });
  assert.throws(() => validarFiltros([{ tipo: 'pagouCom', forma: 'boleto' }]), { code: 'publico_filtro' });
});

test('Loja inexistente', async () => {
  await assert.rejects(montar().publico('nada', { tipo: 'todos' }), { code: 'loja_nao_encontrada' });
});

test('Carrinho: quem deixou item no carrinho da loja no período, comprando ou não', async () => {
  const servico = montar();
  const ids = async (filtros) => (await servico.publico('movel', { tipo: 'segmento', filtros })).tokens.map((t) => t.clientId).sort();
  assert.deepEqual(await ids([{ tipo: 'carrinho', dias: 7 }]), ['fabio']);
  assert.deepEqual(await ids([{ tipo: 'carrinho', dias: 60 }]), ['bruno', 'fabio']);
  assert.deepEqual(await ids([{ tipo: 'carrinho', dias: 60 }, { tipo: 'pagouCom', forma: 'dinheiro' }]), ['bruno']);
});

test('App de marca: busca traz todas as contas da loja; quem não tem aparelho vem com recebe false', async () => {
  const servico = comBase();
  assert.deepEqual(await servico.buscarClientes('marca', 'da'), [{ id: 'davi', nome: 'Davi Costa', final: '4321', recebe: true }]);
  assert.deepEqual(await servico.buscarClientes('marca', 're'), [{ id: 'bruno-zg', nome: 'Bruno Reis', final: '', recebe: true }]);
  assert.deepEqual(await servico.buscarClientes('marca', 'gil@exemplo'), [{ id: 'gil', nome: 'Gil Matos', final: '', recebe: false }]);
  const publico = await montar().publico('marca', { tipo: 'clientes', clientes: ['davi'] });
  assert.deepEqual(publico.tokens.map((t) => t.token), ['tok-davi-zg']);
});

test('App de marca: token sem marca de conta da marca entra; de outra marca não; com marca entra uma vez', async () => {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/marca': { whitelabelId: 'br.com.zero.grau' },
    'Users/zg1': { name: 'Lia Prado', whitelabelId: 'br.com.zero.grau' },
    'Users/uau1': { name: 'Rui Alves', whitelabelId: 'br.com.uaumart' },
    'FcmTokens/a': { clientID: 'zg1', token: 'tok-antigo-zg' },
    'FcmTokens/b': { clientID: 'uau1', token: 'tok-antigo-uau' },
    'FcmTokens/c': { clientID: 'zg1', token: 'tok-novo-zg', marca: 'br.com.zero.grau', platform: 'android' },
    'FcmTokens/d': { clientID: 'zg1', token: 'tok-novo-zg', marca: 'br.com.zero.grau', platform: 'android' },
  });
  const publico = await new PublicoDasNotificacoes({ firestore: banco, agora: () => AGORA }).publico('marca', { tipo: 'todos' });
  assert.deepEqual(publico.tokens.map((t) => t.token).sort(), ['tok-antigo-zg', 'tok-novo-zg']);
  assert.equal(publico.aparelhos, 2);
  assert.equal(publico.clientes, 1);
});

test('App Móbile: token sem marca entra só se a conta não for de app de marca', async () => {
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/movel': { name: 'Loja Móbile' },
    'Users/m1': { name: 'Rita Lopes' },
    'Users/m2': { name: 'Caio Melo', whitelabelId: 'br.com.mobile.cliente' },
    'Users/z1': { name: 'Teo Dias', whitelabelId: 'br.com.zero.grau' },
    'FcmTokens/a': { clientID: 'm1', token: 'tok-m1' },
    'FcmTokens/b': { clientID: 'm2', token: 'tok-m2' },
    'FcmTokens/c': { clientID: 'z1', token: 'tok-z1-antigo' },
    'FcmTokens/d': { clientID: 'm2', token: 'tok-m2-novo', marca: 'br.com.mobile.cliente' },
  });
  const movel = banco.doc('estabelecimentos/movel');
  ['m1', 'm2', 'z1'].forEach((id, i) => banco.docs.set(`PurchaseRequests/p${i}`, { companyReference: movel, clientId: id, clientName: id, createdAt: AGORA, total: 10 }));
  const publico = await new PublicoDasNotificacoes({ firestore: banco, agora: () => AGORA }).publico('movel', { tipo: 'todos' });
  assert.deepEqual(publico.tokens.map((t) => t.token).sort(), ['tok-m1', 'tok-m2', 'tok-m2-novo']);
});
