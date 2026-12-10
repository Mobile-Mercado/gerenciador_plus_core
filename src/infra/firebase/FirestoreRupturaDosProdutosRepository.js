import { Timestamp } from 'firebase-admin/firestore';

// Leituras da "ruptura crítica" (RupturaDosProdutos): itens das cargas do integrador na janela, so com
// os campos do estoque; os produtos fora da lixeira, so com os campos da lista; as categorias da loja
// (nome de exibicao ou nome); e o nome da loja para o texto copiado.
const PAGINA = 2000;
const MAXIMO_DE_ITENS = 200000;
const CAMPOS_DO_ITEM = ['barCode', 'externalId', 'stockFrom', 'stockTo', 'at'];
const CAMPOS_DO_PRODUTO = ['name', 'barCode', 'barcode', 'externalId', 'quantityInStock', 'isTrashed', 'categoriesIds'];

export class FirestoreRupturaDosProdutosRepository {
  constructor({ firestore, paraData = (data) => Timestamp.fromDate(data), pagina = PAGINA }) {
    this.firestore = firestore;
    this.paraData = paraData;
    this.pagina = pagina;
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  async itensDasCargas({ lojaId, desde }) {
    const colecao = this.loja(lojaId).collection('IntegrationLogItems');
    const itens = [];
    let ultimo = null;
    while (itens.length < MAXIMO_DE_ITENS) {
      let consulta = colecao.where('at', '>=', this.paraData(desde)).orderBy('at').select(...CAMPOS_DO_ITEM).limit(this.pagina);
      if (ultimo) consulta = consulta.startAfter(ultimo);
      // eslint-disable-next-line no-await-in-loop
      const pagina = await consulta.get();
      pagina.docs.forEach((doc) => itens.push(doc.data()));
      if (pagina.docs.length < this.pagina) break;
      ultimo = pagina.docs[pagina.docs.length - 1];
    }
    return itens;
  }

  async produtos({ lojaId }) {
    const snap = await this.loja(lojaId).collection('Products').where('isTrashed', '==', false).select(...CAMPOS_DO_PRODUTO).get();
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  async categorias({ lojaId }) {
    const snap = await this.loja(lojaId).collection('ProductCategories').select('name', 'nomeExibicao').get();
    return new Map(snap.docs.map((doc) => [doc.id, String(doc.data()?.nomeExibicao || doc.data()?.name || '').trim() || null]));
  }

  async nomeDaLoja({ lojaId }) {
    const doc = await this.loja(lojaId).get();
    return String(doc.data()?.name || '').trim() || null;
  }
}
