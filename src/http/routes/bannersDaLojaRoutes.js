import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';
import { AppError } from '../../domain/errors/AppError.js';
import { corpoDeImagem } from '../middlewares/corpoDeImagem.js';
import { alterarBannerSchema } from './aparenciaSchema.js';

// Banners da loja pelo Gerenciador (rodada de 13/10/2026): o corpo e a imagem ja recortada pelo
// painel (1080 x 500) e o periodo vai na consulta (?inicio=...&fim=..., ISO). O Core grava como o
// app gerenciador grava, com image.size em decimal.
const periodoSchema = z.object({ inicio: z.string().min(1).max(40), fim: z.string().min(1).max(40) });
const idSchema = z.object({ bannerId: z.string().min(1).max(120).regex(/^[^/]+$/) });
// Pausar ou Retomar um banner da loja da sessao (15/10/2026), com a mesma permissao de editar banner.
const situacaoSchema = z.object({ acao: z.enum(['pausar', 'retomar']) });

// Cola B57-07 (tela Loja, banners por tipo): Principal, Vertical e Popup, com os limites, as medidas e
// o peso do Admin (BannersNoAdmin). "Abaixo do vertical" nao aparece nesta tela. A loja vem da conta
// da requisicao; gravar pede settings.edit, a mesma chave dos banners de hoje.
export const TIPOS_DA_TELA_LOJA = Object.freeze(['principal', 'vertical', 'popup']);
const novoPorTipoSchema = z.object({ tipo: z.enum(TIPOS_DA_TELA_LOJA), inicio: z.string().min(1).max(40), fim: z.string().min(1).max(40) });
const levaParaSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('nada') }).strict(),
  // Cola B57-10, item B2: "Ofertas" (grava destino: 'ofertas').
  z.object({ tipo: z.literal('ofertas') }).strict(),
  // Cola B57-11c, item 6: ids vazio e o "Pronto" sem nenhum produto a venda; mudarDestino so aceita
  // quando nenhum dos gravados esta a venda.
  z.object({ tipo: z.literal('produtos'), ids: z.array(z.string().min(1).max(120).regex(/^[^/]+$/)).max(100) }).strict(),
  z.object({ tipo: z.literal('categoria'), id: z.string().min(1).max(120).regex(/^[^/]+$/) }).strict(),
]);
const alterarNaLojaSchema = alterarBannerSchema.extend({ levaPara: levaParaSchema.optional() }).strict();

// Banners com IA e Galeria (mockup aprovado em 03/12).
const gerarComIaSchema = z.object({
  modo: z.enum(['ajustar', 'completar', 'criar', 'melhorar']),
  tipo: z.enum(['principal', 'popup']).default('principal'),
  qualidade: z.enum(['low', 'medium', 'high']).default('medium'),
  detalhes: z.string().max(400).optional().default(''),
  imagemBase64: z.string().max(4_000_000).optional(),
  produtoId: z.string().min(1).max(120).regex(/^[^/]+$/).optional(),
  tema: z.string().max(400).optional().default(''),
  posicao: z.enum(['esquerda', 'centro', 'direita']).optional().default('centro'),
  // Mockup de 03/12: lugar da logo, referencia de estilo e "melhorar" um banner ja adicionado (pelo id).
  logo: z.enum(['grandeEsquerda', 'grandeCentro', 'grandeDireita', 'cantoEsquerdo', 'cantoDireito', 'sem']).optional().default('cantoDireito'),
  referenciaBase64: z.string().max(4_000_000).optional(),
  bannerId: z.string().min(1).max(120).regex(/^[^/]+$/).optional(),
}).strict();
const usarDaGaleriaSchema = z.object({ tipo: z.enum(['principal', 'popup']), inicio: z.string().min(1).max(40), fim: z.string().min(1).max(40) }).strict();
// Janela "Editar banner" (mockup aprovado em 03/12): a opcao da IA troca a imagem do banner aberto.
const substituirSchema = z.object({ substituir: z.string().min(1).max(128).regex(/^[^/]+$/) }).strict();
const atorDaLoja = (request) => ({ uid: request.auth?.uid || null, email: request.auth?.email || null, nome: request.auth?.name || null });

export function createBannersDaLojaRoutes({ bannersDaLoja, bannersPorTipo = null, bannerComIa = null, recursosDaLoja = null, requirePermission, accountForRequest }) {
  const router = Router();

  if (bannerComIa) {
    // Sem o recurso contratado (ou em bonus), a loja nao gera (409, recurso_nao_contratado).
    const exigirRecurso = async (lojaId) => { if (recursosDaLoja) await recursosDaLoja.exigir(lojaId, 'bannersComIa'); };

    router.post('/ia/gerar', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const { bannerId, ...pedido } = gerarComIaSchema.parse(request.body || {});
      const { establishmentId } = await accountForRequest(request);
      await exigirRecurso(establishmentId);
      // "Melhorar": a imagem e o tipo vem do proprio banner da loja (nunca de uma URL enviada).
      if (pedido.modo === 'melhorar') {
        if (!bannerId || !bannersPorTipo) throw new AppError('Escolha o banner.', { statusCode: 400, code: 'banner_ia_sem_banner' });
        const banner = await bannersPorTipo.ler(establishmentId, bannerId);
        if (!['principal', 'popup'].includes(banner.tipo)) throw new AppError('Este tipo de banner não tem ajuste com IA.', { statusCode: 400, code: 'banner_ia_tipo' });
        pedido.imagemUrl = banner.imagemUrl;
        pedido.tipo = banner.tipo;
      }
      response.json({ data: await bannerComIa.gerar(establishmentId, pedido, atorDaLoja(request)) });
    }));

    router.get('/galeria', asyncHandler(async (request, response) => {
      const { establishmentId } = await accountForRequest(request);
      response.json({ data: await bannerComIa.galeria(establishmentId) });
    }));

    router.delete('/galeria/:bannerId', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const { bannerId } = idSchema.parse(request.params);
      const { establishmentId } = await accountForRequest(request);
      response.json({ data: await bannerComIa.removerDaGaleria(establishmentId, bannerId) });
    }));

    // "Usar": a imagem da galeria vira um banner do tipo escolhido, pelo mesmo caminho do "Criar novo".
    if (bannersPorTipo) {
      router.post('/galeria/:bannerId/usar', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
        const { bannerId } = idSchema.parse(request.params);
        if (request.body?.substituir !== undefined) {
          const { substituir } = substituirSchema.parse(request.body);
          const { establishmentId } = await accountForRequest(request);
          const { conteudo } = await bannerComIa.imagemDaGaleria(establishmentId, bannerId);
          const resultado = await bannersPorTipo.trocarImagem(establishmentId, substituir, conteudo, 'image/jpeg');
          response.json({ data: resultado.banner });
          return;
        }
        const { tipo, inicio, fim } = usarDaGaleriaSchema.parse(request.body || {});
        const { establishmentId } = await accountForRequest(request);
        if (tipo === 'popup' && recursosDaLoja) await recursosDaLoja.exigir(establishmentId, 'popup');
        const { conteudo } = await bannerComIa.imagemDaGaleria(establishmentId, bannerId);
        const banner = await bannersPorTipo.criar(establishmentId, tipo, conteudo, 'image/jpeg', { inicio, fim }, { noLimite: 'desligar', exigirDestino: true });
        response.status(201).json({ data: banner });
      }));
    }
  }

  if (bannersPorTipo) {
    // Os banners da loja por tipo, com ligados sobre o limite (sem os encerrados, como o Admin).
    router.get('/por-tipo', asyncHandler(async (request, response) => {
      const { establishmentId } = await accountForRequest(request);
      const lista = await bannersPorTipo.listar(establishmentId);
      const tipos = Object.fromEntries(TIPOS_DA_TELA_LOJA.map((tipo) => [tipo, lista.tipos[tipo]]));
      response.json({ data: { ...lista, tipos } });
    }));

    // Cola B57-10, item B1: os destinos com conteudo para o "Leva para" (as categorias que o app mostra
    // e que tem produto a venda).
    router.get('/por-tipo/destinos', asyncHandler(async (request, response) => {
      const { establishmentId } = await accountForRequest(request);
      response.json({ data: { categorias: await bannersPorTipo.categoriasComConteudo(establishmentId) } });
    }));

    // Cola B57-07b, item 13 (parte C): os encerrados de Principal, Vertical e Popup, e o "Usar de novo".
    router.get('/por-tipo/encerrados', asyncHandler(async (request, response) => {
      const { establishmentId } = await accountForRequest(request);
      const lista = await bannersPorTipo.encerrados(establishmentId);
      response.json({ data: lista.filter((banner) => TIPOS_DA_TELA_LOJA.includes(banner.tipo)) });
    }));

    router.post('/por-tipo/:bannerId/usar-de-novo', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const { bannerId } = idSchema.parse(request.params);
      const { establishmentId } = await accountForRequest(request);
      response.json({ data: (await bannersPorTipo.usarDeNovo(establishmentId, bannerId)).banner });
    }));

    // "Criar novo": o tipo no limite cria o banner desligado. Cola B57-10, item B3: o banner nasce sem
    // "Leva para", entao nasce desligado (so liga com destino).
    router.post('/por-tipo', requirePermission('settings.edit'), corpoDeImagem, asyncHandler(async (request, response) => {
      const { tipo, inicio, fim } = novoPorTipoSchema.parse(request.query);
      const { establishmentId } = await accountForRequest(request);
      // Recursos contratados (Thay, 03/12): popup so com o recurso Popup ligado.
      if (tipo === 'popup' && recursosDaLoja) await recursosDaLoja.exigir(establishmentId, 'popup');
      const banner = await bannersPorTipo.criar(establishmentId, tipo, request.body, request.headers['content-type'], { inicio, fim }, { noLimite: 'desligar', exigirDestino: true });
      response.status(201).json({ data: banner });
    }));

    // Lapis: troca a imagem, na medida do tipo.
    router.put('/por-tipo/:bannerId/imagem', requirePermission('settings.edit'), corpoDeImagem, asyncHandler(async (request, response) => {
      const { bannerId } = idSchema.parse(request.params);
      const { establishmentId } = await accountForRequest(request);
      const resultado = await bannersPorTipo.trocarImagem(establishmentId, bannerId, request.body, request.headers['content-type']);
      response.json({ data: resultado.banner });
    }));

    // Faixa de edicao: "Quando", "Leva para", "Contador" e "Ligado" (ligar alem do limite: 409). Cola
    // B57-10, item B3: ligar sem "Leva para" e recusado (409, banner_sem_destino); um destino enviado
    // junto com o "Ligado" grava antes, para o ligar ja ver o destino. Cola B57-11, item A6: tirar o
    // destino ({ tipo: 'nada' }) e recusado (409, banner_sem_destino) antes de gravar qualquer campo, e
    // o produto que nao esta a venda e recusado como produto nao encontrado (404).
    router.patch('/por-tipo/:bannerId', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const { bannerId } = idSchema.parse(request.params);
      const { levaPara, ...campos } = alterarNaLojaSchema.parse(request.body || {});
      const { establishmentId } = await accountForRequest(request);
      let banner = null;
      if (levaPara) banner = (await bannersPorTipo.mudarDestino(establishmentId, bannerId, levaPara, { exigirDestino: true })).banner;
      if (Object.keys(campos).length) banner = (await bannersPorTipo.alterar(establishmentId, bannerId, campos, { exigirDestino: true })).banner;
      if (!banner) banner = await bannersPorTipo.ler(establishmentId, bannerId);
      response.json({ data: banner });
    }));

    // Lixeira (a tela confirma antes).
    router.delete('/por-tipo/:bannerId', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const { bannerId } = idSchema.parse(request.params);
      const { establishmentId } = await accountForRequest(request);
      response.json({ data: await bannersPorTipo.apagar(establishmentId, bannerId) });
    }));
  }

  router.post('/', requirePermission('settings.edit'), corpoDeImagem, asyncHandler(async (request, response) => {
    const periodo = periodoSchema.parse(request.query);
    const { establishmentId } = await accountForRequest(request);
    response.status(201).json({ data: await bannersDaLoja.criar(establishmentId, request.body, periodo) });
  }));

  router.put('/:bannerId', requirePermission('settings.edit'), corpoDeImagem, asyncHandler(async (request, response) => {
    const periodo = periodoSchema.parse(request.query);
    const { bannerId } = idSchema.parse(request.params);
    const { establishmentId } = await accountForRequest(request);
    response.json({ data: await bannersDaLoja.editar(establishmentId, bannerId, request.body, periodo) });
  }));

  router.patch('/:bannerId/situacao', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
    const { bannerId } = idSchema.parse(request.params);
    const { acao } = situacaoSchema.parse(request.body || {});
    const { establishmentId } = await accountForRequest(request);
    response.json({ data: await bannersDaLoja.mudarSituacao(establishmentId, bannerId, acao) });
  }));

  return router;
}
