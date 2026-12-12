// Som das notificações da loja (cola B57-196b, decisões 3 e 11): conferência do arquivo e a cópia que o
// iPhone toca, sem biblioteca de áudio (só leitura dos cabeçalhos e dos quadros).
// - A loja envia MP3 ou WAV, até 5 s e 500 KB.
// - WAV: o Core lê as amostras e monta a cópia do iPhone em CAF, LPCM 16 bits.
// - MP3: a duração sai dos quadros do arquivo; as amostras vêm do navegador do Gerenciador Web, que
//   decodifica o MP3 (decodeAudioData) e manda junto um WAV PCM 16 bits. O Core confere que esse WAV
//   tem a mesma duração do MP3 (folga de 0,3 s) e monta o CAF com ele.

export const LIMITE_DO_SOM_BYTES = 500 * 1024;
export const LIMITE_DO_SOM_MS = 5000;
export const FOLGA_DA_DURACAO_MS = 300;

export class ErroDeAudio extends Error {
  constructor(mensagem, code) {
    super(mensagem);
    this.code = code;
  }
}
const recusa = (mensagem, code) => new ErroDeAudio(mensagem, code);

export function tipoDoAudio(conteudo) {
  if (!Buffer.isBuffer(conteudo) || conteudo.length < 12) return null;
  if (conteudo.toString('ascii', 0, 4) === 'RIFF' && conteudo.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (conteudo.toString('ascii', 0, 3) === 'ID3') return 'mp3';
  if (conteudo[0] === 0xff && (conteudo[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

// WAV: formato (1 = PCM inteiro, 3 = ponto flutuante), canais, taxa, bits e o trecho das amostras.
export function lerWav(conteudo) {
  if (tipoDoAudio(conteudo) !== 'wav') throw recusa('O arquivo não é um WAV.', 'som_wav_invalido');
  let posicao = 12;
  let fmt = null;
  let dados = null;
  while (posicao + 8 <= conteudo.length) {
    const id = conteudo.toString('ascii', posicao, posicao + 4);
    const tamanho = conteudo.readUInt32LE(posicao + 4);
    const inicio = posicao + 8;
    if (id === 'fmt ' && inicio + 16 <= conteudo.length) {
      let formato = conteudo.readUInt16LE(inicio);
      if (formato === 0xfffe && tamanho >= 40) formato = conteudo.readUInt16LE(inicio + 24); // WAVE_FORMAT_EXTENSIBLE
      fmt = {
        formato,
        canais: conteudo.readUInt16LE(inicio + 2),
        taxa: conteudo.readUInt32LE(inicio + 4),
        bits: conteudo.readUInt16LE(inicio + 14),
      };
    } else if (id === 'data') {
      dados = conteudo.subarray(inicio, Math.min(inicio + tamanho, conteudo.length));
    }
    posicao = inicio + tamanho + (tamanho % 2);
  }
  if (!fmt || !dados) throw recusa('O WAV está incompleto.', 'som_wav_invalido');
  if (![1, 3].includes(fmt.formato) || !fmt.canais || fmt.canais > 2 || !fmt.taxa || fmt.taxa > 96000) {
    throw recusa('Use WAV sem compressão, mono ou estéreo.', 'som_wav_formato');
  }
  if ((fmt.formato === 1 && ![8, 16, 24, 32].includes(fmt.bits)) || (fmt.formato === 3 && fmt.bits !== 32)) {
    throw recusa('Use WAV sem compressão, mono ou estéreo.', 'som_wav_formato');
  }
  const bytesPorQuadro = (fmt.bits / 8) * fmt.canais;
  const quadros = Math.floor(dados.length / bytesPorQuadro);
  return { ...fmt, dados, quadros, duracaoMs: Math.round((quadros / fmt.taxa) * 1000) };
}

// Amostras do WAV em PCM 16 bits little-endian, intercaladas.
export function pcm16DoWav(wav) {
  const { formato, bits, canais, dados, quadros } = wav;
  const total = quadros * canais;
  const saida = Buffer.alloc(total * 2);
  const limitar = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
  for (let i = 0; i < total; i += 1) {
    let valor;
    if (formato === 3) valor = limitar(dados.readFloatLE(i * 4) * 32767);
    else if (bits === 16) valor = dados.readInt16LE(i * 2);
    else if (bits === 8) valor = (dados[i] - 128) << 8;
    else if (bits === 24) valor = dados.readIntLE(i * 3, 3) >> 8;
    else valor = dados.readInt32LE(i * 4) >> 16;
    saida.writeInt16LE(valor, i * 2);
  }
  return saida;
}

const TAXAS_MPEG = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

// MP3 (MPEG camada III): soma as amostras de cada quadro. Pula a etiqueta ID3v2 do começo.
export function duracaoDoMp3(conteudo) {
  if (tipoDoAudio(conteudo) !== 'mp3') throw recusa('O arquivo não é um MP3.', 'som_mp3_invalido');
  let posicao = 0;
  if (conteudo.toString('ascii', 0, 3) === 'ID3' && conteudo.length >= 10) {
    const tamanho = ((conteudo[6] & 0x7f) << 21) | ((conteudo[7] & 0x7f) << 14) | ((conteudo[8] & 0x7f) << 7) | (conteudo[9] & 0x7f);
    posicao = 10 + tamanho + ((conteudo[5] & 0x10) ? 10 : 0);
  }
  let amostras = 0;
  let taxa = 0;
  let quadros = 0;
  while (posicao + 4 <= conteudo.length) {
    const b1 = conteudo[posicao + 1];
    const b2 = conteudo[posicao + 2];
    if (conteudo[posicao] !== 0xff || (b1 & 0xe0) !== 0xe0) { posicao += 1; continue; }
    const versao = (b1 >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const camada = (b1 >> 1) & 0x03; // 1 = camada III
    const indiceBitrate = (b2 >> 4) & 0x0f;
    const indiceTaxa = (b2 >> 2) & 0x03;
    if (versao === 1 || camada !== 1 || indiceBitrate === 0 || indiceBitrate === 15 || indiceTaxa === 3) { posicao += 1; continue; }
    const taxaDoQuadro = TAXAS_MPEG[versao][indiceTaxa];
    const bitrate = (versao === 3 ? BITRATES_V1_L3 : BITRATES_V2_L3)[indiceBitrate] * 1000;
    const preenchimento = (b2 >> 1) & 0x01;
    const amostrasDoQuadro = versao === 3 ? 1152 : 576;
    const tamanhoDoQuadro = Math.floor(((amostrasDoQuadro / 8) * bitrate) / taxaDoQuadro) + preenchimento;
    if (tamanhoDoQuadro < 4) { posicao += 1; continue; }
    amostras += amostrasDoQuadro;
    taxa = taxaDoQuadro;
    quadros += 1;
    posicao += tamanhoDoQuadro;
  }
  if (!quadros || !taxa) throw recusa('Não deu para ler o MP3.', 'som_mp3_invalido');
  return Math.round((amostras / taxa) * 1000);
}

// CAF (Core Audio Format) com LPCM 16 bits little-endian: o que o iPhone toca em Library/Sounds.
export function cafDePcm16(pcm, { taxa, canais }) {
  const cabecalho = Buffer.alloc(8);
  cabecalho.write('caff', 0, 'ascii');
  cabecalho.writeUInt16BE(1, 4);
  cabecalho.writeUInt16BE(0, 6);
  const desc = Buffer.alloc(12 + 32);
  desc.write('desc', 0, 'ascii');
  desc.writeBigInt64BE(32n, 4);
  desc.writeDoubleBE(taxa, 12);
  desc.write('lpcm', 20, 'ascii');
  desc.writeUInt32BE(2 | 0, 24); // kCAFLinearPCMFormatFlagIsLittleEndian, inteiro
  desc.writeUInt32BE(2 * canais, 28); // bytes por pacote
  desc.writeUInt32BE(1, 32); // quadros por pacote
  desc.writeUInt32BE(canais, 36);
  desc.writeUInt32BE(16, 40);
  const dados = Buffer.alloc(12 + 4);
  dados.write('data', 0, 'ascii');
  dados.writeBigInt64BE(BigInt(4 + pcm.length), 4);
  dados.writeUInt32BE(0, 12); // edit count
  return Buffer.concat([cabecalho, desc, dados, pcm]);
}

// Confere o som da loja e devolve o arquivo original (para o Android) e a cópia CAF (para o iPhone).
// `pcm`: WAV PCM gerado pelo navegador a partir do MP3 (obrigatório quando o arquivo é MP3).
export function prepararSom(arquivo, { pcm = null } = {}) {
  if (!Buffer.isBuffer(arquivo) || !arquivo.length) throw recusa('Escolha o arquivo do som.', 'som_vazio');
  if (arquivo.length > LIMITE_DO_SOM_BYTES) throw recusa('O som pode ter até 500 KB.', 'som_grande');
  const tipo = tipoDoAudio(arquivo);
  if (!tipo) throw recusa('Use MP3 ou WAV.', 'som_formato');
  let duracaoMs;
  let amostras;
  if (tipo === 'wav') {
    amostras = lerWav(arquivo);
    duracaoMs = amostras.duracaoMs;
  } else {
    duracaoMs = duracaoDoMp3(arquivo);
    if (!Buffer.isBuffer(pcm) || !pcm.length) throw recusa('Não deu para preparar o som para o iPhone. Envie de novo.', 'som_sem_pcm');
    amostras = lerWav(pcm);
    if (Math.abs(amostras.duracaoMs - duracaoMs) > FOLGA_DA_DURACAO_MS) {
      throw recusa('Não deu para preparar o som para o iPhone. Envie de novo.', 'som_pcm_diferente');
    }
  }
  if (duracaoMs > LIMITE_DO_SOM_MS) throw recusa('O som pode ter até 5 segundos.', 'som_longo');
  if (duracaoMs <= 0) throw recusa('O som está vazio.', 'som_vazio');
  const caf = cafDePcm16(pcm16DoWav(amostras), { taxa: amostras.taxa, canais: amostras.canais });
  return {
    tipo,
    contentType: tipo === 'mp3' ? 'audio/mpeg' : 'audio/wav',
    original: arquivo,
    caf,
    duracaoMs,
    bytes: arquivo.length,
  };
}
