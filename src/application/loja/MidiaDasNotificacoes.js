import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { autorDaAcao } from '../../domain/logs/autorDaAcao.js';
import { ErroDeAudio, prepararSom } from '../../domain/notificacoes/audioDaNotificacao.js';
import { gravarNoStorage } from './arquivosDaAparencia.js';

// Foto e som das notificações para clientes (cola B57-196b, decisões 3, 4 e 11; mockups
// mockup-web-notificacao-formatos-aprovado.html e mockup-web-perfil-som-telefone-aprovado.html).
// - Foto da notificação: JPG ou PNG, até 1 MB, guardada como veio em
//   appMobile/companyImages/{loja}/notificacoes/foto_{ms}.{jpg|png}. O envio só aceita foto desta pasta.
// - Som da loja (Ajustes > Perfil da loja): MP3 ou WAV, até 5 s e 500 KB, em
//   appMobile/companyImages/{loja}/som/notificacao_{ms}.{mp3|wav}, com a cópia do iPhone em CAF
//   (LPCM 16 bits) em .../som/notificacao_{ms}.caf. No documento da loja:
//   somDaNotificacao = { nome, arquivo, android, ios, duracaoMs, bytes, atualizadoEm }. O `nome` muda a
//   cada som enviado (o app cria um canal por nome no Android e grava Library/Sounds/<nome>.caf no iPhone).
// - "Remover" tira o campo da loja; os arquivos ficam no Storage (nada é apagado). Sem som salvo, nada toca.
// - Gravação pelo Firebase Admin: nenhuma regra do Storage ou do banco muda.
export const LIMITE_DA_FOTO_BYTES = 1024 * 1024;
export const CAMPO_DO_SOM = 'somDaNotificacao';
export const PASTA_DAS_FOTOS = (lojaId) => `appMobile/companyImages/${lojaId}/notificacoes/`;
export const PASTA_DO_SOM = (lojaId) => `appMobile/companyImages/${lojaId}/som/`;

const recusa = (mensagem, code, statusCode = 400) => new AppError(mensagem, { statusCode, code });

export function tipoDaFoto(conteudo) {
  if (!Buffer.isBuffer(conteudo) || conteudo.length < 8) return null;
  if (conteudo[0] === 0xff && conteudo[1] === 0xd8 && conteudo[2] === 0xff) return { extensao: 'jpg', contentType: 'image/jpeg' };
  if (conteudo.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { extensao: 'png', contentType: 'image/png' };
  return null;
}

function nomeDoArquivo(texto, extensao) {
  const limpo = String(texto || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80);
  return limpo || `som.${extensao}`;
}

export class MidiaDasNotificacoes {
  constructor({ firestore, bucket, agora = () => Date.now(), serverTimestamp = () => FieldValue.serverTimestamp(), apagarCampo = () => FieldValue.delete() }) {
    this.firestore = firestore;
    this.bucket = bucket;
    this.agora = agora;
    this.serverTimestamp = serverTimestamp;
    this.apagarCampo = apagarCampo;
  }

  loja(lojaId) {
    return this.firestore.collection('estabelecimentos').doc(lojaId);
  }

  // Foto da notificação: devolve { url }.
  async gravarFoto(lojaId, conteudo) {
    if (!Buffer.isBuffer(conteudo) || !conteudo.length) throw recusa('Escolha a foto.', 'notificacao_foto_vazia');
    if (conteudo.length > LIMITE_DA_FOTO_BYTES) throw recusa('A foto pode ter até 1 MB.', 'notificacao_foto_grande', 413);
    const tipo = tipoDaFoto(conteudo);
    if (!tipo) throw recusa('Use foto em JPG ou PNG.', 'notificacao_foto_formato');
    const caminho = `${PASTA_DAS_FOTOS(lojaId)}foto_${this.agora()}.${tipo.extensao}`;
    const url = await gravarNoStorage(this.bucket, caminho, conteudo, tipo.contentType);
    return { url };
  }

  async lerSom(lojaId) {
    const documento = await this.loja(lojaId).get();
    if (!documento.exists) throw recusa('Loja não encontrada.', 'loja_nao_encontrada', 404);
    const som = documento.data()?.[CAMPO_DO_SOM];
    return som && som.nome ? som : null;
  }

  // Som da loja: { arquivo (Buffer), nomeDoArquivo, pcm (Buffer, WAV do navegador quando é MP3) }.
  async gravarSom(lojaId, { arquivo, nomeDoArquivo: nomeEnviado, pcm = null } = {}, { conta = null, computador = null } = {}) {
    const anterior = await this.lerSom(lojaId);
    let preparado;
    try {
      preparado = prepararSom(arquivo, { pcm });
    } catch (erro) {
      if (erro instanceof ErroDeAudio) throw recusa(erro.message, erro.code);
      throw erro;
    }
    const nome = `notificacao_${this.agora()}`;
    const pasta = PASTA_DO_SOM(lojaId);
    const android = await gravarNoStorage(this.bucket, `${pasta}${nome}.${preparado.tipo}`, preparado.original, preparado.contentType);
    const ios = await gravarNoStorage(this.bucket, `${pasta}${nome}.caf`, preparado.caf, 'audio/x-caf');
    const som = {
      nome,
      arquivo: nomeDoArquivo(nomeEnviado, preparado.tipo),
      android,
      ios,
      duracaoMs: preparado.duracaoMs,
      bytes: preparado.bytes,
      atualizadoEm: this.serverTimestamp(),
    };
    await this.loja(lojaId).set({ [CAMPO_DO_SOM]: som }, { merge: true });
    await this.registrar(lojaId, { antes: anterior ? { arquivo: anterior.arquivo || anterior.nome } : null, depois: { arquivo: som.arquivo } }, { conta, computador });
    return { ...som, atualizadoEm: null };
  }

  async removerSom(lojaId, { conta = null, computador = null } = {}) {
    const anterior = await this.lerSom(lojaId);
    if (!anterior) return { removido: false };
    await this.loja(lojaId).update({ [CAMPO_DO_SOM]: this.apagarCampo() });
    await this.registrar(lojaId, { antes: { arquivo: anterior.arquivo || anterior.nome }, depois: null }, { conta, computador });
    return { removido: true };
  }

  async registrar(lojaId, { antes, depois }, { conta, computador }) {
    const autor = autorDaAcao(conta, computador);
    await this.loja(lojaId).collection('AcoesEquipe').doc().set({
      em: this.serverTimestamp(),
      quem: conta?.userDocument?.email || conta?.uid || '',
      tela: 'ajustes',
      acao: 'loja.somDaNotificacao',
      alvo: { tipo: 'loja', id: lojaId, rotulo: 'Som das notificações' },
      antes,
      depois,
      origem: 'manual',
      ...(autor ? { autor } : {}),
    });
  }
}
