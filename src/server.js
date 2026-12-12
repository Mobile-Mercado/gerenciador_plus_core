import { createApp } from './app.js';
import { GenerateAiResponseUseCase } from './application/ai/GenerateAiResponseUseCase.js';
import { GetDailyHomeOverviewUseCase } from './application/ai/GetDailyHomeOverviewUseCase.js';
import { GetManagerSession } from './application/auth/GetManagerSession.js';
import { AdministradoresDaPlataforma } from './application/admin/AdministradoresDaPlataforma.js';
import { DadosDoAdmin } from './application/admin/DadosDoAdmin.js';
import { EntregaDaLoja } from './application/admin/EntregaDaLoja.js';
import { JornadaDeEntrada } from './application/admin/JornadaDeEntrada.js';
import { Franquias } from './application/admin/Franquias.js';
import { LojaNoAdmin } from './application/admin/LojaNoAdmin.js';
import { PedidosDeLoja } from './application/admin/PedidosDeLoja.js';
import { SugestoesDosClientes } from './application/admin/SugestoesDosClientes.js';
import { CadastroDeLoja } from './application/cadastro/CadastroDeLoja.js';
import { ClienteDaPlataforma } from './application/cadastro/ClienteDaPlataforma.js';
import { ImagensDaLoja } from './application/cadastro/ImagensDaLoja.js';
import { JornadaDoCadastro } from './application/cadastro/JornadaDoCadastro.js';
import { LimiteDeTentativas } from './application/cadastro/LimiteDeTentativas.js';
import { BannersDaLoja } from './application/loja/BannersDaLoja.js';
import { BannerComIa } from './application/loja/BannerComIa.js';
import { RecursosDaLoja } from './application/loja/RecursosDaLoja.js';
import { LeadsDeProspeccao } from './application/admin/LeadsDeProspeccao.js';
import { AppDoClienteDaLoja } from './application/loja/AppDoClienteDaLoja.js';
import { AparenciaDaLoja } from './application/loja/AparenciaDaLoja.js';
import { ConjuntosDeIcones } from './application/admin/ConjuntosDeIcones.js';
import { IconesComIa } from './application/admin/IconesComIa.js';
import { AparenciaDaHome } from './application/admin/AparenciaDaHome.js';
import { BannersNoAdmin } from './application/admin/BannersNoAdmin.js';
import { BancoDeFotos } from './application/admin/BancoDeFotos.js';
import { criarConferenciaDaAgenda } from './infra/google/tokenDaAgenda.js';
import { EntregadoresDaLoja } from './application/loja/EntregadoresDaLoja.js';
import { MotivosDaSeparacao } from './application/loja/MotivosDaSeparacao.js';
import { FormasDePagamento } from './application/loja/FormasDePagamento.js';
import { FirestoreRest } from './infra/firebase/FirestoreRest.js';
import { CatalogoDaLoja } from './application/catalogo/CatalogoDaLoja.js';
import { ManageCatalogoPadrao } from './application/catalogo/ManageCatalogoPadrao.js';
import { TravasDeCategoria } from './application/catalogo/TravasDeCategoria.js';
import { ManageCoupons } from './application/coupons/ManageCoupons.js';
import { ManageManagerData } from './application/data/ManageManagerData.js';
import { DeliveryByCodeUseCase } from './application/delivery/DeliveryByCodeUseCase.js';
import { RecalculateCategoryCountsUseCase } from './application/stats/RecalculateCategoryCountsUseCase.js';
import { ImportProductsFromCsvUseCase } from './application/implantacao/ImportProductsFromCsvUseCase.js';
import { ManageImplantationPipelines } from './application/implantacao/ManageImplantationPipelines.js';
import { UpdateImplantationApprovalUseCase } from './application/implantacao/UpdateImplantationApprovalUseCase.js';
import { ManageWebNotifications } from './application/notifications/ManageWebNotifications.js';
import { env } from './config/env.js';
import { FirebaseWebNotificationGateway } from './infra/firebase/FirebaseWebNotificationGateway.js';
import { FirebasePushDosClientes } from './infra/firebase/FirebasePushDosClientes.js';
import { MidiaDasNotificacoes } from './application/loja/MidiaDasNotificacoes.js';
import { FirestoreDailyAiInsightRepository } from './infra/firebase/FirestoreDailyAiInsightRepository.js';
import { FirestoreCouponRepository } from './infra/firebase/FirestoreCouponRepository.js';
import { FirestoreEstablishmentAccessRepository } from './infra/firebase/FirestoreEstablishmentAccessRepository.js';
import { FirestoreManagerDataGateway } from './infra/firebase/FirestoreManagerDataGateway.js';
import { FirestorePlatformAdminRepository } from './infra/firebase/FirestorePlatformAdminRepository.js';
import { FirestoreUsoIaRepository } from './infra/firebase/FirestoreUsoIaRepository.js';
import { FirestoreWebNotificationTokenRepository } from './infra/firebase/FirestoreWebNotificationTokenRepository.js';
import { ManagerDataAccessPolicy } from './infra/firebase/ManagerDataAccessPolicy.js';
import {
  getFirebaseAppCheck, getFirebaseAuth, getFirestoreDb, getStorageBucket,
} from './infra/firebase/firebaseAdmin.js';
import { registrarAcaoDoAdmin } from './infra/firebase/registroDoAdmin.js';
import { FirestoreHistoricoDoProdutoRepository } from './infra/firebase/FirestoreHistoricoDoProdutoRepository.js';
import { HistoricoDoProduto } from './application/produtos/HistoricoDoProduto.js';
import { ProdutosForaDoApp } from './application/produtos/ProdutosForaDoApp.js';
import { RupturaDosProdutos } from './application/produtos/RupturaDosProdutos.js';
import { FirestoreRupturaDosProdutosRepository } from './infra/firebase/FirestoreRupturaDosProdutosRepository.js';
import { FirestoreProdutosForaDoAppRepository } from './infra/firebase/FirestoreProdutosForaDoAppRepository.js';
import { FirestoreIntegradorDaLojaRepository } from './infra/firebase/FirestoreIntegradorDaLojaRepository.js';
import { IntegradorDaLoja } from './application/admin/IntegradorDaLoja.js';
import { CarrinhoDoCliente } from './application/loja/CarrinhoDoCliente.js';
import { SessoesWeb, criarCidadeDoIp } from './application/sessoes/SessoesWeb.js';
import { FirestoreSessoesWebRepository } from './infra/firebase/FirestoreSessoesWebRepository.js';
import { RetornoDav } from './application/retornoDav/RetornoDav.js';
import { FirestoreRetornoDavRepository } from './infra/firebase/FirestoreRetornoDavRepository.js';
import { AlteradosHoje } from './application/integrador/AlteradosHoje.js';
import { FirestoreAlteradosHojeRepository } from './infra/firebase/FirestoreAlteradosHojeRepository.js';
import { LinhaDoMes } from './application/integrador/LinhaDoMes.js';
import { FirestoreLinhaDoMesRepository } from './infra/firebase/FirestoreLinhaDoMesRepository.js';
import { BrasilApiCnpj } from './infra/cnpj/BrasilApiCnpj.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { InstalacoesDosApps } from './application/admin/InstalacoesDosApps.js';
import { MaisVendidosDaLoja } from './application/app/MaisVendidosDaLoja.js';
import { AberturasDoApp } from './application/app/AberturasDoApp.js';
import { AlertasDoAdmin } from './application/admin/AlertasDoAdmin.js';
import { conferenciasDoChecklist } from './application/admin/ConferenciasDoChecklist.js';
import { criarFontesDeInstalacoes } from './infra/relatorios/fontesDeInstalacoes.js';
import { createAdminAuditMiddleware } from './http/middlewares/adminAudit.js';
import { createAiGateway } from './infra/ai/createAiGateway.js';
import { logger } from './infra/logger/logger.js';

const aiGateway = createAiGateway(env);

const firestore = getFirestoreDb();
const generateAiResponseUseCase = new GenerateAiResponseUseCase({
  aiGateway,
  usoIaRepository: new FirestoreUsoIaRepository({ firestore }),
  logger,
});
const accessRepository = new FirestoreEstablishmentAccessRepository({ firestore });
const platformAdminRepository = new FirestorePlatformAdminRepository({ firestore });
const getManagerSession = new GetManagerSession({ accessRepository, platformAdminRepository });
// Trava de categoria (lista padrao + liberacao por loja), com cache de cinco minutos.
const travas = new TravasDeCategoria({ firestore });
const dataPolicy = new ManagerDataAccessPolicy({ firestore, travas });
const manageManagerData = new ManageManagerData({
  accessRepository,
  gateway: new FirestoreManagerDataGateway({ firestore, policy: dataPolicy }),
});
const getDailyHomeOverviewUseCase = new GetDailyHomeOverviewUseCase({
  accessRepository,
  insightRepository: new FirestoreDailyAiInsightRepository({ firestore }),
  generateAiResponseUseCase,
});
const importProductsFromCsvUseCase = new ImportProductsFromCsvUseCase({
  firestore,
  travas,
});
const manageImplantationPipelines = new ManageImplantationPipelines({
  firestore,
});
const manageWebNotifications = new ManageWebNotifications({
  tokenRepository: new FirestoreWebNotificationTokenRepository({ firestore }),
  gateway: new FirebaseWebNotificationGateway(),
  accessRepository,
});
const updateImplantationApprovalUseCase = new UpdateImplantationApprovalUseCase({
  manageImplantationPipelines,
  manageWebNotifications,
  logger,
});
const manageCoupons = new ManageCoupons({
  couponRepository: new FirestoreCouponRepository({ firestore }),
  accessRepository,
});
const recalculateCategoryCountsUseCase = new RecalculateCategoryCountsUseCase({
  firestore,
  accessRepository,
});
const deliveryByCodeUseCase = new DeliveryByCodeUseCase({ firestore });
const manageCatalogoPadrao = new ManageCatalogoPadrao({
  firestore,
  travas,
  bucket: getStorageBucket(env.STORAGE_BUCKET),
});
const catalogoDaLoja = new CatalogoDaLoja({ firestore, travas });
// Cadastro de loja pelo servidor e Admin completo (rodada de 13/10/2026).
const firebaseAuth = getFirebaseAuth();
const imagensDaLoja = new ImagensDaLoja({ firestore, bucket: getStorageBucket(env.STORAGE_BUCKET) });
const limitesDoCadastro = new LimiteDeTentativas({ firestore });
// Jornada do cadastro (funil do Admin): eventos e rascunhos do app, por instalacao.
const jornadaDoCadastro = new JornadaDoCadastro({ firestore, limites: limitesDoCadastro });
const cadastroDeLoja = new CadastroDeLoja({
  firestore,
  auth: firebaseAuth,
  consultaCnpj: new BrasilApiCnpj(),
  limites: limitesDoCadastro,
  imagens: imagensDaLoja,
  jornada: jornadaDoCadastro,
});
// Conjuntos de icones e o criador com IA (Thay, 27/11), que le os icones de referencia daqui.
const conjuntosDeIcones = new ConjuntosDeIcones({ firestore, bucket: getStorageBucket(env.STORAGE_BUCKET) });
const app = createApp({
  cadastroDeLoja,
  jornadaDoCadastro,
  // Abertura com o app logado: reconhece o lojista que ja e cliente (corte dos acessos do Admin).
  clienteDaPlataforma: new ClienteDaPlataforma({ verificarToken: (token) => firebaseAuth.verifyIdToken(token), accessRepository }),
  jornadaDeEntrada: new JornadaDeEntrada({ firestore }),
  entregaDaLoja: new EntregaDaLoja({ firestore }),
  appDoClienteDaLoja: new AppDoClienteDaLoja({ firestore }),
  // Aparencias (cola B56-04): conjuntos de icones, Ofertas e Abertura.
  conjuntosDeIcones,
  iconesComIa: new IconesComIa({ apiKey: env.OPENAI_API_KEY, firestore, conjuntosDeIcones }),
  aparenciaDaLoja: new AparenciaDaLoja({ firestore, bucket: getStorageBucket(env.STORAGE_BUCKET) }),
  // Cola B56-08: variacoes, modelos e padroes da Inicio, e os banners da loja pelo Admin.
  aparenciaDaHome: new AparenciaDaHome({ firestore }),
  bannersNoAdmin: new BannersNoAdmin({
    firestore,
    bucket: getStorageBucket(env.STORAGE_BUCKET),
    restFirestore: new FirestoreRest({ projectId: env.FIRESTORE_PROJECT_ID }),
  }),
  formasDePagamento: new FormasDePagamento({ firestore }),
  // Cola B57-23 e B57-23a: Cadastro de fotos do Admin (abas Fora do banco e Atualizacoes dos lojistas).
  bancoDeFotos: new BancoDeFotos({ firestore, bucket: getStorageBucket(env.STORAGE_BUCKET), Timestamp }),
  // Cola B57-28, item 10: agenda que remonta a lista do Cadastro de fotos (desligada sem as duas variaveis).
  conferirAgenda: criarConferenciaDaAgenda({ conta: env.BANCO_DE_FOTOS_AGENDA_CONTA, publico: env.BANCO_DE_FOTOS_AGENDA_PUBLICO }),
  entregadoresDaLoja: new EntregadoresDaLoja({ firestore }),
  motivosDaSeparacao: new MotivosDaSeparacao({ firestore }),
  verificarAppCheck: (token) => getFirebaseAppCheck().verifyToken(token),
  imagensDaLoja,
  pedidosDeLoja: new PedidosDeLoja({ firestore, auth: firebaseAuth, jornada: jornadaDoCadastro }),
  lojaNoAdmin: new LojaNoAdmin({
    firestore, auth: firebaseAuth, accessRepository, imagens: imagensDaLoja,
    // Fotos da loja excluida (cola B57-20, item 2b): o mesmo bucket das imagens da loja.
    bucket: getStorageBucket(env.STORAGE_BUCKET),
  }),
  franquias: new Franquias({ firestore }),
  administradores: new AdministradoresDaPlataforma({ firestore, auth: firebaseAuth }),
  dadosDoAdmin: new DadosDoAdmin({ firestore }),
  firestore,
  registrarAcaoDoAdmin: (registro) => registrarAcaoDoAdmin(firestore, registro),
  // Banners com IA e recursos contratados (Thay, 03/12).
  bannerComIa: new BannerComIa({ apiKey: env.OPENAI_API_KEY, firestore, bucket: getStorageBucket(env.STORAGE_BUCKET) }),
  recursosDaLoja: new RecursosDaLoja({ firestore }),
  leadsDeProspeccao: new LeadsDeProspeccao({ firestore }),
  pushDosClientes: new FirebasePushDosClientes(),
  // Cola B57-196b: foto da notificação e som da loja, no mesmo bucket das imagens da loja.
  midiaDasNotificacoes: new MidiaDasNotificacoes({ firestore, bucket: getStorageBucket(env.STORAGE_BUCKET) }),
  bannersDaLoja: new BannersDaLoja({
    firestore,
    bucket: getStorageBucket(env.STORAGE_BUCKET),
    restFirestore: new FirestoreRest({ projectId: env.FIRESTORE_PROJECT_ID }),
  }),
  manageCatalogoPadrao,
  catalogoDaLoja,
  carrinhoDoCliente: new CarrinhoDoCliente({ firestore, auth: firebaseAuth }),
  platformAdminRepository,
  adminAuditMiddleware: createAdminAuditMiddleware({ firestore }),
  sugestoesDosClientes: new SugestoesDosClientes({ firestore }),
  // Tela Instalacoes do Admin: leitura dos Stats/instalacoesApp e o "Atualizar agora".
  // Cola B57-03c, item 5: mais vendidos da loja nos ultimos 30 dias, para o app usuario.
  maisVendidosDaLoja: new MaisVendidosDaLoja({ firestore }),
  // Cola B57-77, item 9: aberturas do app usuario (registro e totais por loja, cliente e aparelho).
  aberturasDoApp: new AberturasDoApp({ firestore, FieldValue }),
  // Cola 65, item 3.5: historico do produto, lido do Log das acoes da equipe (AcoesEquipe).
  // Cola 65, item 4.11: "Trocar o computador do integrador" pelo Admin da plataforma.
  integradorDaLoja: new IntegradorDaLoja({ repositorio: new FirestoreIntegradorDaLojaRepository({ firestore }) }),
  // Item 5.10: Acessos conectados (sessao por navegador, X-Sessao e tela no Admin).
  sessoesWeb: new SessoesWeb({ repositorio: new FirestoreSessoesWebRepository({ firestore }), cidadeDoIp: criarCidadeDoIp() }),
  sessoesWebPublicadoEm: env.SESSOES_WEB_PUBLICADO_EM,
  // Itens 5.13 e 4.21: Retorno DAV nos Logs e Reenviar ao Linear.
  retornoDav: new RetornoDav({ repositorio: new FirestoreRetornoDavRepository({ firestore }) }),
  // Cola 100, item 6: "Alterados hoje" da aba Integrador (produtos distintos do dia).
  alteradosHoje: new AlteradosHoje({ repositorio: new FirestoreAlteradosHojeRepository({ firestore }) }),
  // Cola 102, item 4: linha do tempo do mes do integrador (gravada pela funcao registrarLinhaDoIntegrador).
  linhaDoMes: new LinhaDoMes({ repositorio: new FirestoreLinhaDoMesRepository({ firestore }) }),
  historicoDoProduto: new HistoricoDoProduto({ repositorio: new FirestoreHistoricoDoProdutoRepository({ firestore, auth: firebaseAuth }) }),
  // Cola 65, item 5.1: painel "Produtos fora do app" da tela Produtos do Gerenciador Web.
  produtosForaDoApp: new ProdutosForaDoApp({ repositorio: new FirestoreProdutosForaDoAppRepository({ firestore }) }),
  rupturaDosProdutos: new RupturaDosProdutos({ repositorio: new FirestoreRupturaDosProdutosRepository({ firestore }) }),
  // Cola B57-03c, item 8: aba Alertas do Admin, com as conferencias dos itens 3, 6 e 14.
  alertasDoAdmin: new AlertasDoAdmin({ firestore, conferencias: conferenciasDoChecklist({ firestore }) }),
  instalacoesDosApps: new InstalacoesDosApps({
    firestore,
    FieldValue,
    fontes: criarFontesDeInstalacoes({
      projeto: env.INSTALACOES_PROJETO,
      contaDeServico: env.INSTALACOES_CONTA_DE_SERVICO,
      bucket: env.PLAY_REPORTS_BUCKET,
      segredo: env.APPLE_RELATORIOS_SEGREDO,
      issuerId: env.APPLE_ISSUER_ID,
      keyId: env.APPLE_KEY_ID,
    }),
  }),
  accessRepository,
  generateAiResponseUseCase,
  getDailyHomeOverviewUseCase,
  importProductsFromCsvUseCase,
  manageImplantationPipelines,
  updateImplantationApprovalUseCase,
  manageWebNotifications,
  manageCoupons,
  getManagerSession,
  manageManagerData,
  recalculateCategoryCountsUseCase,
  deliveryByCodeUseCase,
});

const server = app.listen(env.PORT, () => {
  logger.info('backend_started', {
    port: env.PORT,
    env: env.NODE_ENV,
    aiProvider: aiGateway.provider,
    model: aiGateway.model,
    firebaseAuthRequired: env.REQUIRE_FIREBASE_AUTH,
  });
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

function shutdown() {
  logger.info('backend_stopping');
  server.close(() => {
    logger.info('backend_stopped');
    process.exit(0);
  });
}
