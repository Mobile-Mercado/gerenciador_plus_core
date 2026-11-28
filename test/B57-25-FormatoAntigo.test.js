import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-25, item 3: a exclusao de loja tambem conta, copia, guarda e apaga o formato
// antigo da loja, nas colecoes de topo: produtos, produtosInconsistentes,
// categoriasProdutosEstabelecimentos, destaques e chat por estabelecimentoId; CompanyProducts por
// companyReference; taxaEstabelecimentos, subtituloEstabelecimento e estabelecimentosAcessos pelo id
// da loja. AgenteVendas, PurchaseReviews, Coupons e usersEstabelecimento so sao contados. Duas lojas:
// "loja-1" sai e "loja-10" (o mesmo comeco no id), com documentos antigos nas mesmas colecoes, fica
// identica.
const AGORA = new Date('2026-11-29T12:00:00Z');

class BucketEmMemoria {
  constructor(nomes = []) { this.arquivos = new Set(nomes); this.apagados = []; this.falharCopia = false; }

  async getFiles({ prefix = '' } = {}) { return [[...this.arquivos].filter((nome) => nome.startsWith(prefix)).map((nome) => this.file(nome))]; }

  file(nome) {
    const bucket = this;
    return {
      name: nome,
      metadata: { size: '10' },
      async delete() { bucket.apagados.push(nome); bucket.arquivos.delete(nome); },
      async copy(destino) {
        if (bucket.falharCopia) throw Object.assign(new Error('sem rede'), { code: 503 });
        if (!bucket.arquivos.has(nome)) throw Object.assign(new Error('No such object'), { code: 404 });
        bucket.arquivos.add(destino);
      },
    };
  }
}

function antigosDe(banco, loja, sufixo) {
  const ref = banco.doc(`estabelecimentos/${loja}`);
  return {
    [`produtos/pa1${sufixo}`]: { estabelecimentoId: loja, nomeCurto: 'ARROZ', nomeLongo: ' Arroz Antigo 1kg ', codbar: '7891000100103', imgNames: ['arroz.jpg'], categoriaProdutoEstabelecimentoId: `cat${sufixo}`, preco: 5, estoque: 3, marca: 'Velha' },
    [`produtos/pa2${sufixo}`]: { estabelecimentoId: loja, nomeCurto: 'SEM CODIGO', codbar: '123' },
    [`produtosInconsistentes/pi1${sufixo}`]: { estabelecimentoId: loja, nomeCurto: 'FEIJAO', codbar: '7891234567895' },
    [`categoriasProdutosEstabelecimentos/cat${sufixo}`]: { estabelecimentoId: loja, nome: 'Mercearia' },
    [`destaques/d1${sufixo}`]: { estabelecimentoId: loja },
    [`chat/c1${sufixo}`]: { estabelecimentoId: loja },
    [`chat/c1${sufixo}/mensagens/m1`]: { texto: 'oi' },
    [`CompanyProducts/cp1${sufixo}`]: { companyReference: ref },
    [`CompanyProducts/cp2${sufixo}`]: { companyReference: `estabelecimentos/${loja}` },
    [`taxaEstabelecimentos/${loja}`]: { taxa: 1 },
    [`taxaEstabelecimentos/tx${sufixo}`]: { estabelecimentoId: loja },
    [`subtituloEstabelecimento/${loja}`]: { texto: 'sub' },
    [`estabelecimentosAcessos/${loja}`]: { acessos: 9 },
    // So contados, nunca apagados.
    [`AgenteVendas/u${sufixo}`]: { estabelecimentoId: loja },
    [`PurchaseReviews/r${sufixo}`]: { companyId: loja },
    [`usersEstabelecimento/ue${sufixo}`]: { nome: 'conta' },
  };
}

function cenario() {
  const banco = new FirestoreEmMemoria();
  const dados = {
    'estabelecimentos/loja-1': { name: 'Mercearia Antiga', userEstabelecimento: 'ue-1' },
    'estabelecimentos/loja-1/Products/p1': { name: 'Novo', barCode: '' },
    'estabelecimentos/loja-10': { name: 'Outra Antiga', userEstabelecimento: 'ue-10' },
    ...antigosDe(banco, 'loja-1', '-1'),
    ...antigosDe(banco, 'loja-10', '-10'),
    'Coupons/cup1': { establishmentIds: ['loja-1', 'loja-10'] },
    'produtos/global': { nomeCurto: 'BASE', codbar: '7896004000015' },
    'produtosMobile/m1': { codbar: '7891234567895' },
  };
  Object.entries(dados).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const bucket = new BucketEmMemoria(['produtos/arroz.jpg']);
  const lojas = new LojaNoAdmin({ firestore: banco, auth: new AuthEmMemoria(), accessRepository: null, bucket, agora: () => AGORA });
  return { banco, bucket, lojas };
}

const daLoja1 = (caminho) => caminho.startsWith('estabelecimentos/loja-1/') || caminho === 'estabelecimentos/loja-1'
  || /^(produtos|produtosInconsistentes|categoriasProdutosEstabelecimentos|destaques|chat|CompanyProducts)\/[a-z]+\d*-1(\/|$)/.test(caminho)
  || /^(taxaEstabelecimentos|subtituloEstabelecimento|estabelecimentosAcessos)\/(loja-1|tx-1)$/.test(caminho);
const novos = (caminho) => caminho.startsWith('lojasExcluidas/') || caminho.startsWith('produtosForaDoBanco/');

test('B57-25 3a e 3e: a previa soma os produtos antigos (produtos e produtosInconsistentes) e conta o que nao sai', async () => {
  const { lojas } = cenario();
  const previa = await lojas.previaDaExclusao('loja-1');
  assert.equal(previa.produtos, 4, '1 Products + 2 produtos + 1 produtosInconsistentes');
  assert.equal(previa.caso, 'sem_pedidos');
  assert.deepEqual(previa.formatoAntigo, {
    produtos: 2, produtosInconsistentes: 1, categoriasProdutosEstabelecimentos: 1, destaques: 1, chat: 1,
    CompanyProducts: 2, taxaEstabelecimentos: 2, subtituloEstabelecimento: 1, estabelecimentosAcessos: 1,
  });
  assert.deepEqual(previa.naoSaem, { AgenteVendas: 1, PurchaseReviews: 1, Coupons: 1, usersEstabelecimento: 1 });
});

test('B57-25 3b e 3d: a copia guarda o formato antigo e a exclusao apaga so o da loja; a outra loja fica identica', async () => {
  const { banco, lojas } = cenario();
  const antes = new Map([...banco.docs.keys()].map((caminho) => [caminho, banco.dados(caminho)]));
  const saem = [...antes.keys()].filter(daLoja1).sort();
  const resultado = await lojas.excluir('loja-1', 'Mercearia Antiga', { uid: 'admin-1' });
  const depois = [...banco.docs.keys()].filter((caminho) => !novos(caminho)).sort();
  assert.deepEqual(depois, [...antes.keys()].filter((caminho) => !daLoja1(caminho)).sort());
  depois.forEach((caminho) => assert.deepEqual(banco.dados(caminho), antes.get(caminho), caminho));
  // Os contados ficam.
  ['AgenteVendas/u-1', 'PurchaseReviews/r-1', 'Coupons/cup1', 'usersEstabelecimento/ue-1', 'produtos/global'].forEach((caminho) => assert.ok(banco.dados(caminho), caminho));
  // A copia de 30 dias tem tudo o que saiu, inclusive a subcolecao do chat.
  const copiados = [...banco.docs.keys()].filter((caminho) => caminho.startsWith(`lojasExcluidas/${resultado.copiaId}/documentosDaLoja/`)).map((caminho) => banco.dados(caminho).caminho).sort();
  assert.deepEqual(copiados, saem);
  assert.ok(copiados.includes('chat/c1-1/mensagens/m1'));
  // O registro conta o formato antigo e o que nao sai.
  assert.deepEqual(resultado.naoSaem, { AgenteVendas: 1, PurchaseReviews: 1, Coupons: 1, usersEstabelecimento: 1 });
  assert.ok(resultado.sai.some(({ colecao, documentos }) => colecao === 'produtos (formato antigo)' && documentos === 2), JSON.stringify(resultado.sai));
  // A copia esta pronta antes da primeira exclusao.
  const copiada = banco.escritas.findIndex(({ caminho, dados }) => caminho === `lojasExcluidas/${resultado.copiaId}` && dados?.situacao === 'copiada');
  const primeiraExclusao = banco.escritas.findIndex(({ tipo }) => tipo === 'delete');
  assert.ok(copiada >= 0 && copiada < primeiraExclusao);
});

test('B57-25 3c: os produtos antigos fora do banco sao guardados, sem preco e estoque', async () => {
  const { banco, lojas } = cenario();
  await lojas.excluir('loja-1', 'Mercearia Antiga', {});
  const guardados = [...banco.docs.entries()].filter(([caminho]) => /^produtosForaDoBanco\/[^/]+$/.test(caminho));
  assert.deepEqual(guardados.map(([caminho]) => caminho), ['produtosForaDoBanco/loja-1_7891000100103']);
  const [, arroz] = guardados[0];
  assert.equal(arroz.nome, 'Arroz Antigo 1kg');
  assert.equal(arroz.marca, 'Velha');
  assert.deepEqual(arroz.categoria, { id: 'cat-1', nome: 'Mercearia' });
  assert.equal(arroz.foto.caminho, 'produtosForaDoBanco/loja-1/7891000100103/arroz.jpg');
  assert.deepEqual(arroz.lojaDeOrigem, { id: 'loja-1', nome: 'Mercearia Antiga' });
  ['preco', 'estoque', 'currentPrice', 'quantityInStock'].forEach((campo) => assert.equal(campo in arroz, false, campo));
});

test('B57-25 3d: se a copia ou a guarda falha, nada do formato antigo e apagado', async () => {
  const { banco, bucket, lojas } = cenario();
  bucket.falharCopia = true;
  const antes = [...banco.docs.keys()].filter((caminho) => !novos(caminho)).sort();
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia Antiga', {}), (erro) => erro.code === 'loja_copia_falhou');
  assert.deepEqual([...banco.docs.keys()].filter((caminho) => !novos(caminho)).sort(), antes);
  assert.equal(banco.escritas.some(({ tipo, caminho }) => tipo === 'delete' && !novos(caminho)), false);
});
