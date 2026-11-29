import { Router } from 'express';
import { AppError } from '../../domain/errors/AppError.js';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Rotas internas chamadas pela agenda (Cloud Scheduler), sem login de pessoa: so com o token OIDC da
// conta de servico da agenda (infra/google/tokenDaAgenda.js). Sem a conta e o publico configurados, a
// rota nem existe (404).
export function createInternoRoutes({ bancoDeFotos = null, conferirAgenda = null }) {
  const router = Router();
  if (!bancoDeFotos || !conferirAgenda) return router;

  // Cola B57-28, item 10: remonta a lista pronta do Cadastro de fotos.
  router.post('/banco-de-fotos/montar', asyncHandler(async (request, response) => {
    const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!(await conferirAgenda(token))) {
      throw new AppError('Chamada recusada.', { statusCode: 403, code: 'agenda_recusada' });
    }
    response.json({ data: await bancoDeFotos.montarLista('agenda') });
  }));
  return router;
}
