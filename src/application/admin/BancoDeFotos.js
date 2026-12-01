import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { AppError } from '../../domain/errors/AppError.js';
import {
  COLECAO_DAS_DECISOES, PASTAS_DE_FOTO_LIDAS, PASTA_DO_BANCO, caminhoDaAnterior, caminhoNoBanco, contarPorVenda, dataDeFotoValida, filtrar,
  idDaDecisao, itemForaParaATela, montarAbas, ordemDasAtualizacoes, paraData, tokenDaUrl, urlDeDownload, vendaNaTroca,
} from '../../domain/bancoDeFotos/bancoDeFotos.js';
import { codigoDeBarrasValido, caminhoDaFoto } from '../../domain/loja/exclusaoDaLoja.js';
import { productSearchKeys } from '../implantacao/catalogSearchIndex.js';
import { erroDeImagem, LIMITE_ENTRADA_BYTES, LIMITE_PIXELS, MENSAGEM_ACIMA_DO_LIMITE, umaPorVez } from '../cadastro/ImagensDaLoja.js';

// Cadastro de fotos do Admin (cola do Thay B57-23, item 1, e B57-23a, itens 1 e 2).
//
// Varredura: as lojas ativas (estabelecimentos que existem; a loja excluida sai dali), os Products de
// cada uma, o produtosForaDoBanco, o produtosMobile (so os codigos que aparecem) e as decisoes ja
// tomadas, em paralelo. Ela leva de 74 a 98 s em producao, entao so roda na montagem da lista pronta
// (cola B57-28, item 10; ver "Lista pronta" abaixo); a tela pagina sobre a lista guardada.
//
// Gravacao (so pelo Core): documento em produtosMobile e foto em produtosMobile/<codigo>.webp, sem
// sobrescrever o que ja existe (primeira aba), e a troca da foto do banco pela da loja, com a anterior
// guardada em produtosMobile/anteriores/<codigo>/<ms>.webp (segunda aba). Cada gravacao leva a origem
// (origemDaFoto: "loja" ou "admin", a loja quando houver, a data e quem fez). Docs e fotos que ja
// estao no banco nao ganham origem.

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
// Date da varredura ou texto ISO da lista guardada.
const iso = (data) => {
  if (!data) return null;
  return typeof data === 'string' ? data : data.toISOString();
};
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

// ===== Lista pronta (cola B57-28, item 10) =====
// A varredura (74 a 98 s em producao) nao roda mais na abertura da tela: ela monta a lista das duas abas
// e o Core guarda o resultado pronto no Firestore, em partes de ate 400 itens:
//   bancoDeFotosLista/estado                 { geracao, versao, montadaEm, ms, totais, nomes, partes }
//   bancoDeFotosLista/estado/partes/{id}     { geracao, aba, n, quantos, itensGz } (itens em JSON com gzip,
//                                            em base64: ~5 vezes menor para ler)
//   bancoDeFotosLista/trava                  { ate, por } (uma montagem por vez, entre instancias)
// A tela le o estado e as partes da geracao dele (guardadas em memoria por geracao e versao). Cada
// gravacao do Admin muda so os itens dela, numa transacao, e sobe a versao. Montam a lista: a agenda
// (POST /interno/banco-de-fotos/montar), o "montar" do Admin e, uma vez, a primeira abertura sem lista.
// Tudo isso so o Core grava: o Firestore nega o cliente (regra padrao "allow read, write: if false").
export const COLECAO_DA_LISTA = 'bancoDeFotosLista';
export const ITENS_POR_PARTE = 400;
export const DURACAO_DA_TRAVA_MS = 10 * 60 * 1000;
const ABAS_GUARDADAS = ['fora', 'atualizacoes'];
const paraGuardar = (valor) => JSON.parse(JSON.stringify(valor));
// A mesma foto da loja: mesmo caminho e mesma URL (o arquivo regravado no mesmo caminho ganha outra chave).
const chaveDaFotoDaLoja = (foto) => `${foto?.caminho || ''}|${foto?.url || ''}`;
export const empacotar = (itens) => ({ quantos: itens.length, itensGz: gzipSync(Buffer.from(JSON.stringify(itens))).toString('base64') });
export const desempacotar = (parte) => (parte?.itensGz ? JSON.parse(gunzipSync(Buffer.from(parte.itensGz, 'base64')).toString('utf8')) : (parte?.itens || []));

export class BancoDeFotos {
  constructor({
    firestore, bucket, converter = converterFotoDoBanco, agora = () => new Date(), Timestamp = null,
  }) {
    this.firestore = firestore;
    this.bucket = bucket;
    this.converter = converter;
    this.agora = agora;
    // Com o Timestamp do firebase-admin, createdAt e origemDaFoto.em vao como Timestamp (como o
    // produtosMobile ja grava); sem ele (testes), como Date, que o Firestore grava igual.
    this.Timestamp = Timestamp;
    this.lista = null;
    this.montando = null;
    this.varreduras = 0;
    this.leiturasDaLista = 0;
  }

  data(data) {
    return this.Timestamp ? this.Timestamp.fromDate(data) : data;
  }

  get refDoEstado() { return this.firestore.collection(COLECAO_DA_LISTA).doc('estado'); }

  get refDasPartes() { return this.refDoEstado.collection('partes'); }

  // Apaga a lista desta instancia (a proxima leitura le o Firestore de novo).
  esquecer() {
    this.lista = null;
  }

  // ===== Varredura (so na montagem) =====

  // criadasAntes: hora de criacao das fotos das lojas ja lida na lista anterior (chaveDaFotoDaLoja ->
  // texto ISO), para nao ler de novo o mesmo arquivo.
  async varrer({ criadasAntes = new Map() } = {}) {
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
    const abas = montarAbas({
      lojas, produtos, foraDoBanco, noBanco, decisoes, agora: this.agora(),
    });
    // Foto do banco de cada codigo da segunda aba: produtosMobile/<codigo>.webp no Storage. Sem o arquivo
    // (cola B57-28, item 9), o card entra com o lado "Banco" sem foto. Junto, a hora de criacao das fotos
    // das lojas sem data pelo nome (cola B57-32b, item B7).
    const codigosDaTroca = [...new Set(abas.atualizacoes.map((troca) => troca.codigo))];
    const arquivos = new Map();
    const [, criadas] = await Promise.all([
      emParalelo(codigosDaTroca, ARQUIVOS_EM_PARALELO, async (codigo) => {
        arquivos.set(codigo, await this.metadados(caminhoNoBanco(codigo)));
      }),
      this.datasDaLoja(abas.atualizacoes, criadasAntes),
    ]);
    etapas.arquivos = Date.now() - inicio;
    const semArquivoNoBanco = new Set(codigosDaTroca.filter((codigo) => !arquivos.get(codigo)));
    const atualizacoes = abas.atualizacoes.map((troca) => {
      const arquivo = arquivos.get(troca.codigo);
      const { docsDoBanco, dataPeloNome: _dataPeloNome, ...resto } = troca;
      const criadaEm = criadas.get(chaveDaFotoDaLoja(troca.fotoDaLoja));
      if (criadaEm) {
        resto.enviadaEm = criadaEm;
        resto.fotoDaLoja = { ...troca.fotoDaLoja, enviadaEm: criadaEm, criadaEm };
      }
      if (!arquivo) return { ...resto, banco: { caminho: null, url: null, bytes: null, desde: null } };
      const criados = docsDoBanco.map((doc) => doc.criadoEm).filter(Boolean).sort((a, b) => a - b);
      return {
        ...resto,
        banco: {
          caminho: caminhoNoBanco(troca.codigo),
          url: urlDeDownload(this.bucket?.name, caminhoNoBanco(troca.codigo), arquivo.tokens[0]),
          bytes: arquivo.bytes,
          desde: criados[0] || arquivo.criadoEm,
        },
      };
    }).sort(ordemDasAtualizacoes);
    return {
      lojas, nomes: abas.nomes, fora: abas.fora, atualizacoes, noBanco, semArquivoNoBanco, produtos: produtos.length, ms: Date.now() - inicio, etapas, em: this.agora(),
    };
  }

  // Cola do Thay B57-32b, item B7: "Enviada em" da foto da loja sem data pelo nome e a hora de criacao
  // do arquivo no Storage (timeCreated), entre 2015 e agora. Devolve chaveDaFotoDaLoja -> Date; a foto
  // sem arquivo ou com erro na leitura fica fora (o card segue com o updatedAt do produto).
  async datasDaLoja(trocas, criadasAntes = new Map()) {
    const agora = this.agora();
    const criadas = new Map();
    const faltam = [];
    const vistas = new Set();
    trocas.forEach((troca) => {
      if (troca.dataPeloNome) return;
      const chave = chaveDaFotoDaLoja(troca.fotoDaLoja);
      if (vistas.has(chave)) return;
      vistas.add(chave);
      const antes = dataDeFotoValida(paraData(criadasAntes.get(chave)), agora);
      if (antes) criadas.set(chave, antes);
      else faltam.push(troca.fotoDaLoja);
    });
    await emParalelo(faltam, ARQUIVOS_EM_PARALELO, async (foto) => {
      const meta = await this.metadados(foto.caminho).catch(() => null);
      const criadaEm = dataDeFotoValida(meta?.criadoEm, agora);
      if (criadaEm) criadas.set(chaveDaFotoDaLoja(foto), criadaEm);
    });
    return criadas;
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
    if (!this.bucket || !caminho) return null;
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

  // Tamanho em px e bytes (baixa o arquivo).
  async medidasDoArquivo(caminho) {
    if (!this.bucket || !caminho) return null;
    try {
      const [conteudo] = await this.bucket.file(caminho).download();
      return { ...(await medidasDe(conteudo)), bytes: conteudo.length };
    } catch (erro) {
      if (naoAchou(erro)) return null;
      throw erro;
    }
  }

  // ===== Montagem e leitura da lista pronta =====

  // Uma montagem por vez nesta instancia; entre instancias, a trava no Firestore (10 minutos).
  montarLista(quem = 'admin') {
    if (!this.montando) {
      this.montando = this.montarAgora(quem).finally(() => { this.montando = null; });
    }
    return this.montando;
  }

  async pegarTrava(quem) {
    const ref = this.firestore.collection(COLECAO_DA_LISTA).doc('trava');
    const agora = this.agora().getTime();
    return this.firestore.runTransaction(async (transacao) => {
      const atual = await transacao.get(ref);
      if (atual.exists && Number(atual.data()?.ate) > agora) return false;
      transacao.set(ref, { ate: agora + DURACAO_DA_TRAVA_MS, por: quem });
      return true;
    });
  }

  async montarAgora(quem) {
    const inicio = Date.now();
    if (!(await this.pegarTrava(quem))) {
      throw new AppError('A lista do Cadastro de fotos já está sendo montada.', { statusCode: 409, code: 'banco_lista_montando' });
    }
    try {
      // Medidas (px e KB) ja calculadas na lista anterior valem de novo para o mesmo arquivo.
      const anterior = await this.lerListaGuardada().catch(() => null);
      // A hora de criacao da foto da loja (B57-32b, item B7) tambem, guardada junto do px e KB.
      const medidas = new Map();
      const criadasAntes = new Map();
      (anterior?.atualizacoes || []).forEach((troca) => {
        if (troca.fotoDaLoja?.largura !== undefined) medidas.set(`loja|${troca.fotoDaLoja.caminho}`, troca.fotoDaLoja);
        if (troca.fotoDaLoja?.criadaEm) criadasAntes.set(chaveDaFotoDaLoja(troca.fotoDaLoja), troca.fotoDaLoja.criadaEm);
        if (troca.banco?.caminho && troca.banco.largura !== undefined) medidas.set(`banco|${troca.banco.caminho}|${troca.banco.bytes}`, troca.banco);
      });
      const varredura = await this.varrer({ criadasAntes });
      const fora = varredura.fora.map((item) => paraGuardar({
        codigo: item.codigo,
        nome: item.nome,
        marca: item.marca,
        semFoto: item.semFoto,
        tokensSemFoto: item.tokensSemFoto || [],
        lojas: item.lojas,
        fotos: item.fotos.map(({ caminho, url, lojas, enviadaEm }) => ({ caminho, url, lojas, enviadaEm })),
        origens: item.origens.map(({ lojaId, unidade }) => ({ lojaId, unidade: unidade || null })),
      }));
      const atualizacoes = varredura.atualizacoes.map((troca) => {
        const daLoja = medidas.get(`loja|${troca.fotoDaLoja.caminho}`);
        const doBanco = troca.banco.caminho ? medidas.get(`banco|${troca.banco.caminho}|${troca.banco.bytes}`) : null;
        return paraGuardar({
          codigo: troca.codigo,
          lojaId: troca.lojaId,
          lojaNome: troca.lojaNome,
          nome: troca.nome,
          venda: troca.venda,
          usam: troca.usam,
          tokensUsam: troca.tokensUsam || [],
          fotoDaLoja: {
            caminho: troca.fotoDaLoja.caminho, url: troca.fotoDaLoja.url, enviadaEm: troca.fotoDaLoja.enviadaEm,
            ...(troca.fotoDaLoja.criadaEm ? { criadaEm: troca.fotoDaLoja.criadaEm } : {}),
            ...(daLoja ? { largura: daLoja.largura ?? null, altura: daLoja.altura ?? null, bytes: daLoja.bytes ?? null } : {}),
          },
          banco: {
            ...troca.banco,
            ...(doBanco ? { largura: doBanco.largura ?? null, altura: doBanco.altura ?? null } : {}),
            // Sem foto no banco nao ha o que medir.
            ...(troca.banco.caminho ? {} : { largura: null, altura: null }),
          },
        });
      });
      const geracao = `${this.agora().getTime()}_${randomUUID().slice(0, 8)}`;
      const partes = {};
      const escritas = [];
      for (const aba of ABAS_GUARDADAS) {
        const lista = aba === 'fora' ? fora : atualizacoes;
        const grupos = lista.length ? pedacos(lista, ITENS_POR_PARTE) : [];
        partes[aba] = grupos.length;
        grupos.forEach((itens, n) => escritas.push(this.refDasPartes.doc(`${geracao}_${aba}_${n}`).set({ geracao, aba, n, ...empacotar(itens) })));
      }
      await Promise.all(escritas);
      const totais = { fora: fora.length, atualizacoes: atualizacoes.length };
      await this.refDoEstado.set({
        geracao,
        versao: 0,
        montadaEm: this.data(this.agora()),
        ms: Date.now() - inicio,
        varreduraMs: varredura.ms,
        totais,
        partes,
        nomes: Object.fromEntries(varredura.nomes),
        semArquivoNoBanco: varredura.semArquivoNoBanco.size,
        por: quem,
      });
      // Partes das geracoes anteriores saem depois que o estado ja aponta para a nova.
      const velhas = (await this.refDasPartes.get()).docs.filter((parte) => parte.data()?.geracao !== geracao);
      await Promise.all(velhas.map((parte) => parte.ref.delete()));
      this.lista = null;
      return {
        geracao, totais, partes, ms: Date.now() - inicio, varreduraMs: varredura.ms, etapas: varredura.etapas, semArquivoNoBanco: varredura.semArquivoNoBanco.size,
      };
    } finally {
      await this.firestore.collection(COLECAO_DA_LISTA).doc('trava').delete().catch(() => {});
    }
  }

  // Le o estado e as partes da geracao dele; null se a lista ainda nao foi montada.
  async lerListaGuardada() {
    const estado = await this.refDoEstado.get();
    if (!estado.exists) return null;
    const dados = estado.data();
    const chave = `${dados.geracao}:${dados.versao}`;
    if (this.lista?.chave === chave) return this.lista;
    this.leiturasDaLista += 1;
    const snap = await this.refDasPartes.where('geracao', '==', dados.geracao).get();
    const partes = snap.docs.map((parte) => ({ id: parte.id, ...parte.data() })).sort((a, b) => a.n - b.n);
    const lista = {
      chave,
      geracao: dados.geracao,
      montadaEm: paraData(dados.montadaEm),
      nomes: new Map(Object.entries(dados.nomes || {})),
      fora: [],
      atualizacoes: [],
    };
    partes.forEach((parte) => {
      if (!ABAS_GUARDADAS.includes(parte.aba)) return;
      desempacotar(parte).forEach((item) => lista[parte.aba].push({ ...item, parte: parte.id }));
    });
    this.lista = lista;
    return lista;
  }

  // A tela so le o pronto. Sem lista ainda (primeira vez depois da publicacao): monta uma vez.
  async carregarLista() {
    const guardada = await this.lerListaGuardada();
    if (guardada) return guardada;
    await this.montarLista('primeira_abertura');
    return this.lerListaGuardada();
  }

  // Muda itens de uma aba na lista guardada: mudar(item) devolve o item novo, null (sai) ou undefined
  // (fica igual). Numa transacao por parte tocada; com subirVersao, as outras instancias releem.
  async mudarNaLista(aba, mudar, { subirVersao = true } = {}) {
    const lista = await this.lerListaGuardada();
    if (!lista) return 0;
    const partesTocadas = [...new Set(lista[aba].filter((item) => item.parte && mudar(item) !== undefined).map((item) => item.parte))];
    if (!partesTocadas.length) return 0;
    let mudados = 0;
    await this.firestore.runTransaction(async (transacao) => {
      const estado = await transacao.get(this.refDoEstado);
      if (!estado.exists || estado.data().geracao !== lista.geracao) return;
      const snaps = await Promise.all(partesTocadas.map((id) => transacao.get(this.refDasPartes.doc(id))));
      let saiu = 0;
      snaps.forEach((parte) => {
        if (!parte.exists) return;
        const itens = [];
        desempacotar(parte.data()).forEach((item) => {
          const novo = mudar(item);
          if (novo === undefined) { itens.push(item); return; }
          mudados += 1;
          if (novo === null) saiu += 1; else itens.push(paraGuardar(novo));
        });
        transacao.update(parte.ref, empacotar(itens));
      });
      if (subirVersao) {
        const totais = { ...(estado.data().totais || {}) };
        totais[aba] = Math.max(0, (totais[aba] || 0) - saiu);
        transacao.update(this.refDoEstado, { versao: (estado.data().versao || 0) + 1, totais });
      }
    });
    if (subirVersao) {
      this.lista = null;
    } else {
      // Sem subir a versao (medidas): a lista desta instancia ja fica com o item novo.
      lista[aba] = lista[aba].map((item) => {
        const novo = mudar(item);
        return novo === undefined || novo === null ? item : { ...novo, parte: item.parte };
      });
    }
    return mudados;
  }

  respostaBase(lista, aba, filtrada, filtros, vendaDe) {
    const cursor = Math.max(0, Number(filtros.cursor) || 0);
    const limite = POR_PAGINA[aba];
    const lojasComItem = new Set();
    lista.fora.forEach((item) => Object.keys(item.lojas).forEach((id) => lojasComItem.add(id)));
    lista.atualizacoes.forEach((troca) => lojasComItem.add(troca.lojaId));
    return {
      pagina: filtrada.slice(cursor, cursor + limite),
      resposta: {
        total: filtrada.length,
        proximo: cursor + limite < filtrada.length ? String(cursor + limite) : null,
        totais: { fora: lista.fora.length, atualizacoes: lista.atualizacoes.length },
        porVenda: contarPorVenda(filtrar(aba === 'fora' ? lista.fora : lista.atualizacoes, { busca: filtros.busca }), filtros.lojaId, vendaDe),
        lojas: [...lojasComItem].map((id) => ({ id, nome: lista.nomes.get(id) || id })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
        atualizadoEm: iso(lista.montadaEm),
      },
    };
  }

  // Primeira aba: "Adicionadas por lojistas (fora do banco)".
  async fora(filtros = {}) {
    const lista = await this.carregarLista();
    const filtrada = filtrar(lista.fora, filtros);
    const { pagina, resposta } = this.respostaBase(lista, 'fora', filtrada, filtros, (item, loja) => item.lojas[loja]);
    const itens = await emParalelo(pagina, ARQUIVOS_EM_PARALELO, async (item) => {
      const tela = itemForaParaATela(item, lista.nomes);
      // Foto guardada (produtosForaDoBanco/) nao tem URL gravada: monta pela chave do arquivo, se houver.
      tela.fotos = await Promise.all(tela.fotos.map(async (foto) => {
        if (foto.url) return foto;
        const meta = await this.metadados(foto.caminho).catch(() => null);
        return { ...foto, url: urlDeDownload(this.bucket?.name, foto.caminho, meta?.tokens?.[0]) };
      }));
      return tela;
    });
    // "Selecionar todas" leva todos os codigos do filtro (com quantos nao abrem e quantas fotos).
    return { ...resposta, itens, codigos: filtrada.map((item) => [item.codigo, item.semFoto, item.fotos.length]) };
  }

  // Segunda aba: "Atualizacoes dos lojistas". Px e KB que faltam sao medidos na primeira vez que o card
  // aparece e ficam guardados na lista.
  async atualizacoes(filtros = {}) {
    const lista = await this.carregarLista();
    const filtrada = filtrar(lista.atualizacoes, filtros, vendaNaTroca);
    const { pagina, resposta } = this.respostaBase(lista, 'atualizacoes', filtrada, filtros, vendaNaTroca);
    const medidas = new Map();
    const itens = await emParalelo(pagina, 6, async (troca) => {
      let { banco, fotoDaLoja } = troca;
      const faltaBanco = banco.caminho && banco.largura === undefined;
      const faltaLoja = fotoDaLoja.largura === undefined;
      if (faltaBanco || faltaLoja) {
        const [doBanco, daLoja] = await Promise.all([
          faltaBanco ? this.medidasDoArquivo(banco.caminho).catch(() => null) : null,
          faltaLoja ? this.medidasDoArquivo(fotoDaLoja.caminho).catch(() => null) : null,
        ]);
        if (faltaBanco) banco = { ...banco, largura: doBanco?.largura ?? null, altura: doBanco?.altura ?? null, bytes: doBanco?.bytes ?? banco.bytes ?? null };
        if (faltaLoja) fotoDaLoja = { ...fotoDaLoja, largura: daLoja?.largura ?? null, altura: daLoja?.altura ?? null, bytes: daLoja?.bytes ?? null };
        medidas.set(`${troca.codigo}_${troca.lojaId}`, { banco, fotoDaLoja });
      }
      return {
        codigo: troca.codigo,
        nome: troca.nome,
        loja: { id: troca.lojaId, nome: troca.lojaNome, aVenda: troca.venda === 1 },
        usam: troca.usam,
        banco: {
          caminho: banco.caminho, url: banco.url, desde: iso(banco.desde), bytes: banco.bytes ?? null, largura: banco.largura ?? null, altura: banco.altura ?? null,
        },
        fotoDaLoja: {
          caminho: fotoDaLoja.caminho, url: fotoDaLoja.url, enviadaEm: iso(fotoDaLoja.enviadaEm), bytes: fotoDaLoja.bytes ?? null, largura: fotoDaLoja.largura ?? null, altura: fotoDaLoja.altura ?? null,
        },
      };
    });
    if (medidas.size) {
      await this.mudarNaLista('atualizacoes', (item) => {
        const novo = medidas.get(`${item.codigo}_${item.lojaId}`);
        if (!novo) return undefined;
        const { parte: _parte, ...resto } = item;
        return { ...resto, ...novo };
      }, { subirVersao: false }).catch(() => 0);
    }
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
    const lista = await this.carregarLista();
    const porCodigo = new Map(lista.fora.map((item) => [item.codigo, item]));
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
        const resultado = await this.gravarNoBanco(codigo, item, conteudo, this.origem({ origem: 'loja', loja: lojaId ? { id: lojaId, nome: lista.nomes.get(lojaId) } : null, ator }));
        if (!resultado.gravada) { naoGravadas.push({ codigo, motivo: resultado.motivo }); continue; }
        // As fotos das lojas deste codigo nao voltam como "Atualizacao dos lojistas".
        await Promise.all(item.fotos.flatMap((opcao) => opcao.lojas.map((loja) => this.gravarDecisao(codigo, loja, opcao.caminho, 'adicionada', ator, { escolhida: opcao.caminho === foto.caminho }))));
        adicionadas.push(codigo);
      }
    } finally {
      // So os itens gravados saem da lista pronta (o resto continua como estava).
      const sairam = new Set([...adicionadas, ...naoGravadas.filter(({ motivo }) => motivo === 'ja_no_banco').map(({ codigo }) => codigo)]);
      if (sairam.size) await this.mudarNaLista('fora', (item) => (sairam.has(item.codigo) ? null : undefined));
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
      if (naoAchou(erro)) throw new AppError('A foto da loja não foi encontrada.', { statusCode: 409, code: 'banco_foto_da_loja_sumiu' });
      throw erro;
    }
    const convertida = await this.converter(conteudo);
    const resultado = await this.substituir(codigo, convertida, this.origem({ origem: 'loja', loja: { id: troca.lojaId, nome: troca.lojaNome }, ator }), troca.tokensUsam || []);
    await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'trocada', ator, { anterior: resultado.anterior });
    await this.depoisDaTroca(codigo, lojaId, resultado.banco);
    const { banco, ...resposta } = resultado;
    void banco;
    return { codigo, lojaId, ...resposta };
  }

  // O card trocado sai da lista; os outros cards do mesmo codigo passam a comparar com a foto nova.
  async depoisDaTroca(codigo, lojaId, banco) {
    await this.mudarNaLista('atualizacoes', (item) => {
      if (item.codigo !== codigo) return undefined;
      if (item.lojaId === lojaId) return null;
      const { parte: _parte, ...resto } = item;
      return { ...resto, banco };
    });
  }

  // "Manter a do banco": so tira o item da lista (a decisao fica gravada).
  async manter({ codigo, lojaId }, ator) {
    const troca = await this.acharTroca(codigo, lojaId);
    await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'manter', ator);
    await this.mudarNaLista('atualizacoes', (item) => (item.codigo === codigo && item.lojaId === lojaId ? null : undefined));
    return { codigo, lojaId, mantida: true };
  }

  // "Enviar outra foto": codigo fora do banco entra como na primeira aba (origem admin); codigo no
  // banco troca a foto do banco (origem admin), guardando a anterior quando ha.
  async enviarFoto({ codigo, lojaId = null, conteudo }, ator) {
    this.exigirBucket();
    if (!codigoDeBarrasValido(codigo)) throw new AppError('Código de barras inválido.', { statusCode: 400, code: 'banco_codigo_invalido' });
    const convertida = await this.converter(conteudo);
    const origemDaFoto = this.origem({ origem: 'admin', ator });
    if (!(await this.jaNoBanco(codigo))) {
      const lista = await this.carregarLista();
      const item = lista.fora.find((opcao) => opcao.codigo === codigo);
      if (!item) throw new AppError('Este produto não está mais na lista.', { statusCode: 409, code: 'banco_fora_da_lista' });
      const resultado = await this.gravarNoBanco(codigo, item, convertida.conteudo, origemDaFoto);
      if (!resultado.gravada) throw new AppError('Este código já tem foto no banco.', { statusCode: 409, code: `banco_${resultado.motivo}` });
      await Promise.all(item.fotos.flatMap((opcao) => opcao.lojas.map((loja) => this.gravarDecisao(codigo, loja, opcao.caminho, 'enviada', ator))));
      await this.mudarNaLista('fora', (opcao) => (opcao.codigo === codigo ? null : undefined));
      return { codigo, adicionada: true };
    }
    const troca = lojaId ? await this.acharTroca(codigo, lojaId) : null;
    const resultado = await this.substituir(codigo, convertida, origemDaFoto, troca?.tokensUsam || []);
    if (troca) await this.gravarDecisao(codigo, lojaId, troca.fotoDaLoja.caminho, 'enviada', ator, { anterior: resultado.anterior });
    await this.depoisDaTroca(codigo, lojaId, resultado.banco);
    const { banco, ...resposta } = resultado;
    void banco;
    return { codigo, trocada: true, ...resposta };
  }

  async acharTroca(codigo, lojaId) {
    const lista = await this.carregarLista();
    const troca = lista.atualizacoes.find((item) => item.codigo === codigo && item.lojaId === lojaId);
    if (!troca) throw new AppError('Esta atualização não está mais na lista.', { statusCode: 409, code: 'banco_troca_fora_da_lista' });
    return troca;
  }

  // Grava a foto nova em produtosMobile/<codigo>.webp.
  //   - Com arquivo la: a anterior e copiada para produtosMobile/anteriores/<codigo>/<ms>.webp e a nova
  //     entra com as mesmas chaves de download (os produtos que usam a foto do banco continuam abrindo e
  //     passam a mostrar a nova).
  //   - Sem arquivo (cola B57-28, item 9): nao ha anterior; o arquivo nasce so se ainda nao existe, com
  //     uma chave nova e as chaves dos produtos que ja apontavam para ele (passam a abrir).
  // Os documentos do produtosMobile com esse codbar ganham origemDaFoto e fotoAnterior { caminho (null
  // sem anterior), guardadaEm, caminhoDoDocAntes }, e o que nao apontava para produtosMobile/<codigo>.webp
  // passa a apontar (images = [a foto do banco]). Nenhum outro campo muda.
  async substituir(codigo, convertida, origemDaFoto, tokensDosProdutos = []) {
    const { conteudo: webp } = convertida;
    const caminho = caminhoNoBanco(codigo);
    const atual = await this.metadados(caminho);
    const ms = this.agora().getTime();
    let anterior = null;
    let tokens;
    if (atual) {
      anterior = caminhoDaAnterior(codigo, ms);
      await this.bucket.file(caminho).copy(this.bucket.file(anterior));
      tokens = atual.tokens.length ? atual.tokens : [randomUUID()];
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
    } else {
      const gravado = await this.gravarArquivoNovo(codigo, webp, tokensDosProdutos);
      if (!gravado) throw new AppError('A foto do banco mudou enquanto você trocava. Abra de novo e confira.', { statusCode: 409, code: 'banco_mudou_no_meio' });
      tokens = [gravado.token, ...tokensDosProdutos.filter((token) => token !== gravado.token)];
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
    const desdeAntes = this.lista?.atualizacoes?.find((item) => item.codigo === codigo && item.banco?.desde)?.banco?.desde;
    return {
      anterior,
      documentos: docs.docs.length,
      banco: {
        caminho, url: urlDeDownload(this.bucket?.name, caminho, tokens[0]), bytes: webp.length, desde: desdeAntes || new Date(ms).toISOString(), largura: convertida.largura ?? null, altura: convertida.altura ?? null,
      },
    };
  }
}

export const MOTIVOS_DE_NAO_GRAVAR = Object.freeze(['fora_da_lista', 'ja_no_banco', 'arquivo_existe', 'foto_fora_do_item', 'sem_foto', 'foto_nao_esta_no_storage']);
export { tokenDaUrl };
