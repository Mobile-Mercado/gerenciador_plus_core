import { Router } from 'express';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Tela Clientes do Gerenciador Web (mockup "Perfil do cliente" aprovado em 03/12). A loja vem da conta de
// quem chama, nunca do pedido. GET /:clienteId/carrinho, com a permissao "Ver clientes".
export function createClientesDaLojaRoutes({ carrinhoDoCliente, requirePermission, accountForRequest }) {
  const router = Router();
  // Thay, 03/12: quem tem cadastro e nunca comprou na loja (segmento "Sem compra").
  router.get('/sem-compra', requirePermission('clients.view'), asyncHandler(async (request, response) => {
    const { establishmentId } = await accountForRequest(request);
    response.json({ data: await carrinhoDoCliente.semCompra(establishmentId) });
  }));
  router.get('/:clienteId/carrinho', requirePermission('clients.view'), asyncHandler(async (request, response) => {
    const { establishmentId } = await accountForRequest(request);
    response.json({ data: await carrinhoDoCliente.doCliente(establishmentId, request.params.clienteId) });
  }));
  return router;
}
