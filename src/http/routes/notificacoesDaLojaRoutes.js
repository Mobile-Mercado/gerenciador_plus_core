import express, { Router } from 'express';
import { AppError } from '../../domain/errors/AppError.js';
import { LIMITE_DA_FOTO_BYTES } from '../../application/loja/MidiaDasNotificacoes.js';
import { asyncHandler } from '../middlewares/asyncHandler.js';
import { nomeDoComputadorNaLoja } from '../../infra/firebase/nomeDoComputador.js';

// Marketing > Notificações (plano aprovado pelo Thay em 03/12), passo 2: quem recebe.
// Só com o recurso "Notificações para clientes" contratado e a permissão "Enviar notificações para
// clientes" (notifications.send; a conta da loja e o grupo Administrador, isAdmin, já passam).
export function createNotificacoesDaLojaRoutes({ publicoDasNotificacoes, envioDasNotificacoes = null, midiaDasNotificacoes = null, recursosDaLoja = null, requirePermission, accountForRequest }) {
  const router = Router();
  const lojaComRecurso = async (request) => {
    const { establishmentId } = await accountForRequest(request);
    if (recursosDaLoja) await recursosDaLoja.exigir(establishmentId, 'notificacoesClientes');
    return establishmentId;
  };

  // Bairros dos pedidos da loja, para o filtro do Segmento.
  router.get('/opcoes', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
    const lojaId = await lojaComRecurso(request);
    response.json({ data: await publicoDasNotificacoes.opcoes(lojaId) });
  }));

  // Busca de "Clientes escolhidos" por nome ou telefone: nome e 4 últimos dígitos.
  router.get('/clientes', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
    const lojaId = await lojaComRecurso(request);
    response.json({ data: await publicoDasNotificacoes.buscarClientes(lojaId, String(request.query?.busca || '').slice(0, 60)) });
  }));

  // Contagem de "Para quem": clientes e aparelhos. Os tokens não saem do Core.
  router.post('/publico', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
    const lojaId = await lojaComRecurso(request);
    const { clientes, aparelhos } = await publicoDasNotificacoes.publico(lojaId, request.body || {});
    response.json({ data: { clientes, aparelhos } });
  }));

  // Histórico da tela (passo 5).
  if (envioDasNotificacoes) {
    router.get('/envios', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
      const lojaId = await lojaComRecurso(request);
      response.json({ data: await envioDasNotificacoes.historico(lojaId) });
    }));
  }

  // Passo 3: o envio, um por vez, com o id gerado pela tela. Devolve clientes, aparelhos e entregues.
  if (envioDasNotificacoes) {
    router.post('/envios', requirePermission('notifications.send'), asyncHandler(async (request, response) => {
      const lojaId = await lojaComRecurso(request);
      const conta = await accountForRequest(request);
      const computador = await nomeDoComputadorNaLoja(envioDasNotificacoes.firestore, lojaId, request.headers['x-sessao']);
      response.json({ data: await envioDasNotificacoes.enviar(lojaId, request.body || {}, { conta, computador }) });
    }));
  }

  // Cola B57-196b: foto da notificação (formatos B e D) e som da loja (Ajustes > Perfil da loja). Só a
  // equipe da própria loja: a loja vem da conta (accountForRequest), nunca do pedido.
  if (midiaDasNotificacoes) {
    const leitorDaFoto = express.raw({ type: () => true, limit: LIMITE_DA_FOTO_BYTES + 1024 });
    const corpoDaFoto = (request, response, next) => leitorDaFoto(request, response, (error) => {
      if (error?.type === 'entity.too.large') { next(new AppError('A foto pode ter até 1 MB.', { statusCode: 413, code: 'notificacao_foto_grande' })); return; }
      if (error) { next(new AppError('Não deu para receber a foto. Tente de novo.', { statusCode: 400, code: 'notificacao_foto_nao_recebida' })); return; }
      next();
    });
    router.post('/foto', requirePermission('notifications.send'), corpoDaFoto, asyncHandler(async (request, response) => {
      const lojaId = await lojaComRecurso(request);
      response.json({ data: await midiaDasNotificacoes.gravarFoto(lojaId, Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0)) });
    }));

    const base64 = (valor) => (typeof valor === 'string' && valor.length <= 2_000_000 ? Buffer.from(valor, 'base64') : null);
    router.get('/som', asyncHandler(async (request, response) => {
      const { establishmentId } = await accountForRequest(request);
      const som = await midiaDasNotificacoes.lerSom(establishmentId);
      response.json({ data: som ? { ...som, atualizadoEm: som.atualizadoEm?.toDate?.()?.toISOString?.() || null } : null });
    }));
    // Corpo: { arquivo: base64 do MP3 ou WAV, nomeDoArquivo, pcm?: base64 do WAV PCM feito pelo navegador
    // a partir do MP3 }.
    router.put('/som', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const conta = await accountForRequest(request);
      const corpo = request.body || {};
      const computador = await nomeDoComputadorNaLoja(midiaDasNotificacoes.firestore, conta.establishmentId, request.headers['x-sessao']);
      response.json({ data: await midiaDasNotificacoes.gravarSom(conta.establishmentId, {
        arquivo: base64(corpo.arquivo), nomeDoArquivo: corpo.nomeDoArquivo, pcm: base64(corpo.pcm),
      }, { conta, computador }) });
    }));
    router.delete('/som', requirePermission('settings.edit'), asyncHandler(async (request, response) => {
      const conta = await accountForRequest(request);
      const computador = await nomeDoComputadorNaLoja(midiaDasNotificacoes.firestore, conta.establishmentId, request.headers['x-sessao']);
      response.json({ data: await midiaDasNotificacoes.removerSom(conta.establishmentId, { conta, computador }) });
    }));
  }

  return router;
}
