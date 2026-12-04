import { randomUUID } from 'node:crypto';
import { AppError } from '../../domain/errors/AppError.js';
import { custoDeImagemUsd } from '../../domain/ai/precosIa.js';
import { gravarNoStorage } from './arquivosDaAparencia.js';

// Banners com IA na tela de banners do Gerenciador Web (mockup aprovado em 03/12):
// - ajustar: refaz o banner enviado na medida do tipo, com os mesmos textos e imagens;
// - completar: a arte enviada fica intacta, colada por cima; a IA so completa o fundo em cima e embaixo;
// - criar: do zero, com 1 produto do catalogo (nome, foto e preco do cadastro) ou com um tema em texto,
//   com a logo do Perfil da loja no lugar escolhido (ou sem logo) e, se enviada, uma imagem de referencia;
// - melhorar: um banner ja adicionado, na mesma medida, seguindo o pedido do lojista.
// Cada geracao sai com 3 opcoes e custa R$ 1, 2 ou 3 (Rapida, Media, Alta) ao lojista, lancado no uso do
// mes da loja. As 3 ficam na Galeria da loja. O custo real em dolar fica so no lancamento (o Admin ve).
export const MODELO_DO_BANNER = 'gpt-image-2.5-flare';
export const PRECO_DA_GERACAO = Object.freeze({ low: 1, medium: 2, high: 3 });
export const QUALIDADES_DO_BANNER = Object.freeze(Object.keys(PRECO_DA_GERACAO));
export const MEDIDAS_DO_BANNER = Object.freeze({
  principal: Object.freeze({ largura: 1080, altura: 500, pedido: '1536x1024' }),
  popup: Object.freeze({ largura: 800, altura: 1000, pedido: '1024x1536' }),
});

// Thay, 03/12: a IA nunca entrega banner cortado. A IA so gera nas medidas de `pedido`; a area do banner
// e a parte da imagem dela que cabe na medida sem distorcer. A IA recebe essa area marcada e, na entrega,
// o Core so recorta se nada foi desenhado fora dela; senao, a imagem entra inteira (naMedida).
export function areaDoBanner(tipo) {
  const medida = MEDIDAS_DO_BANNER[tipo];
  const [largura, altura] = medida.pedido.split('x').map(Number);
  const proporcao = medida.largura / medida.altura;
  if (largura / altura < proporcao) {
    const h = Math.round(largura / proporcao);
    return { largura, altura, x: 0, y: Math.round((altura - h) / 2), w: largura, h };
  }
  const w = Math.round(altura * proporcao);
  return { largura, altura, x: Math.round((largura - w) / 2), y: 0, w, h: altura };
}
// Faixas de fora da area na imagem enviada a IA (ajustar e melhorar).
export const COR_DE_FORA = '#808080';
// Conteudo fora da area: um bloco de 16 x 16 (na metade da medida) com mais de 6% de pontos de contraste
// forte. Texto, preco, produto e logo passam disso; fundo liso, degrade e fundo desfocado, nao.
const CONTRASTE_FORTE = 48;
const PARTE_DO_BLOCO = 0.06;
const BLOCO = 16;

export function temConteudoFora({ data, info }, area) {
  if (!data || !info?.width || !info?.height) return true;
  const { width, height, channels = 1 } = info;
  const y0 = Math.round((area.y / area.altura) * height);
  const y1 = Math.round(((area.y + area.h) / area.altura) * height);
  const x0 = Math.round((area.x / area.largura) * width);
  const x1 = Math.round(((area.x + area.w) / area.largura) * width);
  const fora = (x, y) => y < y0 || y >= y1 || x < x0 || x >= x1;
  const ponto = (x, y) => data[(y * width + x) * channels];
  for (let by = 0; by < height; by += BLOCO) {
    for (let bx = 0; bx < width; bx += BLOCO) {
      let contados = 0;
      let fortes = 0;
      for (let y = by; y < Math.min(by + BLOCO, height - 1); y += 1) {
        for (let x = bx; x < Math.min(bx + BLOCO, width - 1); x += 1) {
          if (!fora(x, y)) continue;
          contados += 1;
          // So entre pontos de fora: a linha da borda da area (fora contra dentro) nao conta.
          const p = ponto(x, y);
          const dx = fora(x + 1, y) ? Math.abs(ponto(x + 1, y) - p) : 0;
          const dy = fora(x, y + 1) ? Math.abs(ponto(x, y + 1) - p) : 0;
          if (dx + dy > CONTRASTE_FORTE) fortes += 1;
        }
      }
      if (contados >= 32 && fortes / contados > PARTE_DO_BLOCO) return true;
    }
  }
  return false;
}
const OPCOES = 3;
const ROTULO_DA_QUALIDADE = Object.freeze({ low: 'Simples', medium: 'Normal', high: 'Aperfeiçoado' });

function recusa(mensagem, code, statusCode = 400) {
  return new AppError(mensagem, { statusCode, code });
}

const reais = (valor) => `R$ ${Number(valor || 0).toFixed(2).replace('.', ',')}`;

// Preco que o app mostra: o promocional quando vale agora (como precoDoProduto do Gerenciador Web).
export function precoDoProdutoNoApp(produto, agora = Date.now()) {
  const data = (valor) => (typeof valor?.toDate === 'function' ? valor.toDate() : (valor ? new Date(valor) : null));
  const atual = Number(produto?.currentPrice ?? produto?.price) || 0;
  const promocional = Number(produto?.promotionalPrice);
  const inicio = data(produto?.promotionStartAt);
  const fim = data(produto?.promotionEndAt);
  const vale = Number.isFinite(promocional) && promocional > 0 && promocional < atual
    && !(inicio && inicio.getTime() > agora) && !(fim && fim.getTime() < agora);
  return vale ? promocional : atual;
}

// Cada uma das 3 opcoes sai de um pedido com uma direcao propria (revisao de 03/12: com o mesmo pedido
// e n = 3, a IA devolvia tres copias do mesmo layout).
export const DIRECOES_DO_BANNER = Object.freeze({
  ajustar: Object.freeze([
    'Layout desta opção: textos à esquerda e imagens à direita.',
    'Layout desta opção: imagens à esquerda e textos à direita.',
    'Layout desta opção: composição centralizada, com o texto principal no meio.',
  ]),
  completar: Object.freeze([
    'Fundo desta opção: continue o fundo da arte, com as mesmas cores e texturas.',
    'Fundo desta opção: cor lisa, a cor dominante da arte.',
    'Fundo desta opção: degradê suave a partir das cores da arte.',
  ]),
  melhorar: Object.freeze([
    'Nesta opção: mantenha o layout e melhore o acabamento, a nitidez e o contraste.',
    'Nesta opção: deixe o visual mais chamativo, com cores mais fortes.',
    'Nesta opção: reorganize o layout para destacar a oferta principal.',
  ]),
  criar: Object.freeze([
    'Estilo desta opção: fundo de cor forte e lisa, com o destaque bem grande.',
    'Estilo desta opção: fundo com ambiente de supermercado desfocado.',
    'Estilo desta opção: estilo encarte, com selo de preço ou chamada em destaque.',
  ]),
});
const POSICOES_DO_PRODUTO = Object.freeze({ esquerda: 'à esquerda', centro: 'no centro', direita: 'à direita' });

// Lugar da logo no "Criar" (mockup aprovado em 03/12): grande (80% da altura do banner) a esquerda, no
// centro ou a direita; pequena (50% da altura) num canto de cima; ou sem logo. A IA pode redesenhar a logo.
export const LOGOS_DO_BANNER = Object.freeze(['grandeEsquerda', 'grandeCentro', 'grandeDireita', 'cantoEsquerdo', 'cantoDireito', 'sem']);
const TEXTO_DA_LOGO = Object.freeze({
  grandeEsquerda: 'Coloque a logo da loja grande, com 80% da altura do banner, à esquerda, com a mesma margem do resto do conteúdo.',
  grandeCentro: 'Coloque a logo da loja grande, com 80% da altura do banner, no centro do banner, centralizada na horizontal e na vertical.',
  grandeDireita: 'Coloque a logo da loja grande, com 80% da altura do banner, à direita, com a mesma margem do resto do conteúdo.',
  cantoEsquerdo: 'Coloque a logo da loja no canto superior esquerdo, com metade da altura do banner.',
  cantoDireito: 'Coloque a logo da loja no canto superior direito, com metade da altura do banner.',
});

// Produto e logo num layout so (o mesmo da previa do Gerenciador Web): a logo grande de um lado leva o
// produto para o outro; a logo grande no centro nao cabe com produto; a logo no canto do mesmo lado do
// produto fica ao lado dele.
export function layoutComLogo({ logo = 'cantoDireito', posicao = 'centro', comProduto = false }) {
  if (!comProduto) return { posicao, ladoALado: false };
  if (logo === 'grandeCentro') throw recusa('Com produto, a logo grande no centro não cabe. Escolha outro lugar para a logo.', 'banner_ia_logo_produto');
  if (logo === 'grandeEsquerda') return { posicao: 'direita', ladoALado: false };
  if (logo === 'grandeDireita') return { posicao: 'esquerda', ladoALado: false };
  const ladoALado = (logo === 'cantoEsquerdo' && posicao === 'esquerda') || (logo === 'cantoDireito' && posicao === 'direita');
  return { posicao, ladoALado };
}

export function pedidoDoBanner({ modo, tipo, detalhes = '', produto = null, tema = '', comLogo = false, posicao = 'centro', direcao = '', logo = 'cantoDireito', comReferencia = false, comLogoEscura = false }) {
  // Thay, 03/12: a IA recebe a area exata do banner. No ajustar e no melhorar, a imagem enviada ja vem com
  // as faixas de fora em cinza liso (BannerComIa.naArea); no criar e no completar, a area vai em pixels.
  const area = areaDoBanner(tipo);
  const emPixels = area.y
    ? `de ${area.y} px a ${area.y + area.h} px de altura, em toda a largura`
    : `de ${area.x} px a ${area.x + area.w} px de largura, em toda a altura`;
  const comFaixas = modo === 'ajustar' || modo === 'melhorar';
  const formato = [
    tipo === 'popup' ? 'Formato vertical de popup (proporção 4:5).' : 'Formato horizontal largo (proporção 1080 x 500).',
    comFaixas
      ? 'Na imagem enviada, as faixas cinza lisas ficam fora do banner: deixe-as cinza lisas, sem nada desenhado. Desenhe tudo só na área entre elas, com o fundo da arte até as bordas dessa área.'
      : `O banner usa só esta área da imagem: ${emPixels}. Todo texto, preço, produto, selo e logo fica inteiro dentro dela, com folga até a borda. Fora dela, só o fundo, que continua até todas as bordas da imagem: nada de margens, faixas ou áreas brancas ou vazias.`,
    'Nenhum texto, preço, produto, selo ou logo pode ficar cortado ou encostado na borda da área. Letras grandes e legíveis.',
  ];
  if (comFaixas) formato.push('O que estiver cortado na borda da arte enviada, redesenhe inteiro e menor, dentro da área.');
  const textoDoFormato = formato.join(' ');
  const partes = [];
  if (modo === 'ajustar') {
    partes.push('Refaça este banner de supermercado na nova medida.', textoDoFormato,
      'Mantenha exatamente os mesmos textos, preços, produtos, marcas, logos e cores. Monte o layout de novo para a nova medida. Não invente nem altere nenhum texto ou número.');
  } else if (modo === 'melhorar') {
    partes.push('Melhore este banner de supermercado, na mesma medida.', textoDoFormato,
      'Mantenha os mesmos textos, preços, produtos, marcas e logos, a não ser que o pedido do lojista diga outra coisa. Não invente nenhum texto ou número.');
  } else if (modo === 'completar') {
    partes.push('Este banner de supermercado é mais baixo que a medida.', textoDoFormato,
      'Complete apenas o fundo acima e abaixo, continuando as cores e o estilo da arte. Não acrescente textos, preços nem produtos.');
  } else {
    partes.push('Crie um banner de supermercado para aplicativo.', textoDoFormato,
      'Visual limpo, chamativo e profissional, no estilo de encarte de supermercado brasileiro.');
    // Ordem das imagens enviadas (entradas): logo, foto do produto, referencia.
    const ordem = [comLogo && 'a logo da loja', comLogo && comLogoEscura && 'a logo da loja para fundo escuro', produto && 'a foto do produto', comReferencia && 'uma referência de estilo'].filter(Boolean);
    if (ordem.length > 1) partes.push(`Imagens enviadas, nesta ordem: ${ordem.join(', ')}.`);
    const layout = tipo === 'popup' ? { posicao, ladoALado: false } : layoutComLogo({ logo: comLogo ? logo : 'sem', posicao, comProduto: Boolean(produto) });
    if (produto) {
      partes.push(`Destaque o produto "${produto.nome}" usando a foto enviada, com o preço exatamente assim: "${reais(produto.preco)}". Não escreva outro preço nem outro nome de produto.`);
      partes.push(`Coloque o produto ${POSICOES_DO_PRODUTO[layout.posicao] || POSICOES_DO_PRODUTO.centro} do banner${layout.ladoALado ? ', ao lado da logo, sem sobrepor' : ''}.`);
    }
    if (tema) partes.push(`Tema da campanha: ${tema}.`);
    // O mockup das medidas da logo e do Principal; no popup (vertical) a logo fica so num canto, sem medida.
    if (comLogo && tipo === 'popup') partes.push(`Use a logo da loja no canto superior ${logo === 'cantoEsquerdo' ? 'esquerdo' : 'direito'} do banner.`);
    else if (comLogo && TEXTO_DA_LOGO[logo]) partes.push(TEXTO_DA_LOGO[logo]);
    // Thay, 03/12: com a versao para fundo escuro, a IA escolhe pela cor do fundo atras da logo.
    if (comLogo && comLogoEscura) partes.push('A logo tem duas versões: use a versão para fundo escuro se o fundo atrás da logo for escuro, e a outra se for claro.');
    if (!comLogo) partes.push('Não coloque logo.');
    if (comReferencia) partes.push('A referência enviada serve só de inspiração: use as cores, a composição e o clima dela. Não copie textos, logos, marcas nem produtos da referência.');
    partes.push('Textos em português do Brasil, sem erros de ortografia.');
  }
  if (direcao) partes.push(direcao);
  const extra = String(detalhes || '').trim();
  if (extra) partes.push(`Pedido do lojista: ${extra}`);
  return partes.join(' ');
}

export class BannerComIa {
  constructor({ apiKey, firestore, bucket, fetcher = globalThis.fetch, sharp = null, serverTimestamp = () => new Date() }) {
    this.apiKey = apiKey;
    this.firestore = firestore;
    this.bucket = bucket;
    this.fetcher = fetcher;
    this.sharpPronto = sharp;
    this.serverTimestamp = serverTimestamp;
  }

  async sharp() {
    if (!this.sharpPronto) this.sharpPronto = (await import('sharp')).default;
    return this.sharpPronto;
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  async baixar(url) {
    const resposta = await this.fetcher(url);
    if (!resposta.ok) return null;
    return Buffer.from(await resposta.arrayBuffer());
  }

  // Ajustar e melhorar: a arte na area do banner, numa imagem na medida do pedido, com as faixas de fora em
  // cinza liso. Na area, a sobra da arte (ajustar, outra proporcao) fica branca, para nao confundir.
  async naArea(original, tipo) {
    const sharp = await this.sharp();
    const area = areaDoBanner(tipo);
    const arte = await sharp(original, { failOn: 'none' }).resize(area.w, area.h, { fit: 'contain', background: '#FFFFFF' }).png().toBuffer();
    return sharp({ create: { width: area.largura, height: area.altura, channels: 3, background: COR_DE_FORA } })
      .composite([{ input: arte, left: area.x, top: area.y }]).png().toBuffer();
  }

  async paraPng(conteudo, lado = 1024) {
    const sharp = await this.sharp();
    return sharp(conteudo, { failOn: 'none' }).resize(lado, lado, { fit: 'inside' }).png().toBuffer();
  }

  // Imagens de entrada: a arte enviada (ajustar, completar) ou a logo e a foto do produto (criar).
  async entradas({ modo, tipo = 'principal', lojaId, imagemBase64, produtoId, logo = 'cantoDireito', referenciaBase64 = null, imagemUrl = null }) {
    if (modo === 'melhorar') {
      const original = imagemUrl ? await this.baixar(imagemUrl).catch(() => null) : null;
      if (!original?.length) throw recusa('Não deu para ler a imagem do banner.', 'banner_ia_sem_imagem');
      return { original, imagens: [await this.naArea(original, tipo)], produto: null, comLogo: false, comReferencia: false };
    }
    if (modo === 'ajustar' || modo === 'completar') {
      if (!imagemBase64) throw recusa('Envie a imagem do banner.', 'banner_ia_sem_imagem');
      const original = Buffer.from(String(imagemBase64), 'base64');
      if (!original.length) throw recusa('Envie a imagem do banner.', 'banner_ia_sem_imagem');
      const base = modo === 'ajustar' ? await this.naArea(original, tipo) : await this.paraPng(original);
      return { original, imagens: [base], produto: null, comLogo: false, comReferencia: false };
    }
    const loja = (await this.loja(lojaId).get()).data() || {};
    const imagens = [];
    // "Sem logo": a logo nem vai para a IA.
    const logoUrl = logo === 'sem' ? null : (loja.chatProfileImageUrl || loja.chatProfileImage || null);
    const imagemDaLogo = logoUrl ? await this.baixar(logoUrl).catch(() => null) : null;
    if (imagemDaLogo) imagens.push(await this.paraPng(imagemDaLogo, 512));
    const escuraUrl = imagemDaLogo ? (loja.logoFundoEscuroUrl || null) : null;
    const imagemDaLogoEscura = escuraUrl ? await this.baixar(escuraUrl).catch(() => null) : null;
    if (imagemDaLogoEscura) imagens.push(await this.paraPng(imagemDaLogoEscura, 512));
    let produto = null;
    if (produtoId) {
      const documento = await this.loja(lojaId).collection('Products').doc(String(produtoId)).get();
      if (!documento.exists) throw recusa('Produto não encontrado.', 'banner_ia_produto', 404);
      const data = documento.data() || {};
      const fotoUrl = typeof data.images?.[0] === 'string' ? data.images[0] : data.images?.[0]?.fileUrl;
      const foto = fotoUrl ? await this.baixar(fotoUrl).catch(() => null) : null;
      if (foto) imagens.push(await this.paraPng(foto));
      produto = { id: documento.id, nome: data.name || '', preco: precoDoProdutoNoApp(data) };
    }
    let comReferencia = false;
    if (referenciaBase64) {
      const referencia = Buffer.from(String(referenciaBase64), 'base64');
      if (referencia.length) { imagens.push(await this.paraPng(referencia)); comReferencia = true; }
    }
    return { original: null, imagens, produto, comLogo: Boolean(imagemDaLogo), comLogoEscura: Boolean(imagemDaLogoEscura), comReferencia };
  }

  // Uma chamada por opcao (n = 1), cada uma com o pedido da sua direcao, em paralelo. O uso soma as tres.
  async chamarAsOpcoes({ pedidos, qualidade, tamanho, imagens }) {
    const respostas = await Promise.all(pedidos.map((pedido) => this.chamar({ pedido, qualidade, tamanho, imagens, n: 1 })));
    const soma = (campo) => respostas.reduce((total, r) => total + (Number(r.uso?.[campo]) || 0), 0);
    const uso = respostas.some((r) => r.uso) ? { input_tokens: soma('input_tokens'), output_tokens: soma('output_tokens'), total_tokens: soma('total_tokens') } : null;
    return { imagens: respostas.flatMap((r) => r.imagens.slice(0, 1)), uso };
  }

  async chamar({ pedido, qualidade, tamanho, imagens, n = OPCOES }) {
    const comum = { model: MODELO_DO_BANNER, prompt: pedido, size: tamanho, quality: qualidade, output_format: 'png', n };
    let resposta;
    if (imagens.length) {
      const corpo = new FormData();
      Object.entries(comum).forEach(([chave, valor]) => corpo.append(chave, String(valor)));
      imagens.forEach((imagem, indice) => corpo.append('image[]', new Blob([imagem], { type: 'image/png' }), `entrada-${indice + 1}.png`));
      resposta = await this.fetcher('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body: corpo });
    } else {
      resposta = await this.fetcher('https://api.openai.com/v1/images/generations', {
        method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(comum),
      });
    }
    const json = await resposta.json().catch(() => ({}));
    if (!resposta.ok) {
      const motivo = json?.error?.message ? ` (${String(json.error.message).slice(0, 160)})` : '';
      throw recusa(`A IA não gerou o banner${motivo}. Nada foi cobrado.`, 'banner_ia_falhou', 502);
    }
    const imagensGeradas = (json?.data || []).map((item) => item?.b64_json).filter(Boolean).map((base64) => Buffer.from(base64, 'base64'));
    if (!imagensGeradas.length) throw recusa('A IA não devolveu o banner. Nada foi cobrado.', 'banner_ia_vazio', 502);
    return { imagens: imagensGeradas, uso: json.usage || null };
  }

  // Thay, 03/12: o banner nunca sai cortado. Nada desenhado fora da area: recorta a area. Algo fora: a imagem
  // da IA entra inteira, e as sobras dos lados ganham a cor media da borda de cada lado.
  async inteira(gerada, medida) {
    const sharp = await this.sharp();
    const encaixada = await sharp(gerada, { failOn: 'none' }).resize(medida.largura, medida.altura, { fit: 'inside' }).png().toBuffer();
    const { width, height } = await sharp(encaixada).metadata();
    const corDa = async (regiao) => {
      const { channels } = await sharp(encaixada).extract(regiao).stats();
      const [r, g, b] = channels.map((canal) => Math.round(canal.mean));
      return { r, g, b };
    };
    const sobraX = medida.largura - width;
    const sobraY = medida.altura - height;
    const lados = { left: Math.floor(sobraX / 2), right: Math.ceil(sobraX / 2), top: Math.floor(sobraY / 2), bottom: Math.ceil(sobraY / 2) };
    let imagem = encaixada;
    if (sobraX > 0) {
      const faixa = Math.min(4, width);
      const [esquerda, direita] = await Promise.all([
        corDa({ left: 0, top: 0, width: faixa, height }),
        corDa({ left: width - faixa, top: 0, width: faixa, height }),
      ]);
      imagem = await sharp(imagem).extend({ left: lados.left, right: 0, top: 0, bottom: 0, background: esquerda }).png().toBuffer();
      imagem = await sharp(imagem).extend({ left: 0, right: lados.right, top: 0, bottom: 0, background: direita }).png().toBuffer();
    }
    if (sobraY > 0) {
      const faixa = Math.min(4, height);
      const [cima, baixo] = await Promise.all([
        corDa({ left: 0, top: 0, width, height: faixa }),
        corDa({ left: 0, top: height - faixa, width, height: faixa }),
      ]);
      imagem = await sharp(imagem).extend({ left: 0, right: 0, top: lados.top, bottom: 0, background: cima }).png().toBuffer();
      imagem = await sharp(imagem).extend({ left: 0, right: 0, top: 0, bottom: lados.bottom, background: baixo }).png().toBuffer();
    }
    return sharp(imagem);
  }

  async semNadaFora(gerada, tipo) {
    const sharp = await this.sharp();
    const area = areaDoBanner(tipo);
    const lido = await sharp(gerada, { failOn: 'none' })
      .resize(Math.round(area.largura / 2), Math.round(area.altura / 2), { fit: 'fill' })
      .greyscale().raw().toBuffer({ resolveWithObject: true });
    return !temConteudoFora(lido, area);
  }

  // Na medida do tipo, em JPEG. No "completar", a arte original vai por cima, intacta, no meio.
  async naMedida(gerada, { tipo, modo, original }) {
    const sharp = await this.sharp();
    const medida = MEDIDAS_DO_BANNER[tipo];
    // No completar, a arte enviada vai inteira por cima; a IA so faz o fundo, que pode ser recortado.
    const recortar = modo === 'completar' || await this.semNadaFora(gerada, tipo);
    let saida = recortar
      ? sharp(gerada, { failOn: 'none' }).resize(medida.largura, medida.altura, { fit: 'cover', position: 'centre' })
      : await this.inteira(gerada, medida);
    if (modo === 'completar' && original) {
      const arte = await sharp(original, { failOn: 'none' }).resize({ width: medida.largura, height: medida.altura, fit: 'inside' }).png().toBuffer();
      const { width, height } = await sharp(arte).metadata();
      saida = sharp(await saida.png().toBuffer()).composite([{ input: arte, left: Math.round((medida.largura - width) / 2), top: Math.round((medida.altura - height) / 2) }]);
    }
    return saida.jpeg({ quality: 88 }).toBuffer();
  }

  async gerar(lojaId, { modo, tipo = 'principal', qualidade = 'medium', detalhes = '', imagemBase64 = null, produtoId = null, tema = '', posicao = 'centro', logo = 'cantoDireito', referenciaBase64 = null, imagemUrl = null }, ator = {}) {
    if (!this.apiKey) throw recusa('A IA não está configurada no Core.', 'banner_ia_sem_chave', 503);
    if (!['ajustar', 'completar', 'criar', 'melhorar'].includes(modo)) throw recusa('Modo inválido.', 'banner_ia_modo');
    if (!LOGOS_DO_BANNER.includes(logo)) throw recusa('Lugar da logo inválido.', 'banner_ia_logo');
    // Antes de baixar ou cobrar: com produto, a logo grande no centro nao cabe.
    if (modo === 'criar') layoutComLogo({ logo, posicao, comProduto: Boolean(produtoId) });
    if (modo === 'criar' && tipo === 'popup' && logo.startsWith('grande')) throw recusa('No popup, a logo fica num canto.', 'banner_ia_logo');
    if (!MEDIDAS_DO_BANNER[tipo]) throw recusa('Tipo inválido.', 'banner_ia_tipo');
    if (!QUALIDADES_DO_BANNER.includes(qualidade)) throw recusa('Qualidade inválida.', 'banner_ia_qualidade');
    // Tela nova (03/12): no tema, a epoca escolhida vem em `tema` e a descricao em `detalhes`; basta uma.
    if (modo === 'criar' && !produtoId && !String(tema || '').trim() && !String(detalhes || '').trim()) throw recusa('Escolha um produto ou descreva o banner.', 'banner_ia_sem_base');
    const entrada = await this.entradas({ modo, tipo, lojaId, imagemBase64, produtoId, logo, referenciaBase64, imagemUrl });
    const pedidos = DIRECOES_DO_BANNER[modo].map((direcao) => pedidoDoBanner({ modo, tipo, detalhes, produto: entrada.produto, tema, comLogo: entrada.comLogo, posicao, direcao, logo, comReferencia: entrada.comReferencia, comLogoEscura: Boolean(entrada.comLogoEscura) }));
    const { imagens, uso } = await this.chamarAsOpcoes({ pedidos, qualidade, tamanho: MEDIDAS_DO_BANNER[tipo].pedido, imagens: entrada.imagens });
    const quando = this.serverTimestamp();
    const galeria = this.loja(lojaId).collection('GaleriaDeBanners');
    const opcoes = [];
    for (const gerada of imagens.slice(0, OPCOES)) {
      const final = await this.naMedida(gerada, { tipo, modo, original: entrada.original });
      const ref = galeria.doc();
      const url = await gravarNoStorage(this.bucket, `estabelecimentos/${lojaId}/galeriaDeBanners/${ref.id}.jpg`, final, 'image/jpeg');
      const item = { url, tipo, modo, qualidade, produtoId: entrada.produto?.id || null, criadoEm: quando, por: ator.email || ator.uid || null };
      await ref.set(item);
      opcoes.push({ id: ref.id, url, tipo });
    }
    const valor = PRECO_DA_GERACAO[qualidade];
    const custoUsd = custoDeImagemUsd(MODELO_DO_BANNER, uso);
    await this.loja(lojaId).collection('UsoDeRecursos').doc(randomUUID()).set({
      recurso: 'bannersComIa', descricao: `Banner com IA · ${ROTULO_DA_QUALIDADE[qualidade]} · ${OPCOES} opções`, valor, qualidade, modo, tipo,
      opcoes: opcoes.map((opcao) => opcao.id), modelo: MODELO_DO_BANNER, custoUsd, criadoEm: quando, por: ator.email || ator.uid || null, porNome: ator.nome || null,
    });
    return { opcoes, valor };
  }

  async galeria(lojaId) {
    const snapshot = await this.loja(lojaId).collection('GaleriaDeBanners').orderBy('criadoEm', 'desc').limit(200).get();
    return snapshot.docs.map((documento) => {
      const data = documento.data() || {};
      const criado = typeof data.criadoEm?.toDate === 'function' ? data.criadoEm.toDate() : (data.criadoEm ? new Date(data.criadoEm) : null);
      return { id: documento.id, url: data.url, tipo: data.tipo || 'principal', criadoEm: criado ? criado.toISOString() : null };
    });
  }

  async removerDaGaleria(lojaId, id) {
    const ref = this.loja(lojaId).collection('GaleriaDeBanners').doc(String(id));
    const documento = await ref.get();
    if (!documento.exists) throw recusa('Banner não encontrado na galeria.', 'galeria_nao_encontrado', 404);
    await ref.delete();
    await this.bucket?.file(`estabelecimentos/${lojaId}/galeriaDeBanners/${documento.id}.jpg`).delete().catch(() => {});
    return { id: documento.id };
  }

  // A imagem da galeria, para virar banner (o Core cria pelo mesmo caminho do "Criar novo").
  async imagemDaGaleria(lojaId, id) {
    const documento = await this.loja(lojaId).collection('GaleriaDeBanners').doc(String(id)).get();
    if (!documento.exists) throw recusa('Banner não encontrado na galeria.', 'galeria_nao_encontrado', 404);
    const [conteudo] = await this.bucket.file(`estabelecimentos/${lojaId}/galeriaDeBanners/${documento.id}.jpg`).download();
    return { conteudo, tipo: documento.data()?.tipo || 'principal' };
  }

  // Uso do mes para a loja: sem o custo em dolar (so o Admin ve).
  async usoDoMes(lojaId, agora = new Date()) {
    const inicio = new Date(agora.getFullYear(), agora.getMonth(), 1);
    const snapshot = await this.loja(lojaId).collection('UsoDeRecursos').where('criadoEm', '>=', inicio).orderBy('criadoEm', 'desc').get();
    const itens = snapshot.docs.map((documento) => {
      const data = documento.data() || {};
      const criado = typeof data.criadoEm?.toDate === 'function' ? data.criadoEm.toDate() : new Date(data.criadoEm);
      return { id: documento.id, descricao: data.descricao || '', valor: Number(data.valor) || 0, por: data.porNome || data.por || '', criadoEm: criado.toISOString() };
    });
    return { itens, total: itens.reduce((soma, item) => soma + item.valor, 0) };
  }
}
