import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { assertPermission } from '../../http/middlewares/requirePermission.js';
import { categoriaProtegida } from '../../domain/catalogo/categoriasProtegidas.js';
import { logger } from '../logger/logger.js';
// Lista de clientes gravada pela rotina noturna. Mesmo arquivo que a rotina usa, para a
// regra de quem e cliente nao existir em duas versoes.
import clientesDaLoja from '../../../functions/clientesDaLoja.js';

const {
  acrescentarClientes,
  clientesDosPedidos,
  lerListaDeClientes,
  participantesDeConversa,
} = clientesDaLoja;

// Trinta minutos: a lista de clientes so cresce, entao cache velho nao erra, so fica
// incompleto, e o incompleto e resolvido pela verificacao pontual de isCustomer.
const CUSTOMER_CACHE_TTL_MS = 30 * 60 * 1000;
// Teto da verificacao pontual: uma varredura por loja a cada dez minutos. Sem ele, uma
// sequencia de ids invalidos viraria uma varredura por chamada.
const VERIFICATION_TTL_MS = 10 * 60 * 1000;
// Status que contam como cancelamento do pedido: exigem requests.cancel.
// Recusar (denied) pede "Atualizar status do pedido", como no App Gerenciador (cola do Thay
// B57-18d, item 2d); cancelar e desistir continuam em "Cancelar pedido".
const CANCEL_STATUSES = new Set(['canceled', 'cancelled', 'cancelado', 'giveUp']);
// Campos de preco: a promocao (como o app gerenciador grava) pede a mesma permissao de preco.
const PRICE_FIELDS = new Set([
  'price', 'currentPrice', 'promotionPrice', 'historyPrice', 'previewPrice',
  'promotionalPrice', 'promotionStartAt', 'promotionEndAt', 'promotionSource',
]);
const PRODUCT_EDIT_COLLECTIONS = new Set(['implantacaoGrenciador', 'ProductCategories', 'ProductSubcategories', 'SugestoesCategorias']);
// Catalogo da loja (decisao do Thay de 12/10/2026): nome de categoria e subcategoria so
// muda pela rota do nome de exibicao, que formata e confere repetido.
const CATEGORIA_NOME_FIELDS = new Set(['name', 'nomeExibicao']);
// Campos aceitos na sugestao de categoria criada pelo painel.
const SUGESTAO_FIELDS = new Set([
  'nome', 'tipo', 'categoriaId', 'categoriaNome', 'observacao', 'produtos', 'produtosIds', 'quem', 'em', 'estado',
]);
const COUPON_COLLECTIONS = new Set(['Cupons', 'Campaigns']);
// Campos do documento da loja e da implantacao que so o Admin muda.
// isActive (ligar no app Mobile Supermercados) e so pelo botao do Admin.
const CAMPOS_DA_LOJA_SO_ADMIN = [
  'isActive', 'status', 'motivoRecusa', 'aprovadoPor', 'aprovadoEm', 'recusadoPor', 'recusadoEm', 'enviadoEm',
  'origemCadastro', 'cnpjConferido', 'offerColor', 'scheduling.contracted',
  // Cor do selo "-N%" (cola B57-01, item C6): so pelo Admin, como o offerColor.
  'discountBadgeColor',
  // Contrato da versao 55 (cola RP-13): interruptores do app e blocos da Home, so pelo Admin
  // (PATCH /api/admin/estabelecimentos/:lojaId/app-do-cliente).
  'featureFlags', 'aparenciaHome',
  // Aparencias (cola B56-04): conjunto de icones, Ofertas, Abertura e Primeira tela, so pelo
  // Core (rotas do Admin; o fundo de Ofertas tambem pela /api/loja/aparencia, quando liberado).
  'aparencia', 'ofertas', 'abertura', 'primeiraTela',
  // Dono da loja (RP-68, A.1): userReference so muda pelo Admin ("Corrigir acesso"), como na regra.
  'userReference',
];
// Campos da loja que so mudam pela rota do Core que valida: a retirada vai por /api/loja/entrega.
const CAMPOS_DA_LOJA_SO_PELA_ROTA = ['retirada'];
const CAMPOS_DA_IMPLANTACAO_SO_ADMIN = ['aprovacaoFormal', 'appNasLojas'];
const ALLOWED_AUTOMATIONS = new Set([
  'padronizador_nomes',
  'taggeador',
  'defenir_catsub',
]);
const ORDER_UPDATE_FIELDS = new Set([
  'currentPurchaseStatus',
  'statusList',
  'separatedAt',
  'separationChecklist',
  // Retirada: a hora em que o pedido ficou pronto, gravada junto com readyForPickup na
  // conclusao da separacao (contrato da versao 55, item 1; cola do Thay B57-18, item 6).
  'prontoParaRetirarEm',
  'deliveryPerson',
  // Codigo do link do entregador: o painel grava junto com o deliveryPerson, na mesma
  // escrita da atribuicao, e e a chave que a rota /api/entrega confere.
  'deliveryCode',
  // Conferencia de entrega: o painel pergunta ao lojista se o pedido vencido foi entregue
  // e guarda quando perguntar de novo.
  'conferenciaEntrega',
  'isTest',
  'isTestAccount',
  // Cola AUD-01, item A9: o motivo da recusa (ou do cancelamento), que o cliente recebe no app.
  // So entra junto com a troca para denied ou cancelamento (assertMotivoDaRecusa).
  'cancelReason',
]);
// Cola AUD-01, item A9: tamanho maximo do motivo da recusa, o mesmo contador da folha do web.
export const TAMANHO_DO_MOTIVO_DA_RECUSA = 500;
const STATUS_COM_MOTIVO = new Set(['denied', ...CANCEL_STATUSES]);
// Pesagem na separacao (Cola 65, item 5.3): itens com as medidas, subtotal, total e desconto.
// So entram na mesma gravacao que conclui a separacao (separationChecklist junto); sozinhos,
// continuam recusados, para o painel nao reescrever itens e valores de um pedido fora da separacao.
const CAMPOS_DA_PESAGEM = new Set(['productsCart', 'price', 'total', 'descontoNaSeparacao']);
// Status em que o pedido esta encerrado. Troca de status a partir deles e
// recusada: o clique vem de uma tela que ainda nao viu o encerramento (cliente
// desistiu, prazo de aceite venceu) e reabriria o pedido. Reabrir, se um dia for
// preciso, vira acao propria e explicita.
const STATUS_ENCERRADOS = new Set([
  'completed', 'delivered', 'denied', 'giveUp', 'return',
  'canceled', 'cancelled', 'cancelado',
]);
// Chaves aceitas dentro do mapa conferenciaEntrega. Qualquer outra e recusada.
const CONFERENCIA_FIELDS = new Set([
  'proximaEm',
  'ultimaResposta',
  'ultimaEm',
  'ultimaPor',
]);
// Mapas do documento da loja com a configuracao de pagamento (RP-60). A API mescla os dois
// (safrapay_mobile_mercado__api, companyPaymentConfig.js, normalizeGatewayConfig).
const MAPAS_DE_PAGAMENTO = ['paymentGateway', 'safrapay'];
// Caminhos dentro de safrapay que o painel publicado grava pelo proxy. Leitura de 28/10/2026
// (web origin/main 6c25a72): nenhum. Entra aqui so o que o painel passar a gravar.
const SAFRAPAY_LIBERADO_AO_PAINEL = new Set();
const USER_UPDATE_FIELDS = new Set(['segmento', 'isTestAccount']);
const BOOLEAN_MUTATION_FIELDS = new Set(['isTest', 'isTestAccount']);
const CHAT_UPDATE_FIELDS = new Set(['lastMessage', 'updatedAt']);
const SAFE_USER_FIELDS = new Set([
  'id',
  'name',
  'nome',
  'email',
  'phone',
  'telefone',
  'image',
  'segmento',
  'isTestAccount',
  // Como a pessoa entrou na conta, gravado pela syncLoginProvidersNightly. Leitura so.
  'provedoresDeLogin',
  'createAt',
  'createdAt',
  'birthDate',
  'birthday',
  'dateOfBirth',
  'dataNascimento',
  'deliveryAddressSelected',
]);

// Chave de permissao de cada escrita do proxy. Leitura nao e barrada nesta rodada.
export function permissionKeyForMutation(mutation, establishmentId) {
  const parts = pathParts(mutation?.target?.path || '');
  const data = mutation?.data && typeof mutation.data === 'object' ? mutation.data : {};
  const criando = mutation?.operation === 'set' && mutation?.options?.merge !== true;

  if (parts[0] === 'PurchaseRequests') {
    const status = String(data.currentPurchaseStatus || '').replace('PurchaseStatus.', '');
    return CANCEL_STATUSES.has(status) ? 'requests.cancel' : 'requests.update_status';
  }
  if (parts[0] === 'Users') return 'requests.update_status';
  if (parts[0] === 'Chats') return 'chat.send';
  if (parts[0] === 'AgenteVendas') return 'chat.send';

  if (parts[0] === 'estabelecimentos' && parts[1] === establishmentId) {
    const colecao = parts[2];
    // Documento da loja: campos da loja e ajustes.
    if (!colecao) return 'settings.edit';
    if (colecao === 'Products') {
      if (mutation.operation === 'delete') return 'products.delete';
      if (criando) return 'products.create';
      if (Object.keys(data).some((campo) => PRICE_FIELDS.has(campo))) return 'products.edit_price';
      if (data.isTrashed === true) return 'products.delete';
      return 'products.edit';
    }
    if (PRODUCT_EDIT_COLLECTIONS.has(colecao)) return 'products.edit';
    if (COUPON_COLLECTIONS.has(colecao)) return 'coupons.manage';
    // deliveryMenList, paymentMethods e as demais subcolecoes de ajustes.
    return 'settings.edit';
  }

  return 'settings.edit';
}

export class ManagerDataAccessPolicy {
  constructor({
    firestore,
    clock = () => Date.now(),
    // Injetavel para o teste conferir quais ids sao acrescentados: a sentinela do
    // FieldValue nao mostra o conteudo.
    arrayUnion = (valores) => FieldValue.arrayUnion(...valores),
    // Trava de categoria (TravasDeCategoria). Sem ela, o ligar nao confere trava.
    travas = null,
  }) {
    this.firestore = firestore;
    this.clock = clock;
    this.customerCache = new Map();
    this.arrayUnion = arrayUnion;
    this.travas = travas;
  }

  assertActor(actor) {
    if (!actor?.uid || !actor?.establishmentId || !actor?.hasEstablishment) {
      throw forbidden('Conta sem estabelecimento ativo.', 'data_establishment_required');
    }
  }

  async assertRead({ actor, target }) {
    this.assertActor(actor);

    const base = targetBase(target);
    if (base?.kind === 'collectionGroup') {
      if (base.id === 'conversas') return;
      throw forbidden();
    }

    const path = sourcePath(target);
    if (!path) throw invalidTarget();
    if (isSoDoCore(path)) throw forbidden();
    if (isOwnEstablishmentPath(path, actor.establishmentId)) return;
    if (isAllowedAutomation(path)) return;
    if (isSearchTermsPath(path, actor.establishmentId)) return;

    const [root] = pathParts(path);
    if (root === 'PurchaseRequests') {
      if (pathParts(path).length > 1) await this.assertOrderDocument(actor, path);
      return;
    }
    if (root === 'Users') {
      await this.assertUserPath(actor, path);
      return;
    }
    if (root === 'Chats') {
      await this.assertChatTarget(actor, target, path);
      return;
    }
    if (isAgentConversationPath(path)) {
      await this.assertAgentConversation(actor, path);
      return;
    }

    throw forbidden();
  }

  async assertMutation({ actor, mutation }) {
    this.assertActor(actor);
    const path = mutation?.target?.path;
    if (!path) throw invalidTarget();
    if (isSoDoCore(path)) throw forbidden();

    // Barreira por chave. Ator sem `permissions` e o dono, que passa em tudo.
    assertPermission(
      actor.permissions || { isAdmin: true, groupId: null, keys: [] },
      permissionKeyForMutation(mutation, actor.establishmentId),
    );

    if (isOwnEstablishmentPath(path, actor.establishmentId)) {
      await this.assertPagamentoDaLoja(actor, mutation, pathParts(path));
      await this.assertCatalogoDaLoja(actor, mutation, pathParts(path));
      await this.assertCodigoDeBarras(mutation, pathParts(path));
      return;
    }

    const [root] = pathParts(path);
    if (root === 'PurchaseRequests') {
      if (mutation.operation !== 'update') throw forbidden();
      const pedido = await this.assertOrderDocument(actor, path);
      assertOnlyFields(mutation.data, camposDoPedidoAceitos(mutation.data), 'data_order_fields_forbidden');
      assertValoresDaPesagem(mutation.data);
      assertBooleanFields(mutation.data, 'data_order_fields_forbidden');
      assertConferenciaEntrega(mutation.data);
      assertMotivoDaRecusa(mutation.data);
      assertPedidoNaoEncerrado(pedido, mutation.data);
      return;
    }

    if (root === 'Users') {
      if (mutation.operation !== 'update') throw forbidden();
      await this.assertUserPath(actor, path);
      assertOnlyFields(mutation.data, USER_UPDATE_FIELDS, 'data_user_fields_forbidden');
      assertBooleanFields(mutation.data, 'data_user_fields_forbidden');
      return;
    }

    if (root === 'Chats') {
      await this.assertChatMutation(actor, mutation, path);
      return;
    }

    if (isAgentConversationPath(path)) {
      await this.assertAgentMutation(actor, mutation, path);
      return;
    }

    throw forbidden();
  }

  // Pagamento da loja (RP-60, dossie 83): o proxy grava com o Admin SDK, que nao passa pela
  // regra do Firestore. Pelo proxy o painel nao grava nada em paymentGateway nem em safrapay
  // (credencial e escolha da credencial: merchantRef, merchantConfigId, useDefaultMerchant),
  // nem com caminho pontuado nem com o mapa inteiro, e nao apaga esses mapas gravando o
  // documento inteiro ou apagando o documento. O Admin da Mobile grava por fora do proxy, e o
  // Admin da plataforma agindo na loja (X-Loja-Alvo) passa, como em assertCamposDoAdmin.
  async assertPagamentoDaLoja(actor, mutation, parts) {
    if (actor.porAdminDaPlataforma || parts.length !== 2) return;
    if (mutation.operation !== 'delete') {
      const tocados = caminhosDaEscritaNoPagamento(mutation.data, mutation.operation === 'set' && mutation.options?.merge === true);
      if (tocados.some(caminhoDePagamentoBloqueado)) {
        throw forbidden(undefined, 'campo_de_pagamento_so_admin');
      }
    }
    const substituiTudo = mutation.operation === 'delete'
      || (mutation.operation === 'set' && mutation.options?.merge !== true);
    if (!substituiTudo) return;
    const atual = (await this.firestore.doc(parts.join('/')).get()).data() || {};
    if (MAPAS_DE_PAGAMENTO.some((mapa) => Object.hasOwn(atual, mapa))) {
      throw forbidden(undefined, 'campo_de_pagamento_so_admin');
    }
  }

  // Codigo de barras repetido (contrato K6, cola RP-62, item E.4): gravar barCode nao vazio igual ao
  // de outro produto da mesma loja (outro id, fora da lixeira: isTrashed diferente de true e sem
  // deletedAt, o mesmo filtro da web) da 409 com o nome desse produto. Vale para quem grava pelo
  // proxy, inclusive o Admin na loja. So confere ao criar o produto ou quando o barCode gravado muda
  // em relacao ao do documento atual (RP-65, B.1): produto que ja esta repetido salva normalmente
  // quando o codigo nao muda.
  async assertCodigoDeBarras(mutation, parts) {
    if (parts.length !== 4 || parts[2] !== 'Products') return;
    if (mutation.operation !== 'set' && mutation.operation !== 'update') return;
    if (!mutation.data || !Object.hasOwn(mutation.data, 'barCode')) return;
    const valor = mutation.data.barCode;
    const texto = textoDoCodigoDeBarras(valor);
    if (!texto) return;
    const atual = await this.firestore.doc(parts.join('/')).get();
    if (atual.exists && textoDoCodigoDeBarras(atual.data()?.barCode) === texto) return;
    const produtos = this.firestore.collection(parts.slice(0, 3).join('/'));
    const procurados = [...new Set([valor, texto])];
    const achados = await Promise.all(procurados.map((codigo) => produtos.where('barCode', '==', codigo).get()));
    const outro = achados.flatMap((snapshot) => snapshot.docs)
      .find((documento) => documento.id !== parts[3] && produtoNaLoja(documento.data()));
    if (!outro) return;
    const nome = String(outro.data()?.name || '').trim();
    throw new AppError(`Já existe um produto com este código de barras: ${nome}.`, {
      statusCode: 409,
      code: 'codigo_de_barras_repetido',
    });
  }

  // Categoria e subcategoria da loja nascem so pelo Ativar do Core (copia da lista padrao),
  // o nome muda so pelo nome de exibicao e categoria travada na loja nao liga. Sugestao de
  // categoria nasce pendente e nao muda pelo painel: quem decide e o Admin.
  async assertCatalogoDaLoja(actor, mutation, parts) {
    const colecao = parts[2];
    await this.assertCamposDoAdmin(actor, mutation, parts);
    if (parts.length !== 4) return;

    if (colecao === 'ProductCategories' || colecao === 'ProductSubcategories') {
      if (mutation.operation === 'set') {
        throw forbidden('Categoria nova vem da lista padrao: use Ativar.', 'categoria_avulsa_recusada');
      }
      if (mutation.operation !== 'update') return;
      if (Object.keys(mutation.data || {}).some((campo) => CATEGORIA_NOME_FIELDS.has(campo))) {
        throw forbidden('O nome muda pelo nome de exibicao.', 'categoria_nome_pelo_core');
      }
      // Mercearia e Todos sao achadas pelo nome no app: nao desligam.
      if (colecao === 'ProductCategories' && mutation.data?.isActive === false) {
        const protegidaPeloId = categoriaProtegida({ id: parts[3] });
        const nome = protegidaPeloId ? '' : (await this.firestore.doc(parts.join('/')).get()).data()?.name;
        if (protegidaPeloId || categoriaProtegida({ nome })) {
          throw forbidden('Mercearia e Todos nao desligam.', 'catalogo_categoria_protegida');
        }
      }
      if (mutation.data?.isActive === true && this.travas) {
        const categoriaId = colecao === 'ProductCategories'
          ? parts[3]
          : (await this.firestore.doc(parts.join('/')).get()).data()?.categoryId;
        if (categoriaId && await this.travas.estaTravada(actor.establishmentId, categoriaId)) {
          throw forbidden('Venda restrita. Fale com o suporte do app.', 'categoria_travada');
        }
      }
      return;
    }

    if (colecao === 'SugestoesCategorias') {
      if (mutation.operation !== 'set' || mutation.options?.merge === true) {
        throw forbidden('Sugestao so pode ser criada.', 'sugestao_so_criacao');
      }
      assertOnlyFields(mutation.data, SUGESTAO_FIELDS, 'sugestao_campos_recusados');
      if (mutation.data?.estado !== 'pendente') {
        throw forbidden('Sugestao nasce pendente.', 'sugestao_so_pendente');
      }
      if ((await this.firestore.doc(parts.join('/')).get()).exists) {
        throw forbidden('Sugestao so pode ser criada.', 'sugestao_so_criacao');
      }
    }
  }

  // Campos que so o Admin muda (rodada de 13/10/2026): situacao do pedido de loja, cor de oferta,
  // agendamento contratado e as marcas da implantacao. scheduling.enabled o lojista so liga com o
  // agendamento contratado. O admin da plataforma agindo na loja (X-Loja-Alvo) passa.
  async assertCamposDoAdmin(actor, mutation, parts) {
    if (actor.porAdminDaPlataforma || mutation.operation === 'delete') return;
    const ehLoja = parts.length === 2;
    const ehPipeline = parts.length === 4 && parts[2] === 'implantacaoGrenciador';
    if (!ehLoja && !ehPipeline) return;
    const tocados = caminhosTocados(mutation.data, mutation.operation === 'update');
    const proibidos = ehLoja ? CAMPOS_DA_LOJA_SO_ADMIN : CAMPOS_DA_IMPLANTACAO_SO_ADMIN;
    if (tocados.some((caminho) => proibidos.some((campo) => caminho === campo || caminho.startsWith(`${campo}.`) || campo.startsWith(`${caminho}.`)))) {
      throw forbidden('Este campo muda só pelo Admin.', 'campo_so_admin');
    }
    if (ehLoja && tocados.some((caminho) => CAMPOS_DA_LOJA_SO_PELA_ROTA.some((campo) => caminho === campo || caminho.startsWith(`${campo}.`)))) {
      throw forbidden('Este campo muda pela tela de Entregas.', 'campo_so_pela_rota');
    }
    // Gravar o documento inteiro (set sem merge) apagaria os campos do Admin que ja existem.
    if (mutation.operation === 'set' && mutation.options?.merge !== true) {
      const atual = (await this.firestore.doc(parts.join('/')).get()).data() || {};
      if (proibidos.some((campo) => campo.split('.').reduce((valor, parte) => valor?.[parte], atual) !== undefined)) {
        throw forbidden('Este campo muda só pelo Admin.', 'campo_so_admin');
      }
    }
    if (ehLoja && tocados.some((caminho) => caminho === 'scheduling.enabled')) {
      const loja = await this.firestore.doc(parts.join('/')).get();
      if (loja.data()?.scheduling?.contracted !== true) {
        throw forbidden('O agendamento não está contratado para esta loja.', 'agendamento_nao_contratado');
      }
    }
  }

  async scopeQuery({ actor, target, queryReference }) {
    const path = sourcePath(target);
    const [root] = pathParts(path);

    if (root === 'PurchaseRequests' && !hasWhere(target, 'companyReference', actor.establishmentId)) {
      return queryReference.where(
        'companyReference',
        '==',
        this.firestore.collection('estabelecimentos').doc(actor.establishmentId),
      );
    }

    if (targetBase(target)?.kind === 'collectionGroup'
      && targetBase(target)?.id === 'conversas'
      && !hasWhere(target, 'companyId', actor.establishmentId)) {
      return queryReference.where('companyId', '==', actor.establishmentId);
    }

    return queryReference;
  }

  async filterDocuments({ actor, target, documents }) {
    const path = sourcePath(target);
    const [root] = pathParts(path);

    // Cliente da loja, participante de conversa com ela, ou o proprio dono. Quem so
    // conversou volta com os mesmos campos de sempre: a peneira do sanitizeDocument nao
    // muda.
    if (root === 'Users' && pathParts(path).length === 1) {
      const legiveis = await this.getReadableUserIds(actor);
      return documents.filter((document) => (
        document.id === actor.userId || legiveis.has(document.id)
      ));
    }

    if (root === 'PurchaseRequests') {
      this.rememberCustomersFromOrders(actor, documents, isCompleteOrderScope(target));
    }

    return documents;
  }

  sanitizeDocument(path, data) {
    const parts = pathParts(path);
    if (parts[0] !== 'Users' || parts.length !== 2) return data;

    return Object.fromEntries(
      Object.entries(data || {}).filter(([key]) => SAFE_USER_FIELDS.has(key)),
    );
  }

  async assertOrderDocument(actor, path) {
    const snapshot = await this.firestore.doc(path).get();
    if (!snapshot.exists || establishmentIdFromOrder(snapshot.data()) !== actor.establishmentId) {
      throw forbidden('Pedido nao pertence ao estabelecimento autenticado.');
    }
    return snapshot.data();
  }

  async assertUserPath(actor, path) {
    const parts = pathParts(path);
    if (parts.length === 1) return;

    const userId = parts[1];
    if (userId === actor.userId) return;
    if (!(await this.isCustomer(actor, userId))) {
      throw forbidden('Cliente nao pertence ao estabelecimento autenticado.');
    }
  }

  async assertChatTarget(actor, target, path) {
    const parts = pathParts(path);
    if (parts.length === 1) {
      if (!hasChatOwnershipFilter(target, actor.establishmentId)) throw forbidden();
      return;
    }
    await this.assertChatDocument(actor, parts[1]);
  }

  async assertChatDocument(actor, chatId) {
    const snapshot = await this.firestore.collection('Chats').doc(chatId).get();
    if (!snapshot.exists || !chatBelongsTo(snapshot.data(), actor.establishmentId)) {
      throw forbidden('Conversa nao pertence ao estabelecimento autenticado.');
    }
    return snapshot.data();
  }

  async assertChatMutation(actor, mutation, path) {
    const parts = pathParts(path);
    if (parts.length === 2 && mutation.operation === 'set') {
      const senderId = referenceId(mutation.data?.senderId);
      const receiverId = referenceId(mutation.data?.receiverId);
      if (senderId !== actor.establishmentId && receiverId !== actor.establishmentId) throw forbidden();
      const customerId = senderId === actor.establishmentId ? receiverId : senderId;
      if (!(await this.isCustomer(actor, customerId))) throw forbidden();
      return;
    }

    await this.assertChatDocument(actor, parts[1]);
    if (parts.length === 2) {
      if (mutation.operation !== 'update') throw forbidden();
      assertOnlyFields(mutation.data, CHAT_UPDATE_FIELDS, 'data_chat_fields_forbidden');
      return;
    }

    if (parts[2] !== 'Messages' || parts.length !== 4 || mutation.operation !== 'set') {
      throw forbidden();
    }
    if (referenceId(mutation.data?.senderId) !== actor.establishmentId) {
      throw forbidden('O remetente da mensagem deve ser o estabelecimento autenticado.');
    }
  }

  async assertAgentConversation(actor, path) {
    const conversationPath = agentConversationDocumentPath(path);
    if (!conversationPath) throw forbidden();
    const snapshot = await this.firestore.doc(conversationPath).get();
    if (!snapshot.exists || String(snapshot.data()?.companyId || '') !== actor.establishmentId) {
      throw forbidden('Conversa do agente nao pertence ao estabelecimento autenticado.');
    }
  }

  async assertAgentMutation(actor, mutation, path) {
    await this.assertAgentConversation(actor, path);
    const parts = pathParts(path);
    const isMessage = parts.at(-2) === 'mensagens' && parts.length >= 6;
    if (isMessage) {
      if (mutation.operation !== 'set' || mutation.data?.role !== 'assistant') throw forbidden();
      return;
    }

    if (mutation.operation !== 'update') throw forbidden();
    assertOnlyFields(
      mutation.data,
      new Set(['updatedAt', 'totalMensagens']),
      'data_agent_fields_forbidden',
    );
  }

  // Cliente ou participante de conversa com a loja. A lista de clientes nunca e palavra
  // final para negar: id fora dela dispara uma verificacao pontual, com teto de uma
  // varredura por loja a cada dez minutos.
  async isCustomer(actor, userId) {
    if (!userId) return false;
    const ids = await this.getCustomerIds(actor);
    if (ids.has(userId)) return true;
    return this.verifyCustomer(actor, userId);
  }

  // Procura o id nos tres caminhos, pedido, Chats e conversas, no maximo uma vez por loja a
  // cada dez minutos. O que achar entra na memoria e e acrescentado ao documento por
  // arrayUnion.
  async verifyCustomer(actor, userId) {
    const cached = this.customerCache.get(actor.establishmentId);
    const agora = this.clock();
    if (cached?.verifiedAt && agora - cached.verifiedAt < VERIFICATION_TTL_MS) return false;

    const ids = await this.varrerQuemPodeLer(this.storeReference(actor.establishmentId));
    const encontrado = ids.has(userId);
    const atual = cached?.ids || new Set();
    ids.forEach((id) => atual.add(id));
    this.customerCache.set(actor.establishmentId, {
      ids: atual,
      loadedAt: agora,
      verifiedAt: agora,
      complete: true,
    });

    if (encontrado) {
      try {
        await acrescentarClientes({
          storeRef: this.storeReference(actor.establishmentId),
          ids: [userId],
          arrayUnion: this.arrayUnion,
        });
      } catch (error) {
        // Documento ainda nao criado pela rotina noturna: a memoria ja basta para esta
        // chamada, e a rotina da noite grava o id.
      }
    }
    return encontrado;
  }

  // Quem a loja pode ler em Users: cliente dela mais participante de conversa com ela, ja
  // na mesma forma de id que Users usa. A uniao e a traducao acontecem na rotina da
  // madrugada (clientesDaLoja.js); aqui so se le o resultado. Usado pelo filterDocuments e
  // pelo getScopedUsers do gateway, para os dois caminhos responderem o mesmo.
  async getReadableUserIds(actor) {
    return this.getCustomerIds(actor);
  }

  storeReference(establishmentId) {
    return this.firestore.collection('estabelecimentos').doc(establishmentId);
  }

  // Le a lista gravada pela rotina noturna (clientesDaLoja.js). Indice ausente ou bloco
  // faltando caem na varredura direta, como era antes.
  async getCustomerIds(actor) {
    const cached = this.customerCache.get(actor.establishmentId);
    if (cached?.complete && this.clock() - cached.loadedAt < CUSTOMER_CACHE_TTL_MS) {
      return cached.ids;
    }

    const storeRef = this.storeReference(actor.establishmentId);
    const lista = await lerListaDeClientes({ storeRef });
    // Documento ausente ou bloco faltando: faz o que fazia antes da rotina existir, que e
    // varrer os pedidos e perguntar pelas conversas. Mais caro, e so acontece enquanto a
    // rotina da madrugada nao tiver rodado.
    let ids;
    if (lista.ids) {
      ids = new Set(lista.ids);
    } else {
      // Uma linha por entrada no recuo, que acontece na renovacao do cache, nao por
      // requisicao. Sem isso, o dia em que a rotina noturna parar passa em silencio.
      logger.warn('data_customer_list_fallback', {
        establishmentId: actor.establishmentId,
        motivo: lista.motivo,
        degradado: 'uid de cadastro antigo nao e traduzido no recuo',
      });
      ids = await this.varrerQuemPodeLer(storeRef);
    }

    this.customerCache.set(actor.establishmentId, {
      ids,
      loadedAt: this.clock(),
      verifiedAt: cached?.verifiedAt,
      complete: true,
      origem: lista.ids ? 'documento' : `recuo:${lista.motivo}`,
    });
    return ids;
  }

  // Caminho de recuo e de verificacao pontual: pedidos mais as tres consultas de conversa.
  //
  // ATENCAO: este conjunto e DEGRADADO em relacao ao da rotina noturna. Ele nao traduz uid
  // do Authentication para id de documento em Users, porque traduzir exige ler Users
  // inteiro, 709 leituras, e isso nao pode acontecer no caminho da requisicao. Resultado:
  // enquanto o recuo vale, participante de conversa com cadastro antigo nao volta. E o
  // mesmo comportamento de antes da rotina existir, e cada entrada no recuo e registrada no
  // log para nao acontecer em silencio.
  //
  // Fora daqui, a politica nao consulta Chats nem conversas: quem faz isso e a rotina da
  // madrugada, uma vez por noite.
  async varrerQuemPodeLer(storeRef) {
    const [dosPedidos, deConversa] = await Promise.all([
      clientesDosPedidos({ db: this.firestore, storeRef }),
      participantesDeConversa({ db: this.firestore, storeRef }),
    ]);
    return new Set([...dosPedidos.ids, ...deConversa.deChats, ...deConversa.doAgente]);
  }

  rememberCustomersFromOrders(actor, documents, complete = false) {
    const cached = this.customerCache.get(actor.establishmentId);
    const ids = cached?.ids || new Set();
    documents.forEach((document) => {
      const id = clientIdFromOrder(document.data());
      if (id) ids.add(id);
    });
    this.customerCache.set(actor.establishmentId, {
      ids,
      loadedAt: this.clock(),
      complete: cached?.complete || complete,
    });
  }
}

function targetBase(target) {
  return target?.kind === 'query' ? targetBase(target.source) : target;
}

function sourcePath(target) {
  return targetBase(target)?.path || '';
}

function pathParts(path) {
  return String(path || '').split('/').filter(Boolean);
}

// Caminhos de campo que a escrita mexe. No update, a chave (com ponto ou nao) troca o campo
// inteiro; no set, mapas aninhados viram caminhos com ponto.
function caminhosTocados(data, ehUpdate) {
  const caminhos = [];
  const visitar = (valor, prefixo) => {
    Object.entries(valor || {}).forEach(([chave, item]) => {
      const caminho = prefixo ? `${prefixo}.${chave}` : chave;
      const mapa = item && typeof item === 'object' && !Array.isArray(item) && !item.__managerDataType && !item.methodName;
      if (!ehUpdate && mapa && Object.keys(item).length) visitar(item, caminho);
      else caminhos.push(caminho);
    });
  };
  visitar(data && typeof data === 'object' ? data : {}, '');
  return caminhos;
}

// Subcolecoes da loja que so as rotas proprias do Core leem e gravam (validacao e permissao
// delas): o celular dos entregadores (entregadoresPrivado, 17/10/2026) e o computador registrado do
// integrador (IntegradorDaLoja, cola 65, item 4.11: so o Admin da plataforma libera a troca), os acessos
// conectados (SessoesWeb e IpsNomeados, item 5.10: o IP so aparece no Admin) e os pedidos prontos para o
// caixa (ReturnSales, itens 5.13 e 4.21: o reenvio ao Linear passa pela rota do Core, uma vez so por pedido;
// a venda tem dado do cliente). Aparelhos por usuario (AparelhosDoUsuario, 03/12): so o dono pela rota
// do Core muda "Permitir mais de um aparelho". Historico das notificacoes para clientes (NotificacoesClientes,
// 03/12): so pela rota do Core, com a permissao de enviar. O BFF nunca passa.
const SUBCOLECOES_SO_DO_CORE = new Set(['entregadoresPrivado', 'IntegradorDaLoja', 'SessoesWeb', 'IpsNomeados', 'ReturnSales', 'MotivosDaSeparacao', 'LinhaDoIntegrador', 'AparelhosDoUsuario', 'NotificacoesClientes']);

function isSoDoCore(path) {
  const parts = pathParts(path);
  return parts[0] === 'estabelecimentos' && SUBCOLECOES_SO_DO_CORE.has(parts[2]);
}

function ehMapaSimples(valor) {
  return valor !== null && typeof valor === 'object' && Object.getPrototypeOf(valor) === Object.prototype;
}

// Caminhos que a escrita toca, para a trava de pagamento (RP-60). No update cada chave e um caminho pontuado e um mapa no valor
// troca o mapa inteiro. No set com merge os mapas se mesclam, entao o caminho desce ate a folha.
function caminhosDaEscritaNoPagamento(data, mesclando) {
  const caminhos = [];
  const descer = (valor, prefixo) => {
    if (mesclando && ehMapaSimples(valor) && Object.keys(valor).length) {
      Object.entries(valor).forEach(([chave, item]) => descer(item, `${prefixo}.${chave}`));
      return;
    }
    caminhos.push(prefixo);
  };
  Object.entries(data || {}).forEach(([chave, valor]) => descer(valor, chave));
  return caminhos;
}

function caminhoDePagamentoBloqueado(caminho) {
  const [mapa, ...resto] = String(caminho).split('.').map((parte) => parte.replace(/`/g, ''));
  if (mapa === 'paymentGateway') return true;
  if (mapa !== 'safrapay') return false;
  const dentro = resto.join('.');
  return !dentro || ![...SAFRAPAY_LIBERADO_AO_PAINEL]
    .some((liberado) => dentro === liberado || dentro.startsWith(`${liberado}.`));
}

function produtoNaLoja(produto = {}) {
  return produto?.isTrashed !== true && !produto?.deletedAt;
}

// barCode como texto (sem espacos nas pontas; numero vira texto); vazio ou de outro tipo, ''.
function textoDoCodigoDeBarras(valor) {
  if (typeof valor === 'string') return valor.trim();
  return Number.isFinite(valor) ? String(valor) : '';
}

function isOwnEstablishmentPath(path, establishmentId) {
  const parts = pathParts(path);
  return parts[0] === 'estabelecimentos' && parts[1] === establishmentId;
}

function isAllowedAutomation(path) {
  const parts = pathParts(path);
  return parts.length === 2 && parts[0] === 'Automacoes' && ALLOWED_AUTOMATIONS.has(parts[1]);
}

function isSearchTermsPath(path, establishmentId) {
  const parts = pathParts(path);
  return (
    parts[0] === 'Agentes'
      && parts[1] === 'AgenteVendas'
      && parts[2] === 'TermosBuscadosPorEstabelecimento'
      && parts[3] === establishmentId
      && parts[4] === 'termos'
  ) || (
    parts[0] === 'AgenteVendas'
      && parts[1] === establishmentId
      && parts[2] === 'termosBuscados'
  );
}

function isAgentConversationPath(path) {
  const parts = pathParts(path);
  return (
    parts[0] === 'Agentes'
      && parts[1] === 'AgenteVendas'
      && parts[2] === 'Usuarios'
      && parts[4] === 'conversas'
  ) || (
    parts[0] === 'AgenteVendas'
      && parts[2] === 'conversas'
  );
}

function agentConversationDocumentPath(path) {
  const parts = pathParts(path);
  if (parts[0] === 'Agentes' && parts[1] === 'AgenteVendas' && parts[2] === 'Usuarios') {
    if (parts[4] !== 'conversas' || !parts[5]) return null;
    return parts.slice(0, 6).join('/');
  }
  if (parts[0] === 'AgenteVendas') {
    if (parts[2] !== 'conversas' || !parts[3]) return null;
    return parts.slice(0, 4).join('/');
  }
  return null;
}

function hasWhere(target, field, expectedReferenceId) {
  return allWhereConstraints(target).some((constraint) => {
    if (constraint.field !== field || constraint.operator !== '==') return false;
    return referenceId(constraint.value) === expectedReferenceId;
  });
}

function hasChatOwnershipFilter(target, establishmentId) {
  if (target?.kind !== 'query') return false;
  return (target.constraints || []).some((constraint) => (
    constraint?.kind === 'where'
      &&
    (constraint.field === 'senderId' || constraint.field === 'receiverId')
      && constraint.operator === '=='
      && referenceId(constraint.value) === establishmentId
  ));
}

function allWhereConstraints(target) {
  if (target?.kind !== 'query') return [];
  return (target.constraints || []).flatMap(flattenWhere);
}

function isCompleteOrderScope(target) {
  if (target?.kind !== 'query') return true;
  return !(target.constraints || []).some((constraint) => {
    if (constraint?.kind === 'limit' || constraint?.kind === 'startAfter') return true;
    if (constraint?.kind !== 'where') return false;
    return constraint.field !== 'companyReference';
  });
}

function flattenWhere(constraint) {
  if (constraint?.kind === 'where') return [constraint];
  if (constraint?.kind === 'or') return (constraint.filters || []).flatMap(flattenWhere);
  return [];
}

function establishmentIdFromOrder(data = {}) {
  return referenceId(data.companyReference || data.companyRef || data.companyId);
}

function clientIdFromOrder(data = {}) {
  return referenceId(
    data.clientId
      || data.customerId
      || data.userId
      || data.clientReference
      || data.customerReference
      || data.userReference
      || data.client?.id
      || data.customer?.id
      || data.user?.id,
  );
}

function chatBelongsTo(data = {}, establishmentId) {
  return referenceId(data.senderId) === establishmentId
    || referenceId(data.receiverId) === establishmentId;
}

function referenceId(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.split('/').filter(Boolean).at(-1) || value;
  if (value.id) return String(value.id);
  if (value.path) return String(value.path).split('/').filter(Boolean).at(-1) || '';
  return '';
}

function camposDoPedidoAceitos(data) {
  if (!Object.hasOwn(data || {}, 'separationChecklist')) return ORDER_UPDATE_FIELDS;
  return new Set([...ORDER_UPDATE_FIELDS, ...CAMPOS_DA_PESAGEM]);
}

// price e total da pesagem vem do navegador: so numeros finitos e nao negativos (cola do Thay
// B57-18d, item 2b). O desconto segue como o web grava.
function assertValoresDaPesagem(data) {
  for (const campo of ['price', 'total']) {
    if (!Object.hasOwn(data || {}, campo)) continue;
    const valor = data[campo];
    if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0) {
      throw forbidden('A alteração contém campos não permitidos.', 'data_order_valores_invalidos');
    }
  }
}

function assertOnlyFields(data, allowed, code) {
  const fields = Object.keys(data || {});
  if (!fields.length || fields.some((field) => !allowed.has(field))) {
    throw forbidden('A alteração contém campos não permitidos.', code);
  }
}

// Dentro de conferenciaEntrega so entram as quatro chaves da conferencia: proximaEm,
// ultimaResposta, ultimaEm e ultimaPor. O mapa inteiro e recusado se trouxer outra.
//
// A conferencia tambem vai sozinha na escrita: ela e anotacao do painel sobre uma pergunta
// feita ao lojista, e misturar status na mesma gravacao esconderia mudanca de status dentro
// de uma anotacao. Status e statusList continuam valendo normalmente quando vao sem ela.
function assertConferenciaEntrega(data) {
  const conferencia = data?.conferenciaEntrega;
  if (conferencia === undefined) return;
  const outros = Object.keys(data || {}).filter((campo) => campo !== 'conferenciaEntrega');
  if (outros.length) {
    throw forbidden('A alteração contém campos não permitidos.', 'data_order_fields_forbidden');
  }
  const ehMapa = conferencia !== null
    && typeof conferencia === 'object'
    && !Array.isArray(conferencia);
  const invalida = !ehMapa
    || Object.keys(conferencia).some((campo) => !CONFERENCIA_FIELDS.has(campo));
  if (invalida) {
    throw forbidden('A alteração contém campos não permitidos.', 'data_order_fields_forbidden');
  }
}

// Cola AUD-01, item A9: cancelReason so vai junto com a recusa (denied) ou o cancelamento, como
// texto de 1 a TAMANHO_DO_MOTIVO_DA_RECUSA caracteres (sem contar os espacos das pontas).
function assertMotivoDaRecusa(data) {
  if (!Object.hasOwn(data || {}, 'cancelReason')) return;
  const motivo = data.cancelReason;
  const status = String(data.currentPurchaseStatus || '').replace(/^PurchaseStatus\./, '');
  const valido = typeof motivo === 'string'
    && motivo.trim().length > 0
    && motivo.trim().length <= TAMANHO_DO_MOTIVO_DA_RECUSA
    && motivo.length <= TAMANHO_DO_MOTIVO_DA_RECUSA * 2
    && STATUS_COM_MOTIVO.has(status);
  if (!valido) {
    throw forbidden('A alteração contém campos não permitidos.', 'data_order_fields_forbidden');
  }
}

// Troca de status so passa em pedido que ainda nao esta encerrado. Usa o pedido que
// assertOrderDocument ja leu; isTest e conferenciaEntrega sozinhos seguem livres.
function assertPedidoNaoEncerrado(pedido, data) {
  const trocaStatus = Object.hasOwn(data || {}, 'currentPurchaseStatus')
    || Object.hasOwn(data || {}, 'statusList');
  if (!trocaStatus) return;
  const statusAtual = String(pedido?.currentPurchaseStatus || '').replace(/^PurchaseStatus\./, '');
  if (STATUS_ENCERRADOS.has(statusAtual)) {
    // Quem encerrou so vale se o carimbo e do status atual: carimbo de um status
    // anterior, ou status gravado fora do painel, nao diz quem encerrou.
    const carimbo = pedido?.statusAlteradoPor;
    throw new AppError('Este pedido ja foi encerrado e nao pode mudar de status.', {
      statusCode: 409,
      code: 'pedido_encerrado',
      details: {
        status: statusAtual,
        por: carimbo?.status === statusAtual ? carimbo?.nome ?? null : null,
      },
    });
  }
}

// Carimbo de quem trocou o status, gravado pelo Core junto com currentPurchaseStatus.
// Fica fora de ORDER_UPDATE_FIELDS de proposito: o painel nao pode manda-lo.
export function carimboDeStatus(actor, data) {
  if (typeof data?.currentPurchaseStatus !== 'string') return data;
  const usuario = actor?.userDocument;
  return {
    ...data,
    statusAlteradoPor: {
      uid: actor?.uid,
      nome: usuario?.nome || usuario?.name || usuario?.email || null,
      status: data.currentPurchaseStatus.replace(/^PurchaseStatus\./, ''),
    },
  };
}

// isTest e isTestAccount so aceitam true ou false.
function assertBooleanFields(data, code) {
  const invalid = Object.entries(data || {})
    .some(([field, value]) => BOOLEAN_MUTATION_FIELDS.has(field) && typeof value !== 'boolean');
  if (invalid) {
    throw forbidden('A alteração contém campos não permitidos.', code);
  }
}

function invalidTarget() {
  return new AppError('Destino de dados invalido.', {
    statusCode: 400,
    code: 'data_target_invalid',
  });
}

function forbidden(message = 'Acesso aos dados solicitado nao permitido.', code = 'data_access_forbidden') {
  return new AppError(message, { statusCode: 403, code });
}
