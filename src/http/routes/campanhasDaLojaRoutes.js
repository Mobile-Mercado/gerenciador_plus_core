import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';
import { ipDoCliente } from '../ipDoCliente.js';
import { createCouponSchema } from './couponRoutes.js';

// AUD-01 A7: Marketing > Campanhas. POST /:campanhaId/enviar { cupom } envia a campanha ja gravada pelo
// painel: cupom pessoal e mensagem no chat para cada cliente da audiencia, com o progresso (alcance e
// enviados) gravado na campanha. A loja vem da conta de quem chama, como em /api/coupons; a permissao e
// a de cupons (cria cupom) e o recurso Cupons precisa estar ligado.
const campanhaIdSchema = z.object({ campanhaId: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/) });
const corpoSchema = z.object({ cupom: z.record(z.unknown()) });

// O modelo do cupom passa pela mesma validacao de POST /api/coupons (com um codigo so para validar);
// codigo, cliente e campanha sao do Core.
function modeloDoCupom(cupom) {
  const { code: _codigo, targetClientId: _cliente, campaignId: _campanha, ...resto } = createCouponSchema.parse({ ...cupom, code: 'CAMP100' });
  return resto;
}

export function createCampanhasDaLojaRoutes({ envioDaCampanha, requirePermission, accountForRequest, recursosDaLoja = null, sessoesWeb = null }) {
  const router = Router();
  router.post('/:campanhaId/enviar', requirePermission('coupons.manage'), asyncHandler(async (request, response) => {
    const { campanhaId } = campanhaIdSchema.parse(request.params);
    const { cupom } = corpoSchema.parse(request.body ?? {});
    const modelo = modeloDoCupom(cupom);
    const conta = await accountForRequest(request);
    const lojaId = conta.establishmentId;
    if (recursosDaLoja) await recursosDaLoja.exigir(lojaId, 'cupons');
    const sessaoId = String(request.headers['x-sessao'] || '').trim() || null;
    const computador = sessoesWeb && sessaoId ? await sessoesWeb.computador({ lojaId, sessaoId }) : null;
    const resultado = await envioDaCampanha.enviar({
      lojaId,
      campanhaId,
      cupom: modelo,
      actorUid: request.auth.uid,
      actorNome: conta.nome || request.auth?.name || null,
      origem: {
        sessaoId,
        computador: computador?.nome || null,
        ip: ipDoCliente(request),
        navegador: String(request.headers['user-agent'] || '').slice(0, 300) || null,
      },
    });
    response.json({ data: resultado });
  }));
  return router;
}
