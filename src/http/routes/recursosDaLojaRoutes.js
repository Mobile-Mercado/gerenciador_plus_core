import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Ajustes > Plano e cobranca (Thay, 03/12): os recursos da loja, o "Contratar" e o uso do mes.
const idSchema = z.object({ recursoId: z.string().min(1).max(60).regex(/^[A-Za-z]+$/) });

export function createRecursosDaLojaRoutes({ recursosDaLoja, requirePermission, accountForRequest }) {
  const router = Router();

  router.get('/', asyncHandler(async (request, response) => {
    const { establishmentId } = await accountForRequest(request);
    const [recursos, uso] = await Promise.all([recursosDaLoja.listar(establishmentId), recursosDaLoja.usoDoMes(establishmentId)]);
    response.json({ data: { recursos, uso } });
  }));

  router.post('/:recursoId/contratar', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
    const { recursoId } = idSchema.parse(request.params);
    const { establishmentId } = await accountForRequest(request);
    const ator = { uid: request.auth?.uid || null, email: request.auth?.email || null };
    response.json({ data: await recursosDaLoja.contratar(establishmentId, recursoId, ator) });
  }));

  return router;
}
