// Excluir loja de vez pelo Admin (cola do Thay B57-20, itens 1 e 2a). So leitura do pedido: nada
// aqui grava, e nada do pagamento muda.

// Pedido de teste: a mesma regra do resto do Core (functions/hourlySalesAggregation.js, isTestOrder,
// e web src/features/orders/testOrders.js): isTest ou isTestAccount no proprio pedido, ou o cliente
// marcado como conta de teste (Users/{cliente}.isTestAccount) para o pedido antigo sem o espelho.
// Cola do Thay B57-21, item 5: o pedido pago na homologacao do SafraPay (authorizationCode 'HMLTEST')
// tambem conta como teste.
export function pedidoDeTeste(pedido = {}, { contaDeTeste = false } = {}) {
  return pedido?.isTest === true || pedido?.isTestAccount === true || contaDeTeste === true || pagoNaHomologacao(pedido);
}

// Codigo de autorizacao 'HMLTEST': o ambiente de homologacao da Safrapay (DeliveryByCodeUseCase.js),
// que nunca conta como pagamento.
export function pagoNaHomologacao(pedido = {}) {
  const pagamento = pedido?.purchasePayment && typeof pedido.purchasePayment === 'object' ? pedido.purchasePayment : {};
  return String(pagamento.authorizationCode ?? '').trim().toUpperCase() === 'HMLTEST';
}

// Cliente do pedido: clientId (texto) ou o id de clientReference (Users/{id}), como orderClientId.
export function clienteDoPedido(pedido = {}) {
  if (pedido?.clientId) return String(pedido.clientId);
  const referencia = pedido?.clientReference;
  if (!referencia) return '';
  if (typeof referencia === 'string') return referencia.split('/').filter(Boolean).at(-1) || '';
  if (referencia.id) return String(referencia.id);
  if (referencia.path) return String(referencia.path).split('/').filter(Boolean).at(-1) || '';
  return '';
}

function normalizado(valor) {
  return typeof valor === 'string' || typeof valor === 'number'
    ? String(valor).toLowerCase().replace(/[^a-z0-9]/g, '')
    : '';
}

// Pagamento que o SafraPay aprovou alguma vez, lido do pedido como o app do cliente grava
// (safrapay_payment_service.dart): purchasePayment.paymentStatus (e paymentStatus no topo, do esquema
// antigo), purchasePayment.responseCode e purchasePayment.authorizationCode. Do lado de recusar a
// exclusao, de proposito:
//   - pago pela regra do app (SafrapayPaymentService.isPaidPaymentStatus): 'paid', 'captured',
//     'approved', '2', '8' ou que contenha paid, captured ou approved ('paidAwaitingConfirmation');
//   - estornado ou devolvido (refund, estorno, chargeback): so se estorna o que foi aprovado;
//   - codigo de retorno '00' (aprovado pela adquirente) ou codigo de autorizacao gravado.
// Vale com o pedido marcado como teste: o pedido de teste pago nao deixa a loja sair. So o pago na
// homologacao (authorizationCode 'HMLTEST') nao conta, pela cola do Thay B57-21, item 5.
export function pagamentoAprovadoPeloSafrapay(pedido = {}) {
  if (pagoNaHomologacao(pedido)) return false;
  const pagamento = pedido?.purchasePayment && typeof pedido.purchasePayment === 'object' ? pedido.purchasePayment : {};
  const situacoes = [pagamento.paymentStatus, pedido?.paymentStatus].map(normalizado).filter(Boolean);
  const aprovado = situacoes.some((situacao) => situacao === '2' || situacao === '8'
    || ['paid', 'captured', 'approved', 'refund', 'estorn', 'chargeback'].some((parte) => situacao.includes(parte)));
  if (aprovado) return true;
  if (String(pagamento.responseCode ?? '').trim() === '00') return true;
  return String(pagamento.authorizationCode ?? '').trim() !== '';
}

// Caso do bloco "Excluir loja" (cola B57-20, item 1): 'sem_pedidos' (1a), 'so_teste' (1b: todos os
// pedidos sao de teste e nenhum teve pagamento aprovado pelo SafraPay) ou 'com_pedidos' (1d).
// Pedido cancelado conta como os outros.
export function casoDaExclusao({ pedidos = 0, deTeste = 0, aprovados = 0 } = {}) {
  if (pedidos === 0) return 'sem_pedidos';
  if (deTeste === pedidos && aprovados === 0) return 'so_teste';
  return 'com_pedidos';
}

// Pastas da loja no Storage: as fotos do cadastro e da aparencia (ImagensDaLoja e AparenciaDaLoja,
// appMobile/companyImages/{loja}/) e os banners (BannersDaLoja e BannersNoAdmin,
// estabelecimentos/{loja}/banners/). Sempre com a barra no fim: a loja "loja-1" nao leva a "loja-10".
export function pastasDaLojaNoStorage(lojaId) {
  const id = String(lojaId || '').trim();
  if (!id || id.includes('/')) return [];
  return [`appMobile/companyImages/${id}/`, `estabelecimentos/${id}/`];
}
