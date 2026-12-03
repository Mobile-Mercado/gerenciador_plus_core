import { getMessaging } from 'firebase-admin/messaging';

// Envio da notificação para clientes (EnvioDasNotificacoes): a mensagem já montada, até 500 tokens.
export class FirebasePushDosClientes {
  constructor({ app } = {}) {
    this.messaging = getMessaging(app);
  }

  async enviar(mensagem) {
    const resposta = await this.messaging.sendEachForMulticast(mensagem);
    return {
      successCount: resposta.successCount,
      failures: resposta.responses
        .map((item, indice) => ({ token: mensagem.tokens[indice], success: item.success, code: item.error?.code || null }))
        .filter((item) => !item.success),
    };
  }
}
