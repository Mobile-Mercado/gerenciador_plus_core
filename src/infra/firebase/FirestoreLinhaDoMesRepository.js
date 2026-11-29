// Cola 102, item 4: le estabelecimentos/{loja}/LinhaDoIntegrador/{aaaa-mm}, gravado so pela funcao
// registrarLinhaDoIntegrador. O BFF de dados nao passa nesta colecao (SUBCOLECOES_SO_DO_CORE).
export const LINHA_DO_INTEGRADOR = 'LinhaDoIntegrador';

export class FirestoreLinhaDoMesRepository {
  constructor({ firestore }) {
    this.firestore = firestore;
  }

  async lerMes({ lojaId, mes }) {
    const lido = await this.firestore.collection('estabelecimentos').doc(lojaId).collection(LINHA_DO_INTEGRADOR).doc(mes).get();
    return lido.exists ? lido.data() : null;
  }

  // Cola 104, item 3: estado agora, gravado pela funcao no controle.
  async lerControle({ lojaId }) {
    const lido = await this.firestore.collection('estabelecimentos').doc(lojaId).collection(LINHA_DO_INTEGRADOR).doc('controle').get();
    return lido.exists ? lido.data() : null;
  }
}
