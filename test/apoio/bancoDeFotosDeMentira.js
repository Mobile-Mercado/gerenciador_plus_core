// Banco falso do Cadastro de fotos (cola B57-23, B57-23a e B57-28): Storage em memoria e o cenario de
// lojas, produtos, produtosMobile e produtosForaDoBanco usado nos testes do Core.
import sharp from 'sharp';
import { BancoDeFotos } from '../../src/application/admin/BancoDeFotos.js';
import { FirestoreEmMemoria } from './firestoreEmMemoria.js';

export const AGORA = new Date('2026-11-28T12:00:00Z');
export const BUCKET = 'demo-fotos.appspot.com';
export const ARROZ = '7891000100103';
export const SABAO = '036000291452';
export const CAFE = '7896004000015';
export const LEITE = '96385074';
export const FEIJAO = '7891234567895';
export const MILHO = '17891000100100';
export const urlDe = (caminho, token) => `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(caminho)}?alt=media&token=${token}`;

export class BucketEmMemoria {
  constructor(arquivos = {}) {
    this.name = BUCKET;
    this.arquivos = new Map();
    this.geracao = 0;
    this.saves = [];
    this.copias = [];
    this.apagados = [];
    Object.entries(arquivos).forEach(([nome, { conteudo, tokens = [], criadoEm = '2024-03-10T10:00:00Z' }]) => this.por(nome, conteudo, tokens, criadoEm));
  }

  por(nome, conteudo, tokens, criadoEm = AGORA.toISOString()) {
    this.geracao += 1;
    this.arquivos.set(nome, {
      conteudo: Buffer.from(conteudo), tokens, criadoEm, geracao: String(this.geracao), contentType: 'image/webp',
    });
  }

  file(nome) {
    const bucket = this;
    const achar = () => {
      const arquivo = bucket.arquivos.get(nome);
      if (!arquivo) throw Object.assign(new Error(`No such object: ${BUCKET}/${nome}`), { code: 404 });
      return arquivo;
    };
    return {
      name: nome,
      async getMetadata() {
        const arquivo = achar();
        return [{
          size: String(arquivo.conteudo.length), timeCreated: arquivo.criadoEm, generation: arquivo.geracao, contentType: arquivo.contentType,
          metadata: arquivo.tokens.length ? { firebaseStorageDownloadTokens: arquivo.tokens.join(',') } : {},
        }];
      },
      async download() { return [Buffer.from(achar().conteudo)]; },
      async save(conteudo, opcoes = {}) {
        const atual = bucket.arquivos.get(nome);
        const exigida = opcoes.preconditionOpts?.ifGenerationMatch;
        if (exigida !== undefined && String(exigida) !== String(atual ? atual.geracao : 0)) {
          throw Object.assign(new Error('At least one of the pre-conditions you specified did not hold.'), { code: 412 });
        }
        const tokens = String(opcoes.metadata?.metadata?.firebaseStorageDownloadTokens || '').split(',').filter(Boolean);
        bucket.saves.push({ nome, tokens, contentType: opcoes.contentType });
        bucket.por(nome, conteudo, tokens);
      },
      async copy(destino) {
        const arquivo = achar();
        const alvo = typeof destino === 'string' ? destino : destino.name;
        bucket.copias.push([nome, alvo]);
        bucket.por(alvo, arquivo.conteudo, arquivo.tokens, arquivo.criadoEm);
      },
      async delete() { achar(); bucket.apagados.push(nome); bucket.arquivos.delete(nome); },
    };
  }
}

export async function imagem(largura, altura, cor = '#c33') {
  return sharp({ create: { width: largura, height: altura, channels: 3, background: cor } }).png().toBuffer();
}

export const aVenda = { isActive: true, isTrashed: false, currentPrice: 9.9, quantityInStock: 5 };
export const parado = { isActive: false, isTrashed: false, currentPrice: 9.9 };
export const doBanco = (codigo, token = 't-banco') => ({ fileName: `${codigo}.webp`, folderPath: 'produtosMobile', reference: `produtosMobile/${codigo}.webp`, fileUrl: urlDe(`produtosMobile/${codigo}.webp`, token) });
export const propria = (id, ms, token = `t-${id}`) => ({ fileName: `${ms}_undefined`, folderPath: `Products/${id}/images`, fileUrl: urlDe(`Products/${id}/images/${ms}_undefined`, token) });

export async function cenario() {
  const fotoDaLoja = await imagem(1000, 1000, '#36c');
  const fotoDoBanco = await imagem(480, 480, '#c63');
  const banco = new FirestoreEmMemoria({
    'estabelecimentos/zg': { name: 'Zero Grau' },
    'estabelecimentos/gs': { name: 'G&S Atacarejo' },
    // Arroz: fora do banco, foto propria na Zero Grau (a venda) e outra na G&S (parado).
    'estabelecimentos/zg/Products/p1': { name: 'Arroz tipo 1 5 kg', barCode: ARROZ, brand: 'Tio', unitType: 'un', images: [propria('p1', 1752191452925)], ...aVenda },
    'estabelecimentos/gs/Products/q1': { name: 'Arroz T1 5kg', barCode: ARROZ, images: [propria('q1', 1752191000000)], ...parado },
    // Arroz: dois produtos apontam para produtosMobile/<arroz>.webp, que nao existe: hoje nao abrem.
    'estabelecimentos/gs/Products/q2': { name: 'Arroz', barCode: ARROZ, images: [doBanco(ARROZ, 'tk-velho-1')], ...aVenda },
    'estabelecimentos/zg/Products/p9': { name: 'Arroz', barCode: ARROZ, images: [doBanco(ARROZ, 'tk-velho-2')], ...aVenda },
    // Produto excluido (deletedAt) nao entra.
    'estabelecimentos/zg/Products/p2': { name: 'Excluido', barCode: LEITE, images: [propria('p2', 1752191452000)], deletedAt: AGORA, ...aVenda },
    // Feijao: esta no banco com foto (produtosMobile/<feijao>.webp); a Zero Grau tem foto propria.
    'estabelecimentos/zg/Products/p3': { name: 'Feijão carioca 1 kg', barCode: FEIJAO, images: [propria('p3', 1762992000000)], ...aVenda },
    'estabelecimentos/zg/Products/p4': { name: 'Feijão', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...aVenda },
    'estabelecimentos/gs/Products/q3': { name: 'Feijão', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...parado },
    'estabelecimentos/gs/Products/q4': { name: 'Feijão 2', barCode: FEIJAO, images: [doBanco(FEIJAO)], ...aVenda },
    // Milho: no banco sem produtosMobile/<milho>.webp no Storage. Desde a B57-28 (item 9) entra na
    // segunda aba com o lado "Banco" sem foto. Um produto da Zero Grau aponta para o arquivo que falta.
    'estabelecimentos/gs/Products/q5': { name: 'Milho verde', barCode: MILHO, images: [propria('q5', 1762000000000)], ...aVenda },
    'estabelecimentos/zg/Products/p8': { name: 'Milho', barCode: MILHO, images: [doBanco(MILHO, 'tk-milho')], ...parado },
    // Sabao sem foto nenhuma: nao entra.
    'estabelecimentos/gs/Products/q6': { name: 'Sabão', barCode: SABAO, images: [], ...aVenda },
    'produtosMobile/m1': { codbar: FEIJAO, nomeProduto: 'FEIJAO', images: [doBanco(FEIJAO)], createdAt: new Date('2024-03-01T12:00:00Z') },
    'produtosMobile/m2': { codbar: MILHO, nomeProduto: 'MILHO' },
    // Cafe: guardado de loja excluida, com foto; Leite: guardado sem foto.
    [`produtosForaDoBanco/velha_${CAFE}`]: {
      nome: 'Café torrado 500 g', codigo: CAFE, marca: 'Bom', unidade: 'un', foto: { caminho: `produtosForaDoBanco/velha/${CAFE}/c.jpg`, origem: 'Products/x/images/c.jpg' }, lojaDeOrigem: { id: 'velha', nome: 'Mercado Antigo' }, guardadoEm: AGORA,
    },
    [`produtosForaDoBanco/velha_${LEITE}`]: { nome: 'Leite integral 1 L', codigo: LEITE, foto: null, lojaDeOrigem: { id: 'velha', nome: 'Mercado Antigo' } },
  });
  const bucket = new BucketEmMemoria({
    'Products/p1/images/1752191452925_undefined': { conteudo: fotoDaLoja, tokens: ['t-p1'] },
    'Products/q1/images/1752191000000_undefined': { conteudo: await imagem(600, 600, '#9c3'), tokens: ['t-q1'] },
    'Products/p3/images/1762992000000_undefined': { conteudo: fotoDaLoja, tokens: ['t-p3'] },
    'Products/q5/images/1762000000000_undefined': { conteudo: fotoDaLoja, tokens: ['t-q5'] },
    [`produtosMobile/${FEIJAO}.webp`]: { conteudo: fotoDoBanco, tokens: ['t-banco'], criadoEm: '2023-08-01T10:00:00Z' },
    [`produtosForaDoBanco/velha/${CAFE}/c.jpg`]: { conteudo: await imagem(300, 300, '#630'), tokens: ['t-cafe'] },
  });
  let agora = AGORA;
  const relogio = { agora: () => agora, avancar: (ms) => { agora = new Date(agora.getTime() + ms); } };
  const fotos = new BancoDeFotos({ firestore: banco, bucket, agora: relogio.agora });
  return { banco, bucket, fotos, relogio };
}
