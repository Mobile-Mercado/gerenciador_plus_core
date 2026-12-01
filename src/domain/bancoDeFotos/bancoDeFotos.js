import { caminhoDaFoto, codigoDeBarrasValido } from '../loja/exclusaoDaLoja.js';

// Cadastro de fotos do Admin (cola do Thay B57-23, item 1, e B57-23a, itens 1 e 2). Regras puras:
// qual foto o produto da loja usa, se e a do banco ou uma propria, e como as duas abas se montam a
// partir da varredura (BancoDeFotos.varrer).

// A foto do banco que as lojas usam: produtosMobile/<codigo>.webp no Storage.
export const PASTA_DO_BANCO = 'produtosMobile';
export const caminhoNoBanco = (codigo) => `${PASTA_DO_BANCO}/${codigo}.webp`;
// Fotos anteriores guardadas na troca, para voltar: produtosMobile/anteriores/<codigo>/<ms>.webp.
export const caminhoDaAnterior = (codigo, ms) => `${PASTA_DO_BANCO}/anteriores/${codigo}/${ms}.webp`;
// Pastas de foto do banco (a de hoje e a do sistema antigo): produto da loja que aponta para elas usa
// a foto do banco, nao uma propria.
const PASTAS_DO_BANCO = Object.freeze([`${PASTA_DO_BANCO}/`, 'MobileProdutos/']);
// Pastas que a tela pode pedir pelo Core (GET /banco-de-fotos/foto): so fotos de produto.
export const PASTAS_DE_FOTO_LIDAS = Object.freeze([`${PASTA_DO_BANCO}/`, 'MobileProdutos/', 'Products/', 'produtosForaDoBanco/', 'produtos/']);

// Decisoes da aba "Atualizacoes dos lojistas" (Manter, Trocar, Enviar outra) e das fotos que entraram
// pela primeira aba: bancoDeFotosDecisoes/{codigo}_{loja}, gravadas so pelo Core.
export const COLECAO_DAS_DECISOES = 'bancoDeFotosDecisoes';
export const idDaDecisao = (codigo, lojaId) => `${codigo}_${lojaId}`;

const texto = (valor) => (typeof valor === 'string' && valor.trim() ? valor.trim() : null);

// Produto a venda (o mesmo criterio do "Leva para" dos banners, produtoAVenda de BannersNoAdmin.js, e
// do isForSale da conferencia de fotos): ativo, fora da lixeira, preco maior que zero e estoque sem
// campo ou maior que zero; e sem deletedAt.
export function produtoAVendaNoBanco(produto = {}) {
  const estoque = produto.quantityInStock;
  return produto.isActive === true && produto.isTrashed !== true && !produto.deletedAt
    && typeof produto.currentPrice === 'number' && produto.currentPrice > 0
    && (estoque === null || estoque === undefined || (typeof estoque === 'number' && estoque > 0));
}

// Chave da URL de download do Firebase (token=...), para a foto nova continuar abrindo nos produtos
// que ja apontam para ela.
export function tokenDaUrl(url) {
  const achado = typeof url === 'string' ? url.match(/[?&]token=([^&#]+)/) : null;
  return achado ? decodeURIComponent(achado[1]) : null;
}

export function urlDeDownload(bucketNome, caminho, token) {
  if (!bucketNome || !caminho || !token) return null;
  return `https://firebasestorage.googleapis.com/v0/b/${bucketNome}/o/${encodeURIComponent(caminho)}?alt=media&token=${token}`;
}

// Primeira foto do produto: caminho no Storage e a URL gravada (quando e http).
export function fotoDoProduto(produto = {}) {
  const imagem = Array.isArray(produto.images) ? produto.images[0] : null;
  const caminho = caminhoDaFoto(imagem);
  if (!caminho) return null;
  const url = texto(typeof imagem === 'string' ? imagem : imagem?.fileUrl);
  return { caminho, url: url && /^https?:\/\//.test(url) ? url : null };
}

export function apontaParaOBanco(caminho, caminhosDoBanco = new Set()) {
  return PASTAS_DO_BANCO.some((pasta) => caminho.startsWith(pasta)) || caminhosDoBanco.has(caminho);
}

// Data da foto propria pelo nome do arquivo, so no formato que o painel grava ("<ms>_<algo>");
// senao, null. Cola do Thay B57-32b, item B7: o nome "<codigo>.jpg" (13 algarismos, como o EAN-13
// 9781000058093) virava data (12/12/2279). Nome igual ao codigo e data fora de 2015 ate agora nao valem.
export const PRIMEIRA_DATA_DE_FOTO = new Date('2015-01-01T00:00:00Z');

export function dataDeFotoValida(data, agora = new Date()) {
  const valida = data instanceof Date && !Number.isNaN(data.getTime());
  return valida && data >= PRIMEIRA_DATA_DE_FOTO && data <= agora ? data : null;
}

export function enviadaPeloNome(caminho, { codigo = null, agora = new Date() } = {}) {
  const nome = String(caminho || '').split('/').pop();
  const achado = nome.match(/^(\d{13})_/);
  if (!achado || (codigo && achado[1] === String(codigo))) return null;
  return dataDeFotoValida(new Date(Number(achado[1])), agora);
}

export function paraData(valor) {
  if (!valor) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor;
  if (typeof valor.toDate === 'function') return valor.toDate();
  if (typeof valor === 'string' || typeof valor === 'number') {
    const data = new Date(valor);
    return Number.isNaN(data.getTime()) ? null : data;
  }
  if (typeof valor._seconds === 'number') return new Date(valor._seconds * 1000);
  return null;
}

// Data em texto ISO: da varredura vem Date; da lista guardada (B57-28, item 10), ja em texto.
const iso = (data) => {
  if (!data) return null;
  return typeof data === 'string' ? data : data.toISOString();
};
const semAcento = (valor) => String(valor || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Monta as duas abas a partir do que a varredura leu.
//   lojas: [{ id, nome }] (lojas ativas: as que existem em estabelecimentos)
//   produtos: [{ lojaId, id, dados }] (Products de primeiro nivel das lojas ativas)
//   foraDoBanco: [{ id, dados }] (produtosForaDoBanco)
//   noBanco: Map codigo -> [{ id, caminho, criadoEm }] (produtosMobile com esse codbar)
//   decisoes: Map `${codigo}_${loja}` -> { caminho, decisao }
// Devolve { fora, atualizacoes, nomes } sem a parte do Storage (que entra em completarAtualizacoes).
export function montarAbas({
  lojas = [], produtos = [], foraDoBanco = [], noBanco = new Map(), decisoes = new Map(), agora = new Date(),
}) {
  const nomes = new Map(lojas.map(({ id, nome }) => [id, nome]));
  const fora = new Map();
  const trocas = new Map();
  const usam = new Map();
  const itemFora = (codigo, nome, marca) => {
    if (!fora.has(codigo)) {
      fora.set(codigo, {
        codigo, nome, marca, fotos: [], lojas: {}, semFoto: 0, origens: [],
      });
    }
    const item = fora.get(codigo);
    if (!item.nome && nome) item.nome = nome;
    if (!item.marca && marca) item.marca = marca;
    return item;
  };
  const marcarLoja = (item, lojaId, venda) => {
    if (item.lojas[lojaId] !== 1) item.lojas[lojaId] = venda ? 1 : 2;
  };

  for (const { lojaId, id, dados } of produtos) {
    if (!dados || dados.deletedAt) continue;
    const codigo = String(dados.barCode ?? dados.barcode ?? '').trim();
    if (!codigoDeBarrasValido(codigo)) continue;
    const foto = fotoDoProduto(dados);
    if (!foto) continue;
    const venda = produtoAVendaNoBanco(dados);
    const docsDoBanco = noBanco.get(codigo);
    const canonico = caminhoNoBanco(codigo);
    if (docsDoBanco) {
      const caminhosDoBanco = new Set([canonico, ...docsDoBanco.map((doc) => doc.caminho).filter(Boolean)]);
      if (apontaParaOBanco(foto.caminho, caminhosDoBanco)) {
        // Quem usa a foto do banco: so quem aponta para produtosMobile/<codigo>.webp (a que a troca muda).
        if (foto.caminho === canonico) {
          if (!usam.has(codigo)) usam.set(codigo, { produtos: 0, lojas: new Set(), tokens: new Set() });
          usam.get(codigo).produtos += 1;
          usam.get(codigo).lojas.add(lojaId);
          // Chave da URL desses produtos: se o arquivo do banco ainda nao existe, a troca grava com ela
          // (cola B57-28, item 9) e eles passam a abrir.
          const token = tokenDaUrl(foto.url);
          if (token) usam.get(codigo).tokens.add(token);
        }
        continue;
      }
      const chave = idDaDecisao(codigo, lojaId);
      const decidida = decisoes.get(chave);
      if (decidida && decidida.caminho === foto.caminho) continue;
      // Sem data pelo nome, a varredura usa a hora de criacao do arquivo no Storage
      // (BancoDeFotos.datasDaLoja); o updatedAt do produto fica so quando nem isso houver.
      const pelaData = enviadaPeloNome(foto.caminho, { codigo, agora });
      const enviadaEm = pelaData || paraData(dados.updatedAt);
      const atual = trocas.get(chave);
      // Varios produtos da mesma loja com o mesmo codigo: vale a foto mais nova; a venda vale se algum vende.
      if (!atual || (enviadaEm && (!atual.enviadaEm || enviadaEm > atual.enviadaEm))) {
        trocas.set(chave, {
          codigo, lojaId, nome: texto(dados.name), venda: venda || atual?.venda === 1 ? 1 : 2, fotoDaLoja: { ...foto, enviadaEm }, enviadaEm, dataPeloNome: Boolean(pelaData),
        });
      } else if (venda) {
        atual.venda = 1;
      }
      continue;
    }
    const item = itemFora(codigo, texto(dados.name), texto(dados.brand) ?? texto(dados.marca));
    if (apontaParaOBanco(foto.caminho)) {
      // Aponta para o banco, mas o codigo nao esta la: hoje nao abre.
      if (foto.caminho === canonico) {
        item.semFoto += 1;
        item.tokensSemFoto = [...new Set([...(item.tokensSemFoto || []), tokenDaUrl(foto.url)].filter(Boolean))];
      }
      continue;
    }
    marcarLoja(item, lojaId, venda);
    let entrada = item.fotos.find((existente) => existente.caminho === foto.caminho);
    if (!entrada) {
      entrada = {
        caminho: foto.caminho, url: foto.url, lojas: [], enviadaEm: enviadaPeloNome(foto.caminho, { codigo, agora }) || paraData(dados.updatedAt), nome: texto(dados.name), aVenda: false,
      };
      item.fotos.push(entrada);
    }
    if (venda) entrada.aVenda = true;
    if (!entrada.lojas.includes(lojaId)) entrada.lojas.push(lojaId);
    item.origens.push({ lojaId, produtoId: id, unidade: texto(dados.unitType) ?? texto(dados.unityType) });
  }

  for (const { id, dados } of foraDoBanco) {
    const codigo = String(dados?.codigo ?? '').trim();
    if (!codigoDeBarrasValido(codigo) || noBanco.has(codigo)) continue;
    const loja = dados.lojaDeOrigem || {};
    const lojaId = texto(loja.id) || id.split('_')[0];
    if (!nomes.has(lojaId)) nomes.set(lojaId, texto(loja.nome) || lojaId);
    const item = itemFora(codigo, texto(dados.nome), texto(dados.marca));
    // Loja excluida: nada dela esta a venda.
    marcarLoja(item, lojaId, false);
    const caminho = texto(dados.foto?.caminho);
    if (caminho && !item.fotos.some((foto) => foto.caminho === caminho)) {
      item.fotos.push({ caminho, url: null, lojas: [lojaId], enviadaEm: paraData(dados.guardadoEm), guardada: true });
    }
    item.origens.push({ lojaId, foraDoBancoId: id, unidade: texto(dados.unidade) });
  }

  // Ordem das fotos do mesmo codigo ("usam a primeira"): a de produto a venda primeiro, depois a mais
  // nova; o nome do item vem do produto da primeira foto.
  fora.forEach((item) => {
    item.fotos.sort((a, b) => Number(Boolean(b.aVenda)) - Number(Boolean(a.aVenda))
      || (b.enviadaEm?.getTime() || 0) - (a.enviadaEm?.getTime() || 0) || a.caminho.localeCompare(b.caminho));
    if (item.fotos[0]?.nome) item.nome = item.fotos[0].nome;
  });
  // Sem nenhuma foto e sem produto fora do banco guardado nao entra (nada a adicionar).
  const listaFora = [...fora.values()].filter((item) => Object.keys(item.lojas).length > 0)
    .sort((a, b) => b.semFoto - a.semFoto || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR') || a.codigo.localeCompare(b.codigo));
  const atualizacoes = [...trocas.values()].map((troca) => {
    const uso = usam.get(troca.codigo);
    return {
      ...troca, lojaNome: nomes.get(troca.lojaId) || troca.lojaId, usam: { produtos: uso?.produtos || 0, lojas: uso?.lojas.size || 0 }, tokensUsam: [...(uso?.tokens || [])], docsDoBanco: noBanco.get(troca.codigo) || [],
    };
  }).sort(ordemDasAtualizacoes);
  return { fora: listaFora, atualizacoes, nomes };
}

// Aba 2: a foto da loja mais nova primeiro.
export function ordemDasAtualizacoes(a, b) {
  return (b.enviadaEm?.getTime() || 0) - (a.enviadaEm?.getTime() || 0) || a.codigo.localeCompare(b.codigo) || a.lojaId.localeCompare(b.lojaId);
}

// Filtro da tela: loja, "A venda agora" (1) / "Nao estao a venda" (2) e busca por nome ou codigo.
export function filtrar(lista, { lojaId = '', venda = 1, busca = '' } = {}, vendaDe = (item, loja) => item.lojas?.[loja]) {
  const termo = semAcento(busca).trim();
  return lista.filter((item) => {
    if (lojaId && vendaDe(item, lojaId) !== venda) return false;
    if (termo && !semAcento(item.nome).includes(termo) && !item.codigo.includes(termo)) return false;
    return true;
  });
}

export const vendaNaTroca = (troca, lojaId) => (troca.lojaId === lojaId ? troca.venda : undefined);

export function contarPorVenda(lista, lojaId, vendaDe) {
  if (!lojaId) return null;
  let aVenda = 0;
  let foraDeVenda = 0;
  lista.forEach((item) => {
    const venda = vendaDe(item, lojaId);
    if (venda === 1) aVenda += 1;
    if (venda === 2) foraDeVenda += 1;
  });
  return { aVenda, foraDeVenda };
}

// O que vai para a tela de cada item da primeira aba (sem os tokens nem os ids dos produtos).
export function itemForaParaATela(item, nomes) {
  return {
    codigo: item.codigo,
    nome: item.nome,
    marca: item.marca,
    semFoto: item.semFoto,
    lojas: Object.entries(item.lojas).map(([id, venda]) => ({ id, nome: nomes.get(id) || id, aVenda: venda === 1 })),
    fotos: item.fotos.map((foto) => ({
      caminho: foto.caminho, url: foto.url, lojas: foto.lojas.map((id) => ({ id, nome: nomes.get(id) || id })), enviadaEm: iso(foto.enviadaEm),
    })),
  };
}
