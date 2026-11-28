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

// ===== Produtos fora do banco (cola do Thay B57-21, item 6) =====

// Codigo de barras GTIN (EAN-8, UPC-A, EAN-13 ou GTIN-14) so com digitos e o digito de controle
// conferido (modulo 10, pesos 3 e 1 a partir da direita).
export function codigoDeBarrasValido(codigo) {
  const texto = typeof codigo === 'string' || typeof codigo === 'number' ? String(codigo).trim() : '';
  if (!/^\d+$/.test(texto) || ![8, 12, 13, 14].includes(texto.length)) return false;
  const digitos = texto.split('').map(Number);
  const soma = digitos.slice(0, -1).reverse().reduce((total, digito, indice) => total + digito * (indice % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === digitos.at(-1);
}

const textoOuNada = (valor) => (typeof valor === 'string' && valor.trim() ? valor.trim() : null);

// Caminho da foto no Storage: folderPath + fileName gravados no produto, ou o caminho dentro do
// endereco do Firebase Storage (.../o/{caminho}?...) ou do storage.googleapis.com/{bucket}/{caminho}.
export function caminhoDaFoto(imagem) {
  if (!imagem) return null;
  if (typeof imagem === 'object' && textoOuNada(imagem.folderPath) && textoOuNada(imagem.fileName)) {
    return `${imagem.folderPath.trim().replace(/\/+$/, '')}/${imagem.fileName.trim()}`;
  }
  const url = textoOuNada(typeof imagem === 'string' ? imagem : imagem.fileUrl);
  if (!url) return null;
  const doFirebase = url.match(/\/o\/([^?#]+)/);
  if (doFirebase) {
    try {
      return decodeURIComponent(doFirebase[1]);
    } catch {
      return null;
    }
  }
  const doGoogle = url.match(/^https:\/\/storage\.googleapis\.com\/[^/]+\/([^?#]+)/);
  return doGoogle ? decodeURIComponent(doGoogle[1]) : null;
}

// O que vai do produto da loja para o banco: nome, codigo, marca, unidade, categoria e subcategoria
// (a primeira prateleira) e o caminho da primeira foto. Preco e estoque nao vao. Sem codigo valido ou
// sem nome: null.
export function produtoParaOBanco(produto = {}) {
  const codigo = String(produto?.barCode ?? produto?.barcode ?? produto?.codbar ?? '').trim();
  const nome = textoOuNada(produto?.name);
  if (!nome || !codigoDeBarrasValido(codigo)) return null;
  const prateleira = Array.isArray(produto.shelves) ? produto.shelves.find((item) => item && typeof item === 'object') : null;
  const parte = (id, nomeDaParte) => (textoOuNada(id) || textoOuNada(nomeDaParte) ? { id: textoOuNada(id), nome: textoOuNada(nomeDaParte) } : null);
  const imagens = Array.isArray(produto.images) ? produto.images : [];
  return {
    nome,
    codigo,
    marca: textoOuNada(produto.brand) ?? textoOuNada(produto.marca),
    unidade: textoOuNada(produto.unitType) ?? textoOuNada(produto.unityType),
    categoria: prateleira ? parte(prateleira.productCategoryId, prateleira.categoryName) : null,
    subcategoria: prateleira ? parte(prateleira.productSubcategoryId, prateleira.subcategoryName) : null,
    fotoDeOrigem: imagens.map(caminhoDaFoto).find(Boolean) || null,
  };
}

// Pasta do Storage das fotos guardadas, fora das pastas da loja (pastasDaLojaNoStorage): a exclusao
// nao apaga.
export const PASTA_DOS_PRODUTOS_FORA_DO_BANCO = 'produtosForaDoBanco';

// ===== Formato antigo da loja (cola do Thay B57-25, item 3) =====
// Colecoes de topo do formato antigo que saem com a loja, com o campo que liga cada uma a ela (o
// levantamento de 13/10, Documentos/lojas-para-excluir-2026-10-13.md, e o codigo do sistema antigo):
//   - estabelecimentoId (texto): produtos, produtosInconsistentes, categoriasProdutosEstabelecimentos,
//     destaques e chat (mobile_old_web_platform: categorias-detail-dialog, on-mensagens-write);
//   - companyReference (referencia ao documento da loja ou o caminho em texto): CompanyProducts;
//   - o id da loja como id do documento (cobranca-estabelecimentos le taxaEstabelecimentos.doc(id)) e,
//     se houver, o campo estabelecimentoId: taxaEstabelecimentos, subtituloEstabelecimento e
//     estabelecimentosAcessos.
export const COLECOES_DO_FORMATO_ANTIGO = Object.freeze([
  { colecao: 'produtos', campo: 'estabelecimentoId' },
  { colecao: 'produtosInconsistentes', campo: 'estabelecimentoId' },
  { colecao: 'categoriasProdutosEstabelecimentos', campo: 'estabelecimentoId' },
  { colecao: 'destaques', campo: 'estabelecimentoId' },
  { colecao: 'chat', campo: 'estabelecimentoId' },
  { colecao: 'CompanyProducts', campo: 'companyReference', referencia: true },
  { colecao: 'taxaEstabelecimentos', campo: 'estabelecimentoId', peloId: true },
  { colecao: 'subtituloEstabelecimento', campo: 'estabelecimentoId', peloId: true },
  { colecao: 'estabelecimentosAcessos', campo: 'estabelecimentoId', peloId: true },
]);

// Colecoes de produtos do formato antigo (entram na contagem de produtos e na guarda fora do banco).
export const PRODUTOS_DO_FORMATO_ANTIGO = Object.freeze(['produtos', 'produtosInconsistentes']);

// Produto do formato antigo para o banco, pelos campos que o sistema antigo le (dataToProduct e
// atualiza-produtos-mobile, mobile_old_web_platform/functions): nome = nomeLongo, senao nomeCurto;
// codigo = codbar; foto = produtos/{imgNames[0]}, senao produtos/{codbar}; marca e unidade, se o
// documento tiver (marca, unidade); categoria = categoriaProdutoEstabelecimentoId com o nome da
// categoria antiga da loja. Preco e estoque nao vao.
export function produtoAntigoParaOBanco(produto = {}, categorias = new Map()) {
  const codigo = String(produto?.codbar ?? '').trim();
  const nome = textoOuNada(produto?.nomeLongo) ?? textoOuNada(produto?.nomeCurto);
  if (!nome || !codigoDeBarrasValido(codigo)) return null;
  const imagem = Array.isArray(produto.imgNames) ? produto.imgNames.map(textoOuNada).find(Boolean) : null;
  const categoriaId = textoOuNada(produto.categoriaProdutoEstabelecimentoId);
  return {
    nome,
    codigo,
    marca: textoOuNada(produto.marca),
    unidade: textoOuNada(produto.unidade),
    categoria: categoriaId ? { id: categoriaId, nome: textoOuNada(categorias.get(categoriaId)?.nome) } : null,
    subcategoria: null,
    fotoDeOrigem: `produtos/${imagem || codigo}`,
  };
}
