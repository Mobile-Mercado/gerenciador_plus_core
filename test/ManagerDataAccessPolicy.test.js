import assert from 'node:assert/strict';
import test from 'node:test';
import { ManagerDataAccessPolicy, carimboDeStatus, permissionKeyForMutation } from '../src/infra/firebase/ManagerDataAccessPolicy.js';
import { FirestoreManagerDataGateway } from '../src/infra/firebase/FirestoreManagerDataGateway.js';
import { TravasDeCategoria } from '../src/application/catalogo/TravasDeCategoria.js';
import { CAMPOS_DE_ESCRITA } from '../src/application/delivery/DeliveryByCodeUseCase.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

const actor = {
  uid: 'uid-manager',
  userId: 'store-1',
  establishmentId: 'store-1',
  hasEstablishment: true,
};

test('permite somente o caminho do estabelecimento autenticado', async () => {
  const policy = new ManagerDataAccessPolicy({ firestore: {} });

  await policy.assertRead({
    actor,
    target: { kind: 'collection', path: 'estabelecimentos/store-1/Products' },
  });
  await assert.rejects(
    policy.assertRead({
      actor,
      target: { kind: 'collection', path: 'estabelecimentos/store-2/Products' },
    }),
    (error) => error.code === 'data_access_forbidden' && error.statusCode === 403,
  );
});

test('aceita collectionGroup de conversas mesmo dentro de query', async () => {
  const policy = new ManagerDataAccessPolicy({ firestore: {} });
  await policy.assertRead({
    actor,
    target: {
      kind: 'query',
      source: { kind: 'collectionGroup', id: 'conversas' },
      constraints: [{ kind: 'where', field: 'companyId', operator: '==', value: 'store-1' }],
    },
  });
});

test('impede consulta ampla de chats sem filtro da loja', async () => {
  const policy = new ManagerDataAccessPolicy({ firestore: {} });
  await assert.rejects(
    policy.assertRead({
      actor,
      target: { kind: 'collection', path: 'Chats' },
    }),
    (error) => error.code === 'data_access_forbidden',
  );
});

test('remove campos de autenticacao e outros dados internos do perfil do cliente', () => {
  const policy = new ManagerDataAccessPolicy({ firestore: {} });
  const data = policy.sanitizeDocument('Users/client-1', {
    name: 'Cliente',
    phone: '27999999999',
    segmento: 'Fiel',
    userAuthId: 'nao-expor',
    internalFlag: true,
  });

  // AUD-01 A8: segmento sai tambem (era um so para todas as lojas).
  assert.deepEqual(data, {
    name: 'Cliente',
    phone: '27999999999',
  });
});

// ----- Trava de pedido encerrado -----

const actorComPermissao = { ...actor, permissions: { isAdmin: true, groupId: null, keys: [] } };

// Firestore de mentira: so os pedidos que a politica le para conferir loja e status.
function firestoreDePedidos(pedidos) {
  return {
    doc: (path) => ({
      async get() {
        const dados = pedidos[path];
        return { exists: Boolean(dados), data: () => dados };
      },
    }),
    collection: () => ({ doc: () => ({ async get() { return { exists: false }; } }) }),
  };
}

const pedidoNoStatus = (status, loja = 'store-1') => ({
  'PurchaseRequests/p1': { companyReference: { id: loja }, currentPurchaseStatus: `PurchaseStatus.${status}` },
});

const mudarPedido = (status, data) => new ManagerDataAccessPolicy({ firestore: firestoreDePedidos(pedidoNoStatus(status)) })
  .assertMutation({ actor: actorComPermissao, mutation: { operation: 'update', target: { path: 'PurchaseRequests/p1' }, data } });

const TROCA_PARA_ACEITO = {
  currentPurchaseStatus: 'PurchaseStatus.accepted',
  statusList: [{ purchaseStatus: 'PurchaseStatus.accepted' }],
};
const pedidoEncerrado = (error) => error.code === 'pedido_encerrado' && error.statusCode === 409;

test('troca de status de pedido giveUp para accepted e recusada', async () => {
  await assert.rejects(mudarPedido('giveUp', TROCA_PARA_ACEITO), pedidoEncerrado);
});

test('troca de status a partir de completed, denied e canceled tambem e recusada', async () => {
  for (const status of ['completed', 'denied', 'canceled']) {
    await assert.rejects(mudarPedido(status, TROCA_PARA_ACEITO), pedidoEncerrado, status);
  }
});

test('so statusList ou so currentPurchaseStatus ja contam como troca de status', async () => {
  await assert.rejects(mudarPedido('canceled', { statusList: [] }), pedidoEncerrado);
  await assert.rejects(mudarPedido('canceled', { currentPurchaseStatus: 'PurchaseStatus.accepted' }), pedidoEncerrado);
});

test('troca de status de pedido pending, accepted e deliveryRoute continua permitida', async () => {
  for (const status of ['pending', 'accepted', 'deliveryRoute']) {
    await mudarPedido(status, TROCA_PARA_ACEITO);
  }
});

test('isTest em pedido encerrado continua permitido', async () => {
  await mudarPedido('completed', { isTest: true });
  await mudarPedido('canceled', { isTest: false, isTestAccount: true });
});

test('conferenciaEntrega sozinha em pedido encerrado continua permitida', async () => {
  await mudarPedido('completed', { conferenciaEntrega: { ultimaResposta: 'entregue' } });
});

test('pedido de outra loja continua recusado como antes, mesmo encerrado', async () => {
  const policy = new ManagerDataAccessPolicy({ firestore: firestoreDePedidos(pedidoNoStatus('canceled', 'store-2')) });
  await assert.rejects(
    policy.assertMutation({
      actor: actorComPermissao,
      mutation: { operation: 'update', target: { path: 'PurchaseRequests/p1' }, data: TROCA_PARA_ACEITO },
    }),
    (error) => error.code === 'data_access_forbidden' && error.statusCode === 403,
  );
});

test('campo proibido em pedido encerrado continua dando o erro de campo, antes da trava', async () => {
  await assert.rejects(
    mudarPedido('canceled', { ...TROCA_PARA_ACEITO, price: 1 }),
    (error) => error.code === 'data_order_fields_forbidden' && error.statusCode === 403,
  );
});

// ----- Carimbo de quem trocou o status -----

const atorComNome = (userDocument) => ({ ...actorComPermissao, uid: 'uid-func', userDocument });

test('carimbo com currentPurchaseStatus grava uid, nome e status sem prefixo', () => {
  const data = { currentPurchaseStatus: 'PurchaseStatus.completed', statusList: [] };
  const carimbado = carimboDeStatus(atorComNome({ nome: 'Ana Caixa', name: 'Outro' }), data);
  assert.deepEqual(carimbado, {
    currentPurchaseStatus: 'PurchaseStatus.completed',
    statusList: [],
    statusAlteradoPor: { uid: 'uid-func', nome: 'Ana Caixa', status: 'completed' },
  });
  assert.equal(data.statusAlteradoPor, undefined, 'nao altera o objeto recebido');
});

test('carimbo so com isTest nao muda nada', () => {
  const data = { isTest: true };
  assert.equal(carimboDeStatus(atorComNome({ nome: 'Ana' }), data), data);
  const soLista = { statusList: [] };
  assert.equal(carimboDeStatus(atorComNome({ nome: 'Ana' }), soLista), soLista);
});

test('nome do carimbo cai para name, depois email, e sem nenhum fica null', () => {
  const nomeDe = (userDocument) => carimboDeStatus(
    atorComNome(userDocument),
    { currentPurchaseStatus: 'PurchaseStatus.accepted' },
  ).statusAlteradoPor.nome;
  assert.equal(nomeDe({ nome: null, name: 'Loja Centro' }), 'Loja Centro');
  assert.equal(nomeDe({ nome: null, name: null, email: 'func@loja.test' }), 'func@loja.test');
  assert.equal(nomeDe({ nome: null, name: null, email: null }), null);
  assert.equal(nomeDe(undefined), null);
});

const pedidoComCarimbo = (status, carimbo) => ({
  'PurchaseRequests/p1': {
    companyReference: { id: 'store-1' },
    currentPurchaseStatus: `PurchaseStatus.${status}`,
    ...(carimbo === undefined ? {} : { statusAlteradoPor: carimbo }),
  },
});

const erroAoMudar = async (pedidos) => {
  const policy = new ManagerDataAccessPolicy({ firestore: firestoreDePedidos(pedidos) });
  try {
    await policy.assertMutation({
      actor: actorComPermissao,
      mutation: { operation: 'update', target: { path: 'PurchaseRequests/p1' }, data: TROCA_PARA_ACEITO },
    });
  } catch (error) {
    return error;
  }
  throw new Error('a troca deveria ter sido recusada');
};

test('pedido_encerrado traz o status atual e quem colocou, quando o carimbo e desse status', async () => {
  const error = await erroAoMudar(pedidoComCarimbo('giveUp', { uid: 'u1', nome: 'Bruno', status: 'giveUp' }));
  assert.equal(error.code, 'pedido_encerrado');
  assert.equal(error.statusCode, 409);
  assert.equal(error.message, 'Este pedido ja foi encerrado e nao pode mudar de status.');
  assert.deepEqual(error.details, { status: 'giveUp', por: 'Bruno' });
});

test('details.por e null com carimbo de outro status ou sem carimbo', async () => {
  const outro = await erroAoMudar(pedidoComCarimbo('canceled', { uid: 'u1', nome: 'Bruno', status: 'deliveryRoute' }));
  assert.deepEqual(outro.details, { status: 'canceled', por: null });
  const semCarimbo = await erroAoMudar(pedidoComCarimbo('completed'));
  assert.deepEqual(semCarimbo.details, { status: 'completed', por: null });
});

test('statusAlteradoPor mandado pelo painel continua recusado', async () => {
  await assert.rejects(
    mudarPedido('accepted', {
      currentPurchaseStatus: 'PurchaseStatus.deliveryRoute',
      statusAlteradoPor: { uid: 'x', nome: 'Forjado', status: 'deliveryRoute' },
    }),
    (error) => error.code === 'data_order_fields_forbidden' && error.statusCode === 403,
  );
});

// Gateway sem Firestore real: politica de mentira que guarda o que viu, e um Firestore
// que so registra as gravacoes.
function gatewayDeMentira() {
  const registro = { politicaViu: [], gravado: [] };
  const firestore = {
    doc: (path) => ({
      path,
      async update(data) { registro.gravado.push({ path, data, via: 'update' }); },
      async set(data) { registro.gravado.push({ path, data, via: 'set' }); },
    }),
    batch: () => ({
      update: (ref, data) => registro.gravado.push({ path: ref.path, data, via: 'batch.update' }),
      set: (ref, data) => registro.gravado.push({ path: ref.path, data, via: 'batch.set' }),
      delete: () => {},
      async commit() {},
    }),
  };
  const policy = {
    async assertMutation({ mutation }) { registro.politicaViu.push(structuredClone(mutation.data)); },
  };
  return { gateway: new FirestoreManagerDataGateway({ firestore, policy }), registro };
}

test('gateway carimba o status depois da politica, em gravacao unica e em batch', async () => {
  const ator = atorComNome({ nome: 'Ana Caixa' });
  const unica = gatewayDeMentira();
  await unica.gateway.mutate({
    actor: ator,
    request: { operation: 'update', target: { path: 'PurchaseRequests/p1' }, data: { currentPurchaseStatus: 'PurchaseStatus.accepted' } },
  });
  assert.equal(unica.registro.politicaViu[0].statusAlteradoPor, undefined, 'a politica ve o dado do painel, sem carimbo');
  assert.deepEqual(unica.registro.gravado[0].data.statusAlteradoPor, { uid: 'uid-func', nome: 'Ana Caixa', status: 'accepted' });

  const lote = gatewayDeMentira();
  await lote.gateway.mutate({
    actor: ator,
    request: {
      operation: 'batch',
      operations: [
        { operation: 'update', target: { path: 'PurchaseRequests/p1' }, data: { currentPurchaseStatus: 'PurchaseStatus.completed' } },
        { operation: 'update', target: { path: 'PurchaseRequests/p2' }, data: { isTest: true } },
        { operation: 'set', target: { path: 'estabelecimentos/store-1/Stats/x' }, data: { currentPurchaseStatus: 'PurchaseStatus.completed' } },
      ],
    },
  });
  assert.equal(lote.registro.gravado[0].data.statusAlteradoPor.status, 'completed');
  assert.deepEqual(lote.registro.gravado[1].data, { isTest: true });
  assert.equal(lote.registro.gravado[2].data.statusAlteradoPor, undefined, 'fora de PurchaseRequests nao carimba');
});

// ===== Catalogo da loja (12/10/2026) =====

function politicaDoCatalogo(extra = {}) {
  const firestore = new FirestoreEmMemoria({
    'categoriasProdutos/tabacaria': { nome: 'Tabacaria', travada: true },
    'estabelecimentos/store-1/ProductSubcategories/cigarro_e_fumo': { name: 'Cigarro e Fumo', categoryId: 'tabacaria' },
    'estabelecimentos/store-1/SugestoesCategorias/ja-existe': { nome: 'Pet', estado: 'pendente' },
    ...extra,
  });
  return new ManagerDataAccessPolicy({ firestore, travas: new TravasDeCategoria({ firestore }) });
}

const mutacao = (operation, path, data, options = {}) => ({ operation, target: { kind: 'document', path }, data, options });

test('categoria avulsa e recusada: categoria nova vem do Ativar', async () => {
  const policy = politicaDoCatalogo();
  for (const colecao of ['ProductCategories', 'ProductSubcategories']) {
    await assert.rejects(
      policy.assertMutation({ actor, mutation: mutacao('set', `estabelecimentos/store-1/${colecao}/nova`, { name: 'Nova' }) }),
      (error) => error.code === 'categoria_avulsa_recusada',
    );
    await assert.rejects(
      policy.assertMutation({ actor, mutation: mutacao('set', `estabelecimentos/store-1/${colecao}/nova`, { order: 1 }, { merge: true }) }),
      (error) => error.code === 'categoria_avulsa_recusada',
    );
  }
});

test('nome de categoria nao muda pelo proxy', async () => {
  const policy = politicaDoCatalogo();
  for (const campo of ['name', 'nomeExibicao']) {
    await assert.rejects(
      policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/bebidas', { [campo]: 'Outro' }) }),
      (error) => error.code === 'categoria_nome_pelo_core',
    );
  }
  await policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/bebidas', { order: 3 }) });
});

test('categoria travada nao liga, nem a subcategoria dela', async () => {
  const policy = politicaDoCatalogo();
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/tabacaria', { isActive: true }) }),
    (error) => error.code === 'categoria_travada',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductSubcategories/cigarro_e_fumo', { isActive: true }) }),
    (error) => error.code === 'categoria_travada',
  );
  await policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/tabacaria', { isActive: false }) });
  await policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/bebidas', { isActive: true }) });
});

test('com liberacao para a loja, a travada liga', async () => {
  const policy = politicaDoCatalogo({ 'liberacoesCategorias/store-1': { liberadas: { tabacaria: { por: 'thay' } } } });
  await policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/tabacaria', { isActive: true }) });
});

test('lojista nao grava trava nem liberacao', async () => {
  const policy = politicaDoCatalogo();
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('set', 'liberacoesCategorias/store-1', { liberadas: { tabacaria: {} } }, { merge: true }) }),
    (error) => error.code === 'data_access_forbidden',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'categoriasProdutos/tabacaria', { travada: false }) }),
    (error) => error.code === 'data_access_forbidden',
  );
});

test('sugestao de categoria so nasce pendente e nao muda depois', async () => {
  const policy = politicaDoCatalogo();
  const caminho = 'estabelecimentos/store-1/SugestoesCategorias/nova';
  const sugestao = { nome: 'Pet', tipo: 'categoria', estado: 'pendente', produtos: [{ id: 'p1', nome: 'Racao' }] };
  await policy.assertMutation({ actor, mutation: mutacao('set', caminho, sugestao) });
  assert.equal(permissionKeyForMutation(mutacao('set', caminho, sugestao), 'store-1'), 'products.edit');
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('set', caminho, { ...sugestao, estado: 'aprovada' }) }),
    (error) => error.code === 'sugestao_so_pendente',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/SugestoesCategorias/ja-existe', { estado: 'aprovada' }) }),
    (error) => error.code === 'sugestao_so_criacao',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('set', 'estabelecimentos/store-1/SugestoesCategorias/ja-existe', sugestao) }),
    (error) => error.code === 'sugestao_so_criacao',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('set', caminho, { ...sugestao, decisao: { por: 'eu' } }) }),
    (error) => error.code === 'sugestao_campos_recusados',
  );
});

test('Mercearia e Todos nao desligam na loja, pelo id ou pelo nome', async () => {
  const policy = politicaDoCatalogo({ 'estabelecimentos/store-1/ProductCategories/xyz': { name: 'TODOS' } });
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/mercearia', { isActive: false }) }),
    (error) => error.code === 'catalogo_categoria_protegida',
  );
  await assert.rejects(
    policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/xyz', { isActive: false }) }),
    (error) => error.code === 'catalogo_categoria_protegida',
  );
  await policy.assertMutation({ actor, mutation: mutacao('update', 'estabelecimentos/store-1/ProductCategories/mercearia', { order: 2 }) });
});

test('C8: mudar currentPrice de produto pede products.edit_price', () => {
  const caminho = 'estabelecimentos/store-1/Products/p1';
  assert.equal(permissionKeyForMutation(mutacao('update', caminho, { currentPrice: 9.9 }), 'store-1'), 'products.edit_price');
  assert.equal(permissionKeyForMutation(mutacao('update', caminho, { name: 'Arroz' }), 'store-1'), 'products.edit');
});

test('D4: edicao de produto sem campo de preco (como a web manda sem mexer no preco) pede so products.edit', () => {
  const caminho = 'estabelecimentos/store-1/Products/p1';
  const semPreco = {
    updatedAt: { __type: 'fieldValue', operation: 'serverTimestamp' },
    name: 'Arroz', quantityInStock: 3, unityType: 'un', barCode: '789', isActive: true, tags: [], itsFeatured: false,
    shelves: [], shelvesIds: [], categoriesIds: [], subcategoriesIds: [], searchIndex: ['789'], wordKeys: ['789'],
  };
  assert.equal(permissionKeyForMutation(mutacao('update', caminho, semPreco), 'store-1'), 'products.edit');
  assert.equal(permissionKeyForMutation(mutacao('update', caminho, { ...semPreco, promotionalPrice: 5 }), 'store-1'), 'products.edit_price');
});

test('entregadores: o dono grava deliveryMenList com o celular (phone) de cada um, como hoje', async () => {
  const firestore = new FirestoreEmMemoria({ 'estabelecimentos/store-1': { name: 'Loja', deliveryMenList: [] } });
  const policy = new ManagerDataAccessPolicy({ firestore });
  const deliveryMenList = [{ id: 'e1', name: 'Carlos', phone: '27998765432' }, { id: 'e2', name: 'Bia' }];
  await policy.assertMutation({
    actor,
    mutation: { operation: 'update', target: { kind: 'document', path: 'estabelecimentos/store-1' }, data: { deliveryMenList } },
  });
  assert.equal(permissionKeyForMutation({ operation: 'update', target: { path: 'estabelecimentos/store-1' }, data: { deliveryMenList } }, 'store-1'), 'settings.edit');
});

// Cola RP-51, item 4.1: a Core nao grava valor de dinheiro no pedido. O painel so muda os campos da
// lista de pedido, e o link do entregador so os de status; total, preco, itens, frete, desconto e
// acerto da pesagem ficam com o servidor de pedidos, que arredonda a centavos. Nenhum valor, nem o
// 138.04800000000003 do total sem arredondar (RP-50), passa por aqui.
test('nenhum valor de dinheiro do pedido e gravado pela Core, nem 138.04800000000003 (RP-51, item 4.1)', async () => {
  const valores = [
    { total: 138.04800000000003 },
    { total: 138.05 },
    { price: 138.04800000000003 },
    { deliveryPrice: 4.9 },
    { discount: 10 },
    { productsCart: [{ id: 'a', price: 23.96, total: 138.04800000000003 }] },
    { purchasePayment: { paymentValue: 138.04800000000003 } },
    { devolverAoCliente: 490 },
    { receberDoCliente: 490 },
  ];
  for (const data of valores) {
    await assert.rejects(
      mudarPedido('separation', { ...TROCA_PARA_ACEITO, ...data }),
      (error) => error.code === 'data_order_fields_forbidden' && error.statusCode === 403,
      JSON.stringify(data),
    );
  }
  const dinheiro = /total|price|preco|valor|value|frete|desconto|discount|cart|payment|devolver|receber/i;
  assert.deepEqual([...CAMPOS_DE_ESCRITA].filter((campo) => dinheiro.test(campo)), []);
});
