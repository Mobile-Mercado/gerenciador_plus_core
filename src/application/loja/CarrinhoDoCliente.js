import { AppError } from '../../domain/errors/AppError.js';

// Tela Clientes do Gerenciador Web (mockup "Perfil do cliente" aprovado em 03/12): a secao "Carrinho
// agora" da gaveta do cliente. O carrinho fica em Users/{cliente}/ShoppingCart (um por loja, com
// companyRef) e os itens em Items; o painel nao le carrinhos (regras liberam so o dono), entao a leitura
// passa por aqui, so do cliente pedido e so na loja de quem chama.
const paraData = (valor) => {
  const data = typeof valor?.toDate === 'function' ? valor.toDate() : (valor ? new Date(valor) : null);
  return data && !Number.isNaN(data.getTime()) ? data : null;
};

export class CarrinhoDoCliente {
  constructor({ firestore }) {
    this.firestore = firestore;
  }

  // { itens: [{ nome, quantidade }], desde: ISO da data mais recente do carrinho ou null }.
  async doCliente(lojaId, clienteId) {
    const id = String(clienteId || '').trim();
    if (!id || id.length > 128 || id.includes('/')) throw new AppError('Cliente inválido.', { statusCode: 400, code: 'cliente_invalido' });
    const loja = this.firestore.collection('estabelecimentos').doc(lojaId);
    const carrinhos = await this.firestore.collection('Users').doc(id).collection('ShoppingCart').where('companyRef', '==', loja).get();
    const itens = [];
    let desde = null;
    for (const carrinho of carrinhos.docs) {
      const dados = carrinho.data() || {};
      // eslint-disable-next-line no-await-in-loop
      const lidos = await carrinho.ref.collection('Items').get();
      lidos.docs.forEach((item) => {
        const linha = item.data() || {};
        const nome = String(linha.product?.name || linha.name || '').trim();
        const quantidade = Number(linha.quantity) || 1;
        if (nome) itens.push({ nome, quantidade });
      });
      const data = paraData(dados.updatedAt) || paraData(dados.createdAt);
      if (lidos.docs.length && data && (!desde || data > desde)) desde = data;
    }
    return { itens, desde: desde ? desde.toISOString() : null };
  }
}
