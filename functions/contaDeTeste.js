// AUD-01 A6: conta de teste fora de todos os numeros. O painel marca a conta (Users/{id}.isTestAccount)
// e grava isTestAccount em todos os pedidos que ela ja tem na loja; o pedido que a conta faz depois
// nascia sem a marca e contava nas vendas, no resumo de pedidos e no LTV. Aqui, o pedido novo de uma
// conta de teste recebe isTestAccount: true, e a regra unica (isTest || isTestAccount no pedido) o
// tira de tudo.
//
// Arquivo puro: recebe db e a referencia do pedido de quem chamou. Uma leitura de Users por pedido
// criado; so grava quando a conta e de teste.
async function espelharContaDeTesteNoPedido({ db, ref, pedido }) {
  const clienteId = pedido?.clientId ? String(pedido.clientId) : '';
  if (!clienteId || clienteId.includes('/') || pedido?.isTestAccount === true) return false;
  const usuario = await db.collection('Users').doc(clienteId).get();
  if (!usuario.exists || usuario.get('isTestAccount') !== true) return false;
  await ref.update({ isTestAccount: true });
  return true;
}

module.exports = { espelharContaDeTesteNoPedido };
