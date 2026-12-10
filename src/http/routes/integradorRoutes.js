import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Cola 100, item 6: faixa da aba Integrador dos Logs do Gerenciador Web.
// - GET /alterados-hoje: { dia, alterados }, produtos distintos com preco, estoque ou situacao
//   mudados hoje (dia de Sao Paulo). A loja vem da conta (dono, funcionario com a permissao de ver
//   logs, ou Admin da plataforma na loja escolhida por X-Loja-Alvo).
// - GET /mes?mes=aaaa-mm (Cola 102, item 4): { mes, agora, segmentos: [{ estado, de, ate }] }, a linha do
//   tempo do mes (padrao: o mes atual de Sao Paulo).
// - GET /alterados-hoje?dia=aaaa-mm-dd (Cola 103, item 2): o mesmo numero para um dia passado (lista
//   "Hoje" e cabecalho de cada dia nos Logs). Sem o dia: hoje.
// - GET /agora (Cola 104, item 3): { estado, desde, em }, o estado agora gravado pela funcao da linha;
//   com "sem_arquivo", `desde` e a hora do ultimo arquivo do Linear (faixa "Sem arquivo do Linear desde").
// - GET /ultimas-24h (cola AUD-01, item A36): { desde, produtos, precos, estoques, desativados,
//   ultimaAtualizacao }, os numeros do card "Integrador · 24 h" da Home, sem o corte de 500 da rota de
//   dados. Pede "Ver inicio" (dashboard.view), a chave da Home.
const diaSchema = z.object({ dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const mesSchema = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });

export function createIntegradorRoutes({ alteradosHoje, linhaDoMes = null, integrador24h = null, requirePermission, accountForRequest }) {
  const router = Router();

  router.get('/alterados-hoje', requirePermission('logs.view'), asyncHandler(async (request, response) => {
    const { dia } = diaSchema.parse(request.query ?? {});
    const conta = await accountForRequest(request);
    response.json({ data: await alteradosHoje.contar({ lojaId: conta.establishmentId, dia: dia ?? null }) });
  }));

  if (linhaDoMes) {
    router.get('/mes', requirePermission('logs.view'), asyncHandler(async (request, response) => {
      const { mes } = mesSchema.parse(request.query ?? {});
      const conta = await accountForRequest(request);
      response.json({ data: await linhaDoMes.ler({ lojaId: conta.establishmentId, mes: mes ?? null }) });
    }));

    router.get('/agora', requirePermission('logs.view'), asyncHandler(async (request, response) => {
      const conta = await accountForRequest(request);
      response.json({ data: await linhaDoMes.estadoAgora({ lojaId: conta.establishmentId }) });
    }));
  }

  if (integrador24h) {
    router.get('/ultimas-24h', requirePermission('dashboard.view'), asyncHandler(async (request, response) => {
      const conta = await accountForRequest(request);
      response.json({ data: await integrador24h.contar({ lojaId: conta.establishmentId }) });
    }));
  }

  return router;
}
