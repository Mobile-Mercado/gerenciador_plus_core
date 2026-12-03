import { Router } from 'express';
import { asyncHandler } from '../middlewares/asyncHandler.js';
import { nomeDoComputadorNaLoja } from '../../infra/firebase/nomeDoComputador.js';

// Marketing > Notificações (plano aprovado pelo Thay em 03/12), passo 2: quem recebe.
// Só com o recurso "Notificações para clientes" contratado e a permissão "Enviar notificações para
// clientes" (notifications.send; a conta da loja e o grupo Administrador, isAdmin, já passam).
export function createNotificacoesDaLojaRoutes({ publicoDasNotificacoes, envioDasNotificacoes = null, recursosDaLoja = null, requirePermission, accountForRequest }) {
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

  // Passo 3: o envio, um por vez, com o id gerado pela tela. Devolve clientes, aparelhos e entregues.
  if (envioDasNotificacoes) {
    router.post('/envios', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
      const lojaId = await lojaComRecurso(request);
      const conta = await accountForRequest(request);
      const computador = await nomeDoComputadorNaLoja(envioDasNotificacoes.firestore, lojaId, request.headers['x-sessao']);
      response.json({ data: await envioDasNotificacoes.enviar(lojaId, request.body || {}, { conta, computador }) });
    }));
  }

  return router;
}
