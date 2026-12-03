import { Router } from 'express';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Marketing > Notificações (plano aprovado pelo Thay em 03/12), passo 2: quem recebe.
// Só com o recurso "Notificações para clientes" contratado e a permissão "Enviar notificações para
// clientes" (notifications.send; a conta da loja e o grupo Administrador, isAdmin, já passam).
export function createNotificacoesDaLojaRoutes({ publicoDasNotificacoes, recursosDaLoja = null, requirePermission, accountForRequest }) {
  const router = Router();
  const lojaComRecurso = async (request) => {
    const { establishmentId } = await accountForRequest(request);
    if (recursosDaLoja) await recursosDaLoja.exigir(establishmentId, 'notificacoesClientes');
    return establishmentId;
  };

  // Bairros e clientes que compraram na loja, para o Segmento e a busca de "Clientes escolhidos".
  router.get('/opcoes', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
    const lojaId = await lojaComRecurso(request);
    response.json({ data: await publicoDasNotificacoes.opcoes(lojaId) });
  }));

  // Contagem de "Para quem": clientes e aparelhos. Os tokens não saem do Core.
  router.post('/publico', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
    const lojaId = await lojaComRecurso(request);
    const { clientes, aparelhos } = await publicoDasNotificacoes.publico(lojaId, request.body || {});
    response.json({ data: { clientes, aparelhos } });
  }));

  return router;
}
