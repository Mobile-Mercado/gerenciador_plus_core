import assert from 'node:assert/strict';
import test from 'node:test';
import { LojaNoAdmin } from '../src/application/admin/LojaNoAdmin.js';
import { codigoDeBarrasValido } from '../src/domain/loja/exclusaoDaLoja.js';
import { AuthEmMemoria } from './apoio/authEmMemoria.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Cola do Thay B57-21, item 6: antes de apagar (e depois da copia de 30 dias), o Core guarda os
// produtos da loja que nao estao no banco principal (produtosMobile): so com codigo de barras valido
// (digito de controle confere), com nome e que ainda nao existam no banco. Vao nome, foto (copiada
// para produtosForaDoBanco/, que a exclusao nao apaga), codigo, marca, unidade e categoria, com a loja
// de origem; preco e estoque nao vao. Se a guarda falha, nada e apagado.
const AGORA = new Date('2026-11-28T12:00:00Z');
const TEXTO_COPIA_FALHOU = 'A cópia da loja não foi guardada, e nada foi apagado. Tente de novo.';

class BucketEmMemoria {
  constructor(nomes = []) {
    this.arquivos = new Set(nomes);
    this.apagados = [];
    this.copias = [];
    this.falharCopia = false;
  }

  async getFiles({ prefix = '' } = {}) {
    return [[...this.arquivos].filter((nome) => nome.startsWith(prefix)).sort().map((nome) => this.file(nome))];
  }

  file(nome) {
    const bucket = this;
    return {
      name: nome,
      metadata: { size: '10', contentType: 'image/jpeg' },
      async delete() { bucket.apagados.push(nome); bucket.arquivos.delete(nome); },
      async copy(destino) {
        if (bucket.falharCopia) throw Object.assign(new Error('sem rede'), { code: 503 });
        if (!bucket.arquivos.has(nome)) throw Object.assign(new Error('No such object'), { code: 404 });
        bucket.copias.push([nome, destino]);
        bucket.arquivos.add(destino);
        return [bucket.file(destino)];
      },
    };
  }
}

const URL_DA_FOTO = 'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/Products%2Fp6%2Fimages%2Ff.png?alt=media&token=x';

function cenario() {
  const banco = new FirestoreEmMemoria();
  const prateleira = [{ id: 'c1_s1', productCategoryId: 'c1', categoryName: 'Mercearia', productSubcategoryId: 's1', subcategoryName: 'Grãos' }];
  const dados = {
    'estabelecimentos/loja-1': { name: 'Mercearia do Lucas' },
    'estabelecimentos/loja-1/Products/p1': {
      name: ' Arroz Tio Lucas 5kg ', barCode: '7891000100103', brand: 'Tio Lucas', unitType: 'ProductUnitType.unidade', shelves: prateleira,
      currentPrice: 25.9, quantityInStock: 10, images: [{ fileName: 'a.jpg', folderPath: 'Products/p1/images', fileUrl: 'x' }],
    },
    'estabelecimentos/loja-1/Products/p2': { name: 'Feijão do banco', barCode: '7891234567895' },
    'estabelecimentos/loja-1/Products/p3': { name: 'Dígito errado', barCode: '7891000100104' },
    'estabelecimentos/loja-1/Products/p4': { name: '  ', barCode: '96385074' },
    'estabelecimentos/loja-1/Products/p5': { name: 'Arroz repetido', barCode: '7891000100103' },
    'estabelecimentos/loja-1/Products/p6': { name: 'Sabão', barCode: '036000291452', unityType: 'kg', images: [{ fileName: 'f.png', fileUrl: URL_DA_FOTO }] },
    'estabelecimentos/loja-1/Products/p7': { name: 'Sem foto no Storage', barCode: '17891000100100', images: [{ fileName: 'sumiu.jpg', folderPath: 'Products/p7/images' }] },
    'estabelecimentos/loja-1/Products/p8': { name: 'Sem código', barCode: '' },
    'estabelecimentos/loja-10': { name: 'Outra' },
    'estabelecimentos/loja-10/Products/q1': { name: 'Da outra loja', barCode: '7896004000015' },
    'produtosMobile/m1': { codbar: '7891234567895', nomeProduto: 'FEIJAO' },
  };
  Object.entries(dados).forEach(([caminho, valor]) => banco.docs.set(caminho, valor));
  const bucket = new BucketEmMemoria(['Products/p1/images/a.jpg', 'Products/p6/images/f.png']);
  const lojas = new LojaNoAdmin({ firestore: banco, auth: new AuthEmMemoria(), accessRepository: null, bucket, agora: () => AGORA });
  return { banco, bucket, lojas };
}

const guardados = (banco) => [...banco.docs.entries()].filter(([caminho]) => /^produtosForaDoBanco\/[^/]+$/.test(caminho)).map(([caminho, dados]) => ({ caminho, ...dados }));

test('B57-21 6: digito de controle de EAN-8, UPC-A, EAN-13 e GTIN-14', () => {
  ['96385074', '036000291452', '7891000100103', '17891000100100'].forEach((codigo) => assert.equal(codigoDeBarrasValido(codigo), true, codigo));
  ['7891000100104', '96385075', '78910001001', '789100010010a', '', null, '0000000000000x', '12345'].forEach((codigo) => assert.equal(codigoDeBarrasValido(codigo), false, String(codigo)));
});

test('B57-21 6: so os produtos fora do banco, com codigo valido e nome, sao guardados, sem preco e estoque, com a loja de origem', async () => {
  const { banco, bucket, lojas } = cenario();
  const resultado = await lojas.excluir('loja-1', 'Mercearia do Lucas', { uid: 'admin-1' });
  const lista = guardados(banco).sort((a, b) => a.codigo.localeCompare(b.codigo));
  assert.deepEqual(lista.map((item) => item.codigo), ['036000291452', '17891000100100', '7891000100103']);
  const arroz = lista.find((item) => item.codigo === '7891000100103');
  assert.equal(arroz.caminho, 'produtosForaDoBanco/loja-1_7891000100103');
  assert.equal(arroz.nome, 'Arroz Tio Lucas 5kg');
  assert.equal(arroz.marca, 'Tio Lucas');
  assert.equal(arroz.unidade, 'ProductUnitType.unidade');
  assert.deepEqual(arroz.categoria, { id: 'c1', nome: 'Mercearia' });
  assert.deepEqual(arroz.subcategoria, { id: 's1', nome: 'Grãos' });
  assert.deepEqual(arroz.lojaDeOrigem, { id: 'loja-1', nome: 'Mercearia do Lucas' });
  assert.equal(arroz.copiaId, resultado.copiaId);
  assert.equal(arroz.foto.caminho, 'produtosForaDoBanco/loja-1/7891000100103/a.jpg');
  ['currentPrice', 'price', 'promotionalPrice', 'quantityInStock', 'estoque', 'preco'].forEach((campo) => assert.equal(campo in arroz, false, campo));
  // A foto pela URL do Storage e a unidade do integrador (unityType).
  const sabao = lista.find((item) => item.codigo === '036000291452');
  assert.equal(sabao.foto.caminho, 'produtosForaDoBanco/loja-1/036000291452/f.png');
  assert.equal(sabao.unidade, 'kg');
  assert.equal(sabao.marca, null);
  // Foto que nao esta no Storage: o produto vai sem foto.
  assert.equal(lista.find((item) => item.codigo === '17891000100100').foto, null);
  // Copiadas, e a pasta nova nao sai na exclusao; a original (pasta comum, item 2) fica.
  assert.deepEqual(bucket.copias.map(([, destino]) => destino).sort(), ['produtosForaDoBanco/loja-1/036000291452/f.png', 'produtosForaDoBanco/loja-1/7891000100103/a.jpg']);
  assert.ok(bucket.arquivos.has('produtosForaDoBanco/loja-1/7891000100103/a.jpg'));
  assert.ok(bucket.arquivos.has('Products/p1/images/a.jpg'));
  assert.equal(resultado.produtosForaDoBanco, 3);
  // Ordem: copia de 30 dias pronta, depois a guarda, depois a primeira exclusao.
  const indice = (teste) => banco.escritas.findIndex(teste);
  const copiada = indice(({ caminho, dados }) => caminho === `lojasExcluidas/${resultado.copiaId}` && dados?.situacao === 'copiada');
  const primeiraGuarda = indice(({ caminho }) => caminho.startsWith('produtosForaDoBanco/'));
  const primeiraExclusao = indice(({ tipo }) => tipo === 'delete');
  assert.ok(copiada < primeiraGuarda && primeiraGuarda < primeiraExclusao, `${copiada} < ${primeiraGuarda} < ${primeiraExclusao}`);
  // Nada da outra loja.
  assert.equal(guardados(banco).some((item) => item.lojaDeOrigem.id !== 'loja-1'), false);
});

test('B57-21 1 e 6: se a guarda falha, nada e apagado, com o texto aprovado', async () => {
  const { banco, bucket, lojas } = cenario();
  bucket.falharCopia = true;
  const antes = [...banco.docs.keys()].filter((caminho) => !caminho.startsWith('lojasExcluidas/')).sort();
  await assert.rejects(lojas.excluir('loja-1', 'Mercearia do Lucas', {}), (erro) => erro.code === 'loja_copia_falhou' && erro.message === TEXTO_COPIA_FALHOU);
  assert.deepEqual([...banco.docs.keys()].filter((caminho) => !caminho.startsWith('lojasExcluidas/')).sort(), antes);
  assert.equal(banco.escritas.some(({ tipo, caminho }) => tipo === 'delete' && !caminho.startsWith('lojasExcluidas/')), false);
  assert.deepEqual(bucket.apagados, []);
  const copia = [...banco.docs.entries()].find(([caminho]) => /^lojasExcluidas\/[^/]+$/.test(caminho))[1];
  assert.equal(copia.situacao, 'falhou');
});
