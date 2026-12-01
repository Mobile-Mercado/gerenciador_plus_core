import assert from 'node:assert/strict';
import test from 'node:test';
import { enviadaPeloNome } from '../src/domain/bancoDeFotos/bancoDeFotos.js';
import {
  AGORA, FEIJAO, MILHO, aVenda, cenario, imagem, urlDe,
} from './apoio/bancoDeFotosDeMentira.js';

// Cola do Thay B57-32b, item B7: no Admin > Cadastro de fotos, aba "Atualizacoes dos lojistas", o card
// do Peixe Caranha Fresco (9781000058093, Super Zero Grau) mostrava "Enviada em 12/12/2279": a foto da
// loja se chama "9781000058093.jpg" e o Core lia os 13 algarismos do codigo como milissegundos. A data
// pelo nome so vale no formato que o painel grava ("<ms>_<algo>"); sem ela, vale a hora de criacao do
// arquivo no Storage; so sem isso, o updatedAt do produto.

const PEIXE = '9781000058093';

function ean13(base) {
  const digitos = String(base).padStart(12, '0').split('').map(Number);
  const soma = digitos.reduce((total, digito, indice) => total + digito * (indice % 2 === 0 ? 1 : 3), 0);
  return `${digitos.join('')}${(10 - (soma % 10)) % 10}`;
}
const SEM_ARQUIVO = ean13('789100010011');

const comNome = (codigo, nome, token) => ({
  fileName: nome, folderPath: `Products/${codigo}/images`, fileUrl: urlDe(`Products/${codigo}/images/${nome}`, token),
});
const doBanco = (codigo) => ({
  fileName: `${codigo}.webp`, folderPath: 'produtosMobile', reference: `produtosMobile/${codigo}.webp`, fileUrl: urlDe(`produtosMobile/${codigo}.webp`, 't-banco'),
});

test('B57-32b B7: o nome "<codigo>.jpg" nao vira data; so "<ms>_<algo>", entre 2015 e agora, e nunca o proprio codigo', () => {
  assert.equal(enviadaPeloNome(`Products/${PEIXE}/images/${PEIXE}.jpg`, { codigo: PEIXE, agora: AGORA }), null);
  assert.equal(enviadaPeloNome(`Products/${PEIXE}/images/${PEIXE}.webp`, { agora: AGORA }), null);
  assert.equal(enviadaPeloNome(`Products/x/images/${PEIXE}`, { agora: AGORA }), null);
  assert.equal(enviadaPeloNome(`Products/x/images/${PEIXE}_1`, { codigo: PEIXE, agora: AGORA }), null);
  // Fora de 2015 ate agora: depois de agora e antes de 2015.
  assert.equal(enviadaPeloNome('Products/x/images/1796022803563_undefined', { agora: AGORA }), null);
  assert.equal(enviadaPeloNome('Products/x/images/1000000000000_undefined', { agora: AGORA }), null);
  // O formato do painel continua valendo.
  assert.equal(enviadaPeloNome('Products/p1/images/1752191452925_undefined', { agora: AGORA }).toISOString(), '2025-07-10T23:50:52.925Z');
});

test('B57-32b B7: sem data pelo nome, "Enviada em" e a hora de criacao do arquivo no Storage; sem arquivo, o updatedAt; nada passa de hoje', async () => {
  const { banco, bucket, fotos } = await cenario();
  const foto = await imagem(800, 800, '#28a');
  banco.docs.set(`produtosMobile/m-${PEIXE}`, { codbar: PEIXE, nomeProduto: 'PEIXE', images: [doBanco(PEIXE)], createdAt: new Date('2024-05-01T12:00:00Z') });
  banco.docs.set(`produtosMobile/m-${SEM_ARQUIVO}`, { codbar: SEM_ARQUIVO, nomeProduto: 'OUTRO', images: [doBanco(SEM_ARQUIVO)] });
  banco.docs.set('estabelecimentos/zg/Products/peixe', {
    name: 'Peixe Caranha Fresco', barCode: PEIXE, images: [comNome(PEIXE, `${PEIXE}.jpg`, 't-peixe')], updatedAt: new Date('2026-11-28T09:00:00Z'), ...aVenda,
  });
  banco.docs.set('estabelecimentos/zg/Products/outro', {
    name: 'Outro', barCode: SEM_ARQUIVO, images: [comNome(SEM_ARQUIVO, `${SEM_ARQUIVO}.jpg`, 't-outro')], updatedAt: new Date('2026-11-25T09:00:00Z'), ...aVenda,
  });
  bucket.por(`produtosMobile/${PEIXE}.webp`, await imagem(480, 480, '#c63'), ['t-banco'], '2024-05-01T12:00:00Z');
  bucket.por(`Products/${PEIXE}/images/${PEIXE}.jpg`, foto, ['t-peixe'], '2026-11-20T10:00:00.000Z');
  bucket.por(`produtosMobile/${SEM_ARQUIVO}.webp`, await imagem(480, 480, '#c63'), ['t-banco'], '2024-05-01T12:00:00Z');

  const lidos = [];
  const file = bucket.file.bind(bucket);
  bucket.file = (nome) => {
    const arquivo = file(nome);
    return { ...arquivo, getMetadata: () => { lidos.push(nome); return arquivo.getMetadata(); } };
  };

  const resposta = await fotos.atualizacoes({});
  const porCodigo = new Map(resposta.itens.map((item) => [item.codigo, item]));
  assert.equal(porCodigo.get(PEIXE).fotoDaLoja.enviadaEm, '2026-11-20T10:00:00.000Z');
  assert.equal(porCodigo.get(SEM_ARQUIVO).fotoDaLoja.enviadaEm, '2026-11-25T09:00:00.000Z');
  // A data pelo nome do painel continua valendo (feijao e milho).
  assert.equal(porCodigo.get(FEIJAO).fotoDaLoja.enviadaEm, '2025-11-13T00:00:00.000Z');
  resposta.itens.forEach((item) => assert.ok(new Date(item.fotoDaLoja.enviadaEm) <= AGORA, `${item.codigo} ${item.fotoDaLoja.enviadaEm}`));
  // A mais nova primeiro.
  assert.deepEqual(resposta.itens.map((item) => item.codigo), [SEM_ARQUIVO, PEIXE, FEIJAO, MILHO]);
  // As fotos com data pelo nome nao leem o Storage para isso.
  assert.equal(lidos.includes('Products/p3/images/1762992000000_undefined'), false);
  assert.ok(lidos.includes(`Products/${PEIXE}/images/${PEIXE}.jpg`));

  // A hora de criacao fica guardada na lista; a proxima montagem nao le o arquivo de novo.
  lidos.length = 0;
  await fotos.montarLista();
  assert.equal(lidos.includes(`Products/${PEIXE}/images/${PEIXE}.jpg`), false);
  const depois = await fotos.atualizacoes({});
  assert.equal(depois.itens.find((item) => item.codigo === PEIXE).fotoDaLoja.enviadaEm, '2026-11-20T10:00:00.000Z');
});
