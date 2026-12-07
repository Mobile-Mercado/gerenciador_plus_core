import { z } from 'zod';
import {
  BLOCOS_COM_AJUSTES, BLOCOS_DA_HOME, COBRADO_EM, ESTILOS_TODAS_CATEGORIAS, FORMAS_DE_PAGAMENTO, FUNCOES_DO_APP,
  PREPOSICOES_DA_BUSCA, TEXTO_BUSCA_MAXIMO,
} from '../../domain/loja/appDoCliente.js';

// Contrato da versao 55 (cola RP-13): o que o Admin e a loja gravam para o app do cliente. Os
// limites vem de domain/loja/appDoCliente.js.

// Itens 5 e 6, so pelo Admin: interruptores sempre booleanos e os blocos da Home.
export const appDoClienteSchema = z.object({
  featureFlags: z.object(Object.fromEntries(Object.keys(FUNCOES_DO_APP).map((chave) => [chave, z.boolean().optional()]))).strict().optional(),
  aparenciaHome: z.object({
    ...Object.fromEntries(Object.entries(BLOCOS_DA_HOME).map(([bloco, { maximo }]) => [bloco, z.number().int().min(1).max(maximo).optional()])),
    preposicaoBusca: z.enum(PREPOSICOES_DA_BUSCA).optional(),
    // Thay, 07/12: texto livre do campo de busca; null volta ao texto com a preposicao.
    textoBusca: z.string().trim().max(TEXTO_BUSCA_MAXIMO).nullable().optional(),
    // Cola do Thay B57-61: estilo da tela "Todas as categorias".
    todasCategorias: z.enum(ESTILOS_TODAS_CATEGORIAS).optional(),
    // Cola do Thay (04/12), item 6: animacao de carregamento da galeria, ou null para o spinner.
    carregamento: z.object({ animacaoUrl: z.string().url().startsWith('https://').max(1000).nullable() }).strict().optional(),
    // Cola do Thay (07/12): icone "Todas" da galeria (ou null, o desenho de hoje) e os banners verticais.
    iconeTodas: z.object({ imagemUrl: z.string().url().startsWith('https://').max(1000).nullable() }).strict().optional(),
    bannersVerticais: z.object({ ativo: z.boolean() }).strict().optional(),
    // Cola B56-08 (B4.g): modelo (id em modelosAparencia ou null) e ajustes de cada bloco; as
    // faixas de cada ajuste sao conferidas no caso de uso (variacoesDaHome.js).
    ...Object.fromEntries(BLOCOS_COM_AJUSTES.flatMap((bloco) => [
      [`${bloco}Modelo`, z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).nullable().optional()],
      [`${bloco}Ajustes`, z.record(z.union([z.number(), z.string().max(20), z.boolean(), z.null()])).optional()],
    ])),
  }).strict().optional(),
}).strict();

// Pela propria loja (cola RP-58, item 2.1): so featureFlags.cuponsFiscais, sempre booleano.
export const cuponsFiscaisDaLojaSchema = z.object({
  featureFlags: z.object({ cuponsFiscais: z.boolean() }).strict(),
}).strict();

// Contrato K3 (cola RP-62): o lojista liga e desliga a Safra.
export const safraDaLojaSchema = z.object({ ligada: z.boolean() }).strict();

// Item 2: formas de pagamento, cada uma com ativa e onde e cobrada.
const formaSchema = z.object({ ativa: z.boolean().optional(), cobradoEm: z.enum(COBRADO_EM).optional() }).strict();
// Contrato K2 (cola RP-62): { formas?, entrega?: boolean }, pelo menos um dos dois.
export const formasDePagamentoSchema = z.object({
  formas: z.object(Object.fromEntries(Object.keys(FORMAS_DE_PAGAMENTO).map((forma) => [forma, formaSchema.optional()]))).strict().optional(),
  entrega: z.boolean().optional(),
}).strict().refine((corpo) => corpo.formas !== undefined || corpo.entrega !== undefined, { message: 'Informe formas ou entrega.' });
