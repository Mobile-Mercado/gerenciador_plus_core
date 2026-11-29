import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { AppError } from '../../domain/errors/AppError.js';
import {
  COLECAO_DAS_DECISOES, PASTAS_DE_FOTO_LIDAS, PASTA_DO_BANCO, caminhoDaAnterior, caminhoNoBanco, contarPorVenda, filtrar, idDaDecisao,
  itemForaParaATela, montarAbas, paraData, tokenDaUrl, urlDeDownload, vendaNaTroca,
} from '../../domain/bancoDeFotos/bancoDeFotos.js';
import { codigoDeBarrasValido, caminhoDaFoto } from '../../domain/loja/exclusaoDaLoja.js';
import { productSearchKeys } from '../implantacao/catalogSearchIndex.js';
import { erroDeImagem, LIMITE_ENTRADA_BYTES, LIMITE_PIXELS, MENSAGEM_ACIMA_DO_LIMITE, umaPorVez } from '../cadastro/ImagensDaLoja.js';

// Cadastro de fotos do Admin (cola do Thay B57-23, item 1, e B57-23a, itens 1 e 2).
//
// Leitura: uma varredura das lojas ativas (estabelecimentos que existem; a loja excluida sai dali),
// dos Products de cada uma, do produtosForaDoBanco, do produtosMobile (so os codigos que aparecem) e
// das decisoes ja tomadas, em paralelo, guardada em memoria por 5 minutos (o Core no ar tem 300 s de
// limite por chamada e a varredura passa de um minuto em serie). A tela pagina sobre essa memoria.
// Toda gravacao no banco apaga a memoria; a proxima leitura varre de novo.
//
// Gravacao (so pelo Core): documento em produtosMobile e foto em produtosMobile/<codigo>.webp, sem
// sobrescrever o que ja existe (primeira aba), e a troca da foto do banco pela da loja, com a anterior
// guardada em produtosMobile/anteriores/<codigo>/<ms>.webp (segunda aba). Cada gravacao leva a origem
// (origemDaFoto: "loja" ou "admin", a loja quando houver, a data e quem fez). Docs e fotos que ja
// estao no banco nao ganham origem.

export const VALIDADE_DA_MEMORIA_MS = 5 * 60 * 1000;
export const POR_PAGINA = Object.freeze({ fora: 48, atualizacoes: 12 });
export const ITENS_POR_GRAVACAO = 20;
const CONSULTAS_EM_PARALELO = 48;
const ARQUIVOS_EM_PARALELO = 96;
const LOJAS_EM_PARALELO = 48;
const IN_DO_FIRESTORE = 30;
// Foto do banco: cabe em 800 x 800 e ate 40 KB em WEBP (a regra de foto de produto).
export const MEDIDA_DA_FOTO = 800;
export const LIMITE_DA_FOTO_BYTES = 40 * 1024;

const CAMPOS_DO_PRODUTO = ['barCode', 'barcode', 'name', 'brand', 'marca', 'unitType', 'unityType', 'images', 'isActive', 'isTrashed', 'deletedAt', 'currentPrice', 'quantityInStock', 'updatedAt'];

async function emParalelo(lista, limite, trabalho) {
  const resultados = new Array(lista.length);
  let proximo = 0;
  const rodar = async () => {
    while (proximo < lista.length) {
      const indice = proximo;
      proximo += 1;
      resultados[indice] = await trabalho(lista[indice], indice);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, lista.length) }, rodar));
  return resultados;
}

const pedacos = (lista, tamanho) => Array.from({ length: Math.ceil(lista.length / tamanho) }, (_, indice) => lista.slice(indice * tamanho, (indice + 1) * tamanho));
const iso = (data) => (data ? data.toISOString() : null);
const naoAchou = (erro) => erro?.code === 404 || /No such object/i.test(String(erro?.message));
const jaExiste = (erro) => erro?.code === 412 || /precondition/i.test(String(erro?.message));

// Converte para WEBP de ate 40 KB e 800 x 800 (girando pela camera). Ja em WEBP dentro do limite e da
// medida: fica como esta, sem perder qualidade.
export function converterFotoDoBanco(conteudo) {
  return umaPorVez(async () => {
    if (!conteudo?.length) throw new AppError('Envie uma foto.', { statusCode: 400, code: 'imagem_vazia' });
    if (conteudo.length > LIMITE_ENTRADA_BYTES) throw new AppError(MENSAGEM_ACIMA_DO_LIMITE, { statusCode: 413, code: 'imagem_acima_do_limite' });
    try {
      const opcoes = { failOn: 'none', limitInputPixels: LIMITE_PIXELS };
      const medidas = await sharp(conteudo, opcoes).metadata();
      if (medidas.format === 'webp' && conteudo.length <= LIMITE_DA_FOTO_BYTES && (medidas.width || 0) <= MEDIDA_DA_FOTO
        && (medidas.height || 0) <= MEDIDA_DA_FOTO && !(medidas.orientation > 1)) {
        return { conteudo, largura: medidas.width, altura: medidas.height };
      }
      let escala = 1;
      for (let rodada = 0; rodada < 8; rodada += 1) {
        for (const qualidade of [82, 70, 58, 46]) {
          const { data, info } = await sharp(conteudo, opcoes).rotate()
            .resize({ width: Math.round(MEDIDA_DA_FOTO * escala), height: Math.round(MEDIDA_DA_FOTO * escala), fit: 'inside', withoutEnlargement: true })
            .webp({ quality: qualidade })
            .toBuffer({ resolveWithObject: true });
          if (data.length <= LIMITE_DA_FOTO_BYTES) return { conteudo: data, largura: info.width, altura: info.height };
        }
        escala *= 0.8;
      }
    } catch (erro) {
      throw erroDeImagem(erro);
    }
    throw new AppError('Não deu para reduzir esta foto. Envie outra.', { statusCode: 400, code: 'imagem_nao_reduziu' });
  });
}

async function medidasDe(conteudo) {
  try {
    const { width, height } = await sharp(conteudo, { failOn: 'none', limitInputPixels: LIMITE_PIXELS }).metadata();
    return width && height ? { largura: width, altura: height } : null;
  } catch {
    return null;
  }
}

export class BancoDeFotos {
  constructor({
    firestore, bucket, converter = converterFotoDoBanco, agora = () => new Date(), validadeMs = VALIDADE_DA_MEMORIA_MS, Timestamp = null,
  }) {
    this.firestore = firestore;
    this.bucket = bucket;
    this.converter = converter;
    this.agora = agora;
    this.validadeMs = validadeMs;
    // Com o Timestamp do firebase-admin, createdAt e origemDaFoto.em vao como Timestamp (como o
    // produtosMobile ja grava); sem ele (testes), como Date, que o Firestore grava igual.
    this.Timestamp = Timestamp;
    this.memoria = null;
    this.medidas = new Map();
    this.varreduras = 0;
  }

  data(data) {
    return this.Timestamp ? this.Timestamp.fromDate(data) : data;
  }

  esquecer() {
    this.memoria = null;
    this.medidas.clear();
  }

  // ===== Leitura =====

  async varredura() {
    const agora = this.agora().getTime();
    if (this.memoria && (this.memoria.pronta === false || agora - this.memoria.em < this.validadeMs)) return this.memoria.promessa;
    const promessa = this.varrer();
    const memoria = { em: agora, promessa, pronta: false };
    this.memoria = memoria;
    promessa.then(() => { memoria.pronta = true; memoria.em = this.agora().getTime(); }, () => { if (this.memoria === memoria) this.memoria = null; });
    return promessa;
  }

  async varrer() {
    this.varreduras += 1;
    const inicio = Date.now();
    const [lojasSnap, foraSnap, decisoesSnap] = await Promise.all([
      this.firestore.collection('estabelecimentos').select('name').get(),
      this.firestore.collection('produtosForaDoBanco').get(),
      this.firestore.collection(COLECAO_DAS_DECISOES).get(),
    ]);
    const etapas = { inicio: Date.now() - inicio };
    const lojas = lojasSnap.docs.map((loja) => ({ id: loja.id, nome: (loja.data()?.name || '').trim() || loja.id }));
    const porLoja = await emParalelo(lojas, LOJAS_EM_PARALELO, async (loja) => {
      const snap = await this.firestore.collection('estabelecimentos').doc(loja.id).collection('Products').select(...CAMPOS_DO_PRODUTO).get();
      return snap.docs.map((produto) => ({ lojaId: loja.id, id: produto.id, dados: produto.data() }));
    });
    const produtos = porLoja.flat();
    etapas.produtos = Date.now() - inicio;
    const foraDoBanco = foraSnap.docs.map((documento) => ({ id: documento.id, dados: documento.data() }));
    const codigos = new Set();
    produtos.forEach(({ dados }) => {
      const codigo = String(dados?.barCode ?? dados?.barcode ?? '').trim();
      if (codigoDeBarrasValido(codigo) && Array.isArray(dados.images) && dados.images.length) codigos.add(codigo);
    });
    foraDoBanco.forEach(({ dados }) => { const codigo = String(dados?.codigo ?? '').trim(); if (codigoDeBarrasValido(codigo)) codigos.add(codigo); });
    const noBanco = await this.lerNoBanco([...codigos]);
    etapas.noBanco = Date.now() - inicio;
    const decisoes = new Map(decisoesSnap.docs.map((documento) => [documento.id, documento.data()]));
    const abas = montarAbas({ lojas, produtos, foraDoBanco, noBanco, decisoes });
    // Segunda aba: so o codigo cuja foto do banco (produtosMobile/<codigo>.webp) existe no Storage.
    const codigosDaTroca = [...new Set(abas.atualizacoes.map((troca) => troca.codigo))];
    const arquivos = new Map();
    await emParalelo(codigosDaTroca, ARQUIVOS_EM_PARALELO, async (codigo) => {
      arquivos.set(codigo, await this.metadados(caminhoNoBanco(codigo)));
    });
    etapas.arquivos = Date.now() - inicio;
    const semArquivoNoBanco = new Set(codigosDaTroca.filter((codigo) => !arquivos.get(codigo)));
    const atualizacoes = abas.atualizacoes.filter((troca) => !semArquivoNoBanco.has(troca.codigo)).map((troca) => {
      const arquivo = arquivos.get(troca.codigo);
      const criados = troca.docsDoBanco.map((doc) => doc.criadoEm).filter(Boolean).sort((a, b) => a - b);
      return {
        ...troca,
        banco: {
          caminho: caminhoNoBanco(troca.codigo),
          url: urlDeDownload(this.bucket?.name, caminhoNoBanco(troca.codigo), arquivo.tokens[0]),
          bytes: arquivo.bytes,
          desde: criados[0] || arquivo.criadoEm,
        },
      };
    });
    return {
      lojas, nomes: abas.nomes, fora: abas.fora, atualizacoes, noBanco,
      // Para o relatorio: codigos no banco com foto propria de loja, mas sem produtosMobile/<codigo>.webp.
      semArquivoNoBanco,
      produtos: produtos.length,
      ms: Date.now() - inicio,
      etapas,
      em: this.agora(),
    };
  }

  // produtosMobile pelos codigos, de 30 em 30 (o limite do "in"), em paralelo.
  async lerNoBanco(codigos) {
    const noBanco = new Map();
    await emParalelo(pedacos(codigos, IN_DO_FIRESTORE), CONSULTAS_EM_PARALELO, async (grupo) => {
      const snap = await this.firestore.collection(PASTA_DO_BANCO).where('codbar', 'in', grupo).select('codbar', 'images', 'createdAt').get();
      snap.docs.forEach((documento) => {
        const dados = documento.data() || {};
        const codigo = String(dados.codbar ?? '').trim();
        if (!noBanco.has(codigo)) noBanco.set(codigo, []);
        noBanco.get(codigo).push({ id: documento.id, caminho: caminhoDaFoto(Array.isArray(dados.images) ? dados.images[0] : null), criadoEm: paraData(dados.createdAt) });
      });
    });
    return noBanco;
  }

  async metadados(caminho) {
    if (!this.bucket) return null;
    try {
      const [meta] = await this.bucket.file(caminho).getMetadata();
      const tokens = String(meta?.metadata?.firebaseStorageDownloadTokens || '').split(',').map((token) => token.trim()).filter(Boolean);
      return {
        bytes: Number(meta?.size) || null, criadoEm: paraData(meta?.timeCreated), tokens, geracao: meta?.generation ?? null, contentType: meta?.contentType || null,
      };
    } catch (erro) {
      if (naoAchou(erro)) return null;
      throw erro;
    }
  }

  // Tamanho em px (baixa o arquivo; guardado em memoria junto da varredura).
  async medidasDoArquivo(caminho) {
    if (!this.bucket || !caminho) return null;
    if (!this.medidas.has(caminho)) {
      this.medidas.set(caminho, (async () => {
        try {
          const [conteudo] = await this.bucket.file(caminho).download();
          return { ...(await medidasDe(conteudo)), bytes: conteudo.length };
        } catch (erro) {
          if (naoAchou(erro)) return null;
          this.medidas.delete(caminho);
          throw erro;
        }
      })());
    }
    return this.medidas.get(caminho);
  }

  respostaBase(varredura, aba, lista, filtros, vendaDe) {
    const cursor = Math.max(0, Number(filtros.cursor) || 0);
    const limite = POR_PAGINA[aba];
    const lojasComItem = new Set();
    varredura.fora.forEach((item) => Object.keys(item.lojas).forEach((id) => lojasComItem.add(id)));
    varredura.atualizacoes.forEach((troca) => lojasComItem.add(troca.lojaId));
    return {
      cursor,
      limite,
      pagina: lista.slice(cursor, cursor + limite),
      resposta: {
        total: lista.length,
        proximo: cursor + limite < lista.length ? String(cursor + limite) : null,
        totais: { fora: varredura.fora.length, atualizacoes: varredura.atualizacoes.length },
        porVenda: contarPorVenda(filtrar(aba === 'fora' ? varredura.fora : varredura.atualizacoes, { busca: filtros.busca }), filtros.lojaId, vendaDe),
        lojas: [...lojasComItem].map((id) => ({ id, nome: varredura.nomes.get(id) || id })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
        atualizadoEm: iso(varredura.em),
      },
    };
  }

  // Primeira aba: "Adicionadas por lojistas (fora do banco)".
  async fora(filtros = {}) {
    const varredura = await this.varredura();
    const lista = filtrar(varredura.fora, filtros);
    const { pagina, resposta } = this.respostaBase(varredura, 'fora', lista, filtros, (item, loja) => item.lojas[loja]);
    const itens = await emParalelo(pagina, ARQUIVOS_EM_PARALELO, async (item) => {
      const tela = itemForaParaATela(item, varredura.nomes);
      // Foto guardada (produtosForaDoBanco/) nao tem URL gravada: monta pela chave do arquivo, se houver.
      tela.fotos = await Promise.all(tela.fotos.map(async (foto) => {
        if (foto.url) return foto;
        const meta = await this.metadados(foto.caminho).catch(() => null);
        return { ...foto, url: urlDeDownload(this.bucket?.name, foto.caminho, meta?.tokens?.[0]) };
      }));
      return tela;
    });
    // "Selecionar todas" leva todos os codigos do filtro (com quantos nao abrem e quantas fotos).
    return { ...resposta, itens, codigos: lista.map((item) => [item.codigo, item.semFoto, item.fotos.length]) };
  }

  // Segunda aba: "Atualizacoes dos lojistas".
  async atualizacoes(filtros = {}) {
    const varredura = await this.varredura();
    const lista = filtrar(varredura.atualizacoes, filtros, vendaNaTroca);
    const { pagina, resposta } = this.respostaBase(varredura, 'atualizacoes', lista, filtros, vendaNaTroca);
    const itens = await emParalelo(pagina, 6, async (troca) => {
      const [banco, loja] = await Promise.all([
        this.medidasDoArquivo(troca.banco.caminho).catch(() => null),
        this.medidasDoArquivo(troca.fotoDaLoja.caminho).catch(() => null),
      ]);
      return {
        codigo: troca.codigo,
        nome: troca.nome,
        loja: { id: troca.lojaId, nome: troca.lojaNome, aVenda: troca.venda === 1 },
        usam: troca.usam,
        banco: {
          caminho: troca.banco.caminho, url: troca.banco.url, desde: iso(troca.banco.desde), bytes: banco?.bytes ?? troca.banco.bytes, largura: banco?.largura ?? null, altura: banco?.altura ?? null,
        },
        fotoDaLoja: {
          caminho: troca.fotoDaLoja.caminho, url: troca.fotoDaLoja.url, enviadaEm: iso(troca.fotoDaLoja.enviadaEm), bytes: loja?.bytes ?? null, largura: loja?.largura ?? null, altura: loja?.altura ?? null,
        },
      };
    });
    return { ...resposta, itens };
  }

  // Arquivo de foto de produto lido pelo Core (a tela nao le o Storage); so as pastas de foto.
  async arquivo(caminho) {
    const limpo = String(caminho || '');
    if (!PASTAS_DE_FOTO_LIDAS.some((pasta) => limpo.startsWith(pasta)) || limpo.includes('..')) {
      throw new AppError('Foto não encontrada.', { statusCode: 404, code: 'banco_foto_nao_encontrada' });
    }
    try {
      const arquivo = this.bucket.file(limpo);
      const [[conteudo], meta] = await Promise.all([arquivo.download(), this.metadados(limpo)]);
      return { conteudo, contentType: meta?.contentType || 'application/octet-stream' };
    } catch (erro) {
      if (naoAchou(erro)) throw new AppError('Foto não encontrada.', { statusCode: 404, code: 'banco_foto_nao_encontrada' });
      throw erro;
    }
  }

  // ===== Gravacao =====

  origem({ origem, loja = null, ator }) {
    return {
      origem, loja: loja ? { id: loja.id, nome: loja.nome || null } : null, em: this.data(this.agora()), por: { uid: ator?.uid || null, email: ator?.email || null },
    };
  }

  imagemDoBanco(codigo, token) {
    const caminho = caminhoNoBanco(codigo);
    return {
      fileName: `${codigo}.webp`, fileUrl: urlDeDownload(this.bucket?.name, caminho, token), folderPath: PASTA_DO_BANCO, itsFromPlatform: true, quality: 100, reference: caminho,
    };
  }

  async jaNoBanco(codigo, transacao = null) {
    const consulta = this.firestore.collection(PASTA_DO_BANCO).where('codbar', '==', codigo).limit(1);
    const snap = transacao ? await transacao.get(consulta) : await consulta.get();
    return !snap.empty;
  }

  // Grava produtosMobile/<codigo>.webp so se ainda nao existe (ifGenerationMatch 0). A chave nova vai
  // junto das chaves dos produtos que ja apontam para esse arquivo (assim eles passam a abrir).
  async gravarArquivoNovo(codigo, conteudo, tokensExtras = []) {
    const token = randomUUID();
    const arquivo = this.bucket.file(caminhoNoBanco(codigo));
    try {
      await arquivo.save(conteudo, {
        contentType: 'image/webp',
        resumable: false,
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { metadata: { firebaseStorageDownloadTokens: [token, ...tokensExtras.filter((extra) => extra !== token)].join(',') } },
      });
    } catch (erro) {
      if (jaExiste(erro)) return null;
      throw erro;
    }
    return { token, arquivo };
  }

  // Cria o documento do produtosMobile (sem sobrescrever: se outro ja tem o codbar, nao cria).
  async criarDocumento(codigo, dados, imagem, origemDaFoto) {
    const ref = this.firestore.collection(PASTA_DO_BANCO).doc();
    const nome = dados.nome || codigo;
    const chaves = productSearchKeys({ name: nome, barCode: codigo });
    const documento = {
      id: ref.id,
      codbar: codigo,
      hasBarCode: true,
      nomeProduto: nome,
      marca: dados.marca || '',
      ...(dados.unidade ? { unityType: dados.unidade } : {}),
      images: imagem ? [imagem] : [],
      shelves: [],
      shelvesIds: [],
      categoriesIds: [],
      subcategoriesIds: [],
      searchIndex: chaves,
      wordKeys: chaves,
      createdAt: this.data(this.agora()),
      origemDaFoto,
    };
    return this.firestore.runTransaction(async (transacao) => {
      if (await this.jaNoBanco(codigo, transacao)) return false;
      transacao.create(ref, documento);
      return true;
    });
  }

  async gravarDecisao(codigo, lojaId, caminho, decisao, ator, extras = {}) {
    await this.firestore.collection(COLECAO_DAS_DECISOES).doc(idDaDecisao(codigo, lojaId)).set({
      codigo, lojaId, caminho, decisao, em: this.data(this.agora()), por: { uid: ator?.uid || null, email: ator?.email || null }, ...extras,
    });
  }

  exigirBucket() {
    if (!this.bucket) throw new AppError('Armazenamento de imagens não configurado.', { statusCode: 503, code: 'imagem_sem_bucket' });
  }

  // Primeira aba, "Adicionar ao banco": itens [{ codigo, caminho? }] (caminho = a foto escolhida; sem
  // ele, a primeira). Devolve as adicionadas e as que nao foram gravadas, com o motivo.
  async adicionar(itens, ator) {
    this.exigirBucket();
    const varredura = await this.varredura();
    const porCodigo = new Map(varredura.fora.map((item) => [item.codigo, item]));
    const adicionadas = [];
    const naoGravadas = [];
    try {
      for (const { codigo, caminho } of itens) {
        const item = porCodigo.get(codigo);
        if (!item) { naoGravadas.push({ codigo, motivo: 'fora_da_lista' }); continue; }
        if (await this.jaNoBanco(codigo)) { naoGravadas.push({ codigo, motivo: 'ja_no_banco' }); continue; }
        const foto = caminho ? item.fotos.find((opcao) => opcao.caminho === caminho) : item.fotos[0];
        if (caminho && !foto) { naoGravadas.push({ codigo, motivo: 'foto_fora_do_item' }); continue; }
        // Sem foto (guardado de loja excluida que veio sem foto): so pelo "Enviar outra foto".
        if (!foto) { naoGravadas.push({ codigo, motivo: 'sem_foto' }); continue; }
        let conteudo;
        try {
          [conteudo] = await this.bucket.file(foto.caminho).download();
        } catch (erro) {
          if (!naoAchou(erro)) throw erro;
          naoGravadas.push({ codigo, motivo: 'foto_nao_esta_no_storage' });
          continue;
        }
        conteudo = (await this.converter(conteudo)).conteudo;
        const lojaId = foto.lojas[0] || null;
        const resultado = await this.gravarNoBanco(codigo, item, conteudo, this.origem({ origem: 'loja', loja: lojaId ? { id: lojaId, nome: varredura.nomes.get(lojaId) } : null, ator }));
        if (!resultado.gravada) { naoGravadas.push({ codigo, motivo: resultado.motivo }); continue; }
        // As fotos das lojas deste codigo nao voltam como "Atualizacao dos lojistas".
        await Promise.all(item.fotos.flatMap((opcao) => opcao.lojas.map((loja) => this.gravarDecisao(codigo, loja, opcao.caminho, 'adicionada', ator, { escolhida: opcao === foto }))));
        adicionadas.push(codigo);
      }
    } finally {
      if (adicionadas.length) this.esquecer();
    }
    return { adicionadas, naoGravadas };
  }

  async gravarNoBanco(codigo, item, conteudo, origemDaFoto) {
    let gravado = null;
    if (conteudo) {
      gravado = await this.gravarArquivoNovo(codigo, conteudo, item.tokensSemFoto || []);
      if (!gravado) return { gravada: false, motivo: 'arquivo_existe' };
    }
    const unidade = item.origens?.map((origem) => origem.unidade).find(Boolean) || null;
    const criado = await this.criarDocumento(codigo, { nome: item.nome, marca: item.marca, unidade }, gravado ? this.imagemDoBanco(codigo, gravado.token) : null, origemDaFoto);
    if (!criado) {
      // Outro gravou o codigo no meio: tira o arquivo que acabou de entrar.
      if (gravado) await gravado.arquivo.delete().catch(() => {});
      return { gravada: false, motivo: 'ja_no_banco' };
    }
    return { gravada: true };
  }

  // Segunda aba, "Trocar no banco": a foto da loja vira a do banco.
  async trocar({ codigo, lojaId }, ator) {
    this.exigirBucket();
    const troca = await this.acharTroca(codigo, lojaId);
    let conteudo;
    try {
      [conteudo] = await this.bucket.file(troca.fotoDaLoja.caminho).download();
    } catch (erro) {
      if (naoAchou(erro)) throw new AppError('A foto da loja não está mais no armazenamento.', { statusCode: 409, code: 'banco_foto_da_loja_sumiu' });
      throw erro;
    }
    const { conteudo: webp } = await this.converter(conteudo);
    const resultado = await this.substituir(codigo, webp, this.origem({ origem: 'loja', loja: { id: troca.lojaId, nome: troca.lojaNome }, ator }));
    await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'trocada', ator, { anterior: resultado.anterior });
    this.esquecer();
    return { codigo, lojaId, ...resultado };
  }

  // "Manter a do banco": so tira o item da lista (a decisao fica gravada).
  async manter({ codigo, lojaId }, ator) {
    const troca = await this.acharTroca(codigo, lojaId);
    await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'manter', ator);
    // So esta decisao mudou: tira o item da memoria sem varrer de novo.
    const varredura = await this.varredura();
    varredura.atualizacoes = varredura.atualizacoes.filter((item) => !(item.codigo === codigo && item.lojaId === lojaId));
    return { codigo, lojaId, mantida: true };
  }

  // "Enviar outra foto": codigo fora do banco entra como na primeira aba (origem admin); codigo no
  // banco troca a foto do banco (origem admin), guardando a anterior.
  async enviarFoto({ codigo, lojaId = null, conteudo }, ator) {
    this.exigirBucket();
    if (!codigoDeBarrasValido(codigo)) throw new AppError('Código de barras inválido.', { statusCode: 400, code: 'banco_codigo_invalido' });
    const { conteudo: webp } = await this.converter(conteudo);
    const origemDaFoto = this.origem({ origem: 'admin', ator });
    if (!(await this.jaNoBanco(codigo))) {
      const varredura = await this.varredura();
      const item = varredura.fora.find((opcao) => opcao.codigo === codigo);
      if (!item) throw new AppError('Este produto não está mais na lista.', { statusCode: 409, code: 'banco_fora_da_lista' });
      const resultado = await this.gravarNoBanco(codigo, item, webp, origemDaFoto);
      if (!resultado.gravada) throw new AppError('Este código já tem foto no banco.', { statusCode: 409, code: `banco_${resultado.motivo}` });
      await Promise.all(item.fotos.flatMap((opcao) => opcao.lojas.map((loja) => this.gravarDecisao(codigo, loja, opcao.caminho, 'enviada', ator))));
      this.esquecer();
      return { codigo, adicionada: true };
    }
    const troca = lojaId ? await this.acharTroca(codigo, lojaId) : null;
    const resultado = await this.substituir(codigo, webp, origemDaFoto);
    if (troca) await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'enviada', ator, { anterior: resultado.anterior });
    this.esquecer();
    return { codigo, trocada: true, ...resultado };
  }

  async acharTroca(codigo, lojaId) {
    const varredura = await this.varredura();
    const troca = varredura.atualizacoes.find((item) => item.codigo === codigo && item.lojaId === lojaId);
    if (!troca) throw new AppError('Esta atualização não está mais na lista.', { statusCode: 409, code: 'banco_troca_fora_da_lista' });
    return troca;
  }

  // Troca o conteudo de produtosMobile/<codigo>.webp: a anterior e copiada para
  // produtosMobile/anteriores/<codigo>/<ms>.webp, e a nova entra com as mesmas chaves de download (os
  // produtos que usam a foto do banco continuam abrindo e passam a mostrar a nova). Os documentos do
  // produtosMobile com esse codbar ganham origemDaFoto e fotoAnterior; o que nao apontava para o
  // arquivo do banco passa a apontar.
  async substituir(codigo, webp, origemDaFoto) {
    const caminho = caminhoNoBanco(codigo);
    const atual = await this.metadados(caminho);
    if (!atual) throw new AppError('A foto do banco deste código não está no armazenamento.', { statusCode: 409, code: 'banco_sem_arquivo' });
    const ms = this.agora().getTime();
    const anterior = caminhoDaAnterior(codigo, ms);
    await this.bucket.file(caminho).copy(this.bucket.file(anterior));
    const tokens = atual.tokens.length ? atual.tokens : [randomUUID()];
    try {
      await this.bucket.file(caminho).save(webp, {
        contentType: 'image/webp',
        resumable: false,
        ...(atual.geracao !== null && atual.geracao !== undefined ? { preconditionOpts: { ifGenerationMatch: atual.geracao } } : {}),
        metadata: { metadata: { firebaseStorageDownloadTokens: tokens.join(',') } },
      });
    } catch (erro) {
      if (jaExiste(erro)) throw new AppError('A foto do banco mudou enquanto você trocava. Abra de novo e confira.', { statusCode: 409, code: 'banco_mudou_no_meio' });
      throw erro;
    }
    const docs = await this.firestore.collection(PASTA_DO_BANCO).where('codbar', '==', codigo).get();
    const imagem = this.imagemDoBanco(codigo, tokens[0]);
    const lote = this.firestore.batch();
    docs.docs.forEach((documento) => {
      const atualDoDoc = caminhoDaFoto((documento.data()?.images || [])[0]);
      lote.update(documento.ref, {
        origemDaFoto,
        fotoAnterior: { caminho: anterior, guardadaEm: this.data(new Date(ms)), caminhoDoDocAntes: atualDoDoc || null },
        ...(atualDoDoc === caminho ? {} : { images: [imagem] }),
      });
    });
    if (docs.docs.length) await lote.commit();
    return { anterior, documentos: docs.docs.length };
  }
}

export const MOTIVOS_DE_NAO_GRAVAR = Object.freeze(['fora_da_lista', 'ja_no_banco', 'arquivo_existe', 'foto_fora_do_item', 'sem_foto', 'foto_nao_esta_no_storage']);
export { tokenDaUrl };
