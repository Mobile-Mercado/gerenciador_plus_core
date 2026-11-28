import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Cola 100, item 6: faixa da aba Integrador dos Logs do Gerenciador Web.
// - GET /alterados-hoje: { dia, alterados }, produtos distintos com preco, estoque ou situacao
//   mudados hoje (dia de Sao Paulo). A loja vem da conta (dono, funcionario com a permissao de ver
//   logs, ou Admin da plataforma na loja escolhida por X-Loja-Alvo).
// - GET /mes?mes=aaaa-mm (Cola 102, item 4): { mes, agora, segmentos: [{ estado, de, ate }] }, a linha do
//   tempo do mes (padrao: o mes atual de Sao Paulo).
const mesSchema = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });

export function createIntegradorRoutes({ alteradosHoje, linhaDoMes = null, requirePermission, accountForRequest }) {
  const router = Router();

  router.get('/alterados-hoje', requirePermission('logs.view'), asyncHandler(async (request, response) => {
    const conta = await accountForRequest(request);
    response.json({ data: await alteradosHoje.contar({ lojaId: conta.establishmentId }) });
  }));

  if (linhaDoMes) {
    router.get('/mes', requirePermission('logs.view'), asyncHandler(async (request, response) => {
      const { mes } = mesSchema.parse(request.query ?? {});
      const conta = await accountForRequest(request);
      response.json({ data: await linhaDoMes.ler({ lojaId: conta.establishmentId, mes: mes ?? null }) });
    }));
  }

  return router;
}
