import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middlewares/asyncHandler.js';
import { ipDoCliente } from '../ipDoCliente.js';
import { MOTIVO_DESCONECTADO, MOTIVO_RECUSADO } from '../../application/sessoes/SessoesWeb.js';
import { navegadorDoAgente, sistemaDoAgente } from '../../domain/sessoes/navegadorDoAgente.js';

// Item 5.10 "Acessos conectados", lado da loja (Gerenciador Web). A loja vem da conta de quem chama
// (accountForRequest), nunca do corpo.
// - POST /registrar { sessaoId?, versaoDoSistema?, retrato?, nome? }: { sessaoId, nome, nomeAutomatico }
//   (sessaoId null para conta sem loja, que nao entra na lista). Navegador e sistema saem do User-Agent.
//   nome: o nome guardado no navegador (cola B57-18l, item 2); invalido e ignorado.
// - POST /sinal: a cada 30 s; sessao encerrada responde 401 sessao_encerrada.
// - PATCH /nome { nome }: "Nome deste computador" na primeira entrada. Sem uso desde a cola B57-18l,
//   item 2 (a janela saiu); fica para abas antigas abertas.
const registrarSchema = z.object({
  sessaoId: z.string().max(64).nullable().optional(),
  versaoDoSistema: z.string().max(32).nullable().optional(),
  retrato: z.string().max(64).nullable().optional(),
  nome: z.string().max(200).nullable().optional(),
  // Thay, 10/12: os navegadores apareciam como "Navegador · Sistema desconhecido"; o User-Agent do
  // navegador vai tambem no corpo e entra quando o do cabecalho nao identifica nada.
  userAgent: z.string().max(512).nullable().optional(),
});
const nomeSchema = z.object({ nome: z.string().max(200) });
const aparelhoSchema = z.object({ sessaoId: z.string().min(1).max(64) });
const permitirSchema = z.object({ uid: z.string().min(1).max(128), permitir: z.boolean() });

// O do cabecalho, quando identifica navegador ou sistema; senao o que o navegador mandou no corpo.
export function agenteDoNavegador(doCabecalho, doCorpo) {
  const cabecalho = String(doCabecalho || '');
  const conhecido = navegadorDoAgente(cabecalho) !== 'Navegador' || sistemaDoAgente(cabecalho) !== 'Sistema desconhecido';
  return conhecido || !doCorpo ? cabecalho : String(doCorpo);
}

function sessaoDoCabecalho(request) {
  return String(request.headers['x-sessao'] || '').trim();
}

// Aparelhos por usuario (03/12), para o dono em Usuarios e permissoes. Sem a barreira do X-Sessao (o
// prefixo /api/sessoes-web nao tem), mas com as permissoes de usuarios:
// - GET /aparelhos (admin_users.view): { aparelhos: { uid: [...] }, variosAparelhos: { uid: bool } }.
// - POST /aparelhos/liberar | /aparelhos/recusar | /aparelhos/desconectar { sessaoId } (admin_users.manage).
// - POST /aparelhos/permitir { uid, permitir } (admin_users.manage): "Permitir mais de um aparelho".
export function createSessoesWebRoutes({ sessoesWeb, accountForRequest, requirePermission = null }) {
  const router = Router();

  router.post('/registrar', asyncHandler(async (request, response) => {
    const corpo = registrarSchema.parse(request.body ?? {});
    let conta;
    try {
      conta = await accountForRequest(request);
    } catch (error) {
      if (error?.code !== 'data_establishment_required') throw error;
      response.json({ data: { sessaoId: null, nome: null } });
      return;
    }
    response.json({
      data: await sessoesWeb.registrar({
        lojaId: conta.establishmentId,
        uid: request.auth.uid,
        sessaoId: corpo.sessaoId ?? null,
        userAgent: agenteDoNavegador(request.headers['user-agent'], corpo.userAgent),
        versaoDoSistema: corpo.versaoDoSistema ?? null,
        retrato: corpo.retrato ?? null,
        ip: ipDoCliente(request),
        nome: corpo.nome ?? null,
      }),
    });
  }));

  router.post('/sinal', asyncHandler(async (request, response) => {
    const conta = await accountForRequest(request);
    response.json({
      data: await sessoesWeb.sinal({ lojaId: conta.establishmentId, sessaoId: sessaoDoCabecalho(request), ip: ipDoCliente(request) }),
    });
  }));

  router.patch('/nome', asyncHandler(async (request, response) => {
    const { nome } = nomeSchema.parse(request.body ?? {});
    const conta = await accountForRequest(request);
    response.json({
      data: await sessoesWeb.nomearPelaLoja({ lojaId: conta.establishmentId, sessaoId: sessaoDoCabecalho(request), nome }),
    });
  }));

  if (requirePermission) {
    router.get('/aparelhos', requirePermission('admin_users.view'), asyncHandler(async (request, response) => {
      const conta = await accountForRequest(request);
      response.json({ data: await sessoesWeb.aparelhosDaLoja({ lojaId: conta.establishmentId }) });
    }));

    router.post('/aparelhos/liberar', requirePermission('admin_users.manage'), asyncHandler(async (request, response) => {
      const { sessaoId } = aparelhoSchema.parse(request.body ?? {});
      const conta = await accountForRequest(request);
      response.json({ data: await sessoesWeb.liberar({ lojaId: conta.establishmentId, sessaoId, porUid: request.auth.uid }) });
    }));

    const desligar = (motivo) => asyncHandler(async (request, response) => {
      const { sessaoId } = aparelhoSchema.parse(request.body ?? {});
      const conta = await accountForRequest(request);
      response.json({ data: await sessoesWeb.desligar({ lojaId: conta.establishmentId, sessaoId, porUid: request.auth.uid, motivo }) });
    });
    router.post('/aparelhos/recusar', requirePermission('admin_users.manage'), desligar(MOTIVO_RECUSADO));
    router.post('/aparelhos/desconectar', requirePermission('admin_users.manage'), desligar(MOTIVO_DESCONECTADO));

    router.post('/aparelhos/permitir', requirePermission('admin_users.manage'), asyncHandler(async (request, response) => {
      const { uid, permitir } = permitirSchema.parse(request.body ?? {});
      const conta = await accountForRequest(request);
      response.json({ data: await sessoesWeb.permitirVariosAparelhos({ lojaId: conta.establishmentId, uid, permitir, porUid: request.auth.uid }) });
    }));
  }

  return router;
}
