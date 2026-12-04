import { AppError } from '../../domain/errors/AppError.js';

// Aberturas do app usuario (cola do Thay B57-77, item 9): o app registra cada abertura (cliente,
// loja, versao, plataforma, aparelho, data e hora) por esta rota, sem atrasar a Abertura; sem
// internet, guarda no aparelho e manda depois, varias de uma vez. O Core guarda e soma o total por
// loja, por cliente e os aparelhos iPhone e Android distintos, que o Gerenciador Web le no topo do
// funil amarelo e na tela Instalacoes.
//
// Onde fica (tudo so pelo Core, com a conta de servico; o app nao le nem grava direto):
//   AberturasDoApp/{loja}                         o total da loja
//   AberturasDoApp/{loja}/Aparelhos/{aparelho}    um por aparelho (id que o app cria na instalacao)
//   AberturasDoApp/{loja}/Clientes/{uid}          um por cliente com conta (a conta anonima nao conta)
//   AberturasDoApp/{loja}/Registros/{aparelho}_{ms} uma por abertura (o id repetido nao conta duas vezes)

export const COLECAO_DAS_ABERTURAS = 'AberturasDoApp';
// Ate 50 aberturas por envio (a fila do aparelho manda em pedacos).
export const MAXIMO_POR_ENVIO = 50;
// Abertura mais velha que isso ou no futuro (relogio do aparelho errado) fica de fora.
export const DIAS_ACEITOS = 30;
const FUTURO_ACEITO_MS = 5 * 60 * 1000;
const DIA_EM_MS = 24 * 60 * 60 * 1000;

const ID_VALIDO = /^[A-Za-z0-9_-]{1,128}$/;
const PLATAFORMAS = new Set(['android', 'ios']);

function texto(valor, maximo) {
  const limpo = typeof valor === 'string' ? valor.trim() : '';
  return limpo ? limpo.slice(0, maximo) : null;
}

function invalido(mensagem) {
  return new AppError(mensagem, { statusCode: 400, code: 'abertura_invalida' });
}

function paraIso(valor) {
  if (!valor) return null;
  if (typeof valor.toDate === 'function') return valor.toDate().toISOString();
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
}

function numero(valor) {
  return Number(valor) || 0;
}

// O total de um documento AberturasDoApp/{loja}, no formato da resposta.
export function totalDaLoja(lojaId, dados) {
  return {
    lojaId,
    aberturas: numero(dados?.aberturas),
    clientes: numero(dados?.clientes),
    aparelhos: {
      android: numero(dados?.aparelhos?.android),
      ios: numero(dados?.aparelhos?.ios),
    },
    ultimaAbertura: paraIso(dados?.ultimaAbertura),
  };
}

export class AberturasDoApp {
  constructor({ firestore, FieldValue, clock = () => Date.now() }) {
    this.firestore = firestore;
    this.FieldValue = FieldValue;
    this.clock = clock;
  }

  // POST /api/app/aberturas. auth: o token do app (uid; a conta anonima tem
  // firebase.sign_in_provider "anonymous"). corpo: { lojaId, versao, plataforma, aparelho: { id,
  // modelo }, aberturas: ["2026-12-04T15:00:00.000Z", ...] }. Devolve quantas entraram e quantas ja
  // estavam (reenvio da fila).
  async registrar({ auth, corpo }) {
    const lojaId = texto(corpo?.lojaId, 128);
    if (!lojaId || !ID_VALIDO.test(lojaId)) throw invalido('Loja invalida.');
    const plataforma = texto(corpo?.plataforma, 16)?.toLowerCase();
    if (!PLATAFORMAS.has(plataforma)) throw invalido('Plataforma invalida.');
    const aparelhoId = texto(corpo?.aparelho?.id, 128);
    if (!aparelhoId || !ID_VALIDO.test(aparelhoId)) throw invalido('Aparelho invalido.');
    const versao = texto(corpo?.versao, 32);
    const modelo = texto(corpo?.aparelho?.modelo, 80);
    if (!Array.isArray(corpo?.aberturas) || corpo.aberturas.length === 0) throw invalido('Sem aberturas.');
    if (corpo.aberturas.length > MAXIMO_POR_ENVIO) throw invalido('Aberturas demais num envio.');

    const agora = this.clock();
    const momentos = [...new Set(corpo.aberturas
      .map((valor) => new Date(valor).getTime())
      .filter((ms) => Number.isFinite(ms) && ms >= agora - DIAS_ACEITOS * DIA_EM_MS && ms <= agora + FUTURO_ACEITO_MS))]
      .sort((a, b) => a - b);
    const uid = auth?.uid || null;
    const anonimo = !uid || auth?.firebase?.sign_in_provider === 'anonymous';
    if (momentos.length === 0) return { recebidas: 0, repetidas: 0, foraDoPrazo: corpo.aberturas.length };

    const loja = this.firestore.collection('estabelecimentos').doc(lojaId);
    const total = this.firestore.collection(COLECAO_DAS_ABERTURAS).doc(lojaId);
    const aparelho = total.collection('Aparelhos').doc(aparelhoId);
    const cliente = anonimo ? null : total.collection('Clientes').doc(uid);
    const registros = momentos.map((ms) => total.collection('Registros').doc(`${aparelhoId}_${ms}`));

    return this.firestore.runTransaction(async (transacao) => {
      const [lojaDoc, aparelhoDoc, clienteDoc, ...registroDocs] = await Promise.all([
        transacao.get(loja),
        transacao.get(aparelho),
        cliente ? transacao.get(cliente) : Promise.resolve(null),
        ...registros.map((ref) => transacao.get(ref)),
      ]);
      if (!lojaDoc.exists) {
        throw new AppError('Loja nao encontrada.', { statusCode: 404, code: 'loja_nao_encontrada' });
      }
      const novas = momentos.filter((_, indice) => !registroDocs[indice].exists);
      const repetidas = momentos.length - novas.length;
      const foraDoPrazo = corpo.aberturas.length - momentos.length;
      if (novas.length === 0) return { recebidas: 0, repetidas, foraDoPrazo };

      const n = novas.length;
      const primeira = new Date(novas[0]);
      const ultima = new Date(novas.at(-1));
      const incremento = this.FieldValue.increment(n);
      const recebidoEm = new Date(agora);

      novas.forEach((ms) => {
        transacao.create(total.collection('Registros').doc(`${aparelhoId}_${ms}`), {
          lojaId, uid, anonimo, aparelhoId, plataforma, versao, modelo, em: new Date(ms), recebidoEm,
        });
      });

      const aparelhoNovo = !aparelhoDoc.exists;
      transacao.set(aparelho, {
        plataforma, versao, modelo, uid, aberturas: incremento, ultimaAbertura: ultima,
        ...(aparelhoNovo ? { primeiraAbertura: primeira } : {}),
      }, { merge: true });

      const clienteNovo = Boolean(cliente) && !clienteDoc.exists;
      if (cliente) {
        transacao.set(cliente, {
          aberturas: incremento, ultimaAbertura: ultima, ultimaPlataforma: plataforma, ultimaVersao: versao,
          ...(clienteNovo ? { primeiraAbertura: primeira } : {}),
        }, { merge: true });
      }

      transacao.set(total, {
        lojaId,
        aberturas: incremento,
        ultimaAbertura: ultima,
        atualizadoEm: recebidoEm,
        ...(aparelhoNovo ? { aparelhos: { [plataforma]: this.FieldValue.increment(1) } } : {}),
        ...(clienteNovo ? { clientes: this.FieldValue.increment(1) } : {}),
      }, { merge: true });

      return { recebidas: n, repetidas, foraDoPrazo };
    });
  }

  // GET /api/admin/aberturas: o total de cada loja e a soma de todas.
  async totais() {
    const documentos = await this.firestore.collection(COLECAO_DAS_ABERTURAS).get();
    const lojas = documentos.docs.map((doc) => totalDaLoja(doc.id, doc.data()))
      .sort((a, b) => b.aberturas - a.aberturas);
    const soma = lojas.reduce((acc, loja) => ({
      aberturas: acc.aberturas + loja.aberturas,
      clientes: acc.clientes + loja.clientes,
      aparelhos: {
        android: acc.aparelhos.android + loja.aparelhos.android,
        ios: acc.aparelhos.ios + loja.aparelhos.ios,
      },
    }), { aberturas: 0, clientes: 0, aparelhos: { android: 0, ios: 0 } });
    return { lojas, total: soma };
  }

  // GET /api/admin/aberturas/:lojaId: o total da loja e as aberturas de cada cliente (as mais
  // abertas primeiro, ate 500).
  async daLoja(lojaId) {
    const id = String(lojaId || '').trim();
    if (!ID_VALIDO.test(id)) {
      throw new AppError('Loja nao encontrada.', { statusCode: 404, code: 'loja_nao_encontrada' });
    }
    const total = this.firestore.collection(COLECAO_DAS_ABERTURAS).doc(id);
    const [totalDoc, clientes] = await Promise.all([
      total.get(),
      total.collection('Clientes').orderBy('aberturas', 'desc').limit(500).get(),
    ]);
    return {
      ...totalDaLoja(id, totalDoc.exists ? totalDoc.data() : null),
      porCliente: clientes.docs.map((doc) => ({
        uid: doc.id,
        aberturas: numero(doc.data().aberturas),
        primeiraAbertura: paraIso(doc.data().primeiraAbertura),
        ultimaAbertura: paraIso(doc.data().ultimaAbertura),
        ultimaPlataforma: doc.data().ultimaPlataforma || null,
        ultimaVersao: doc.data().ultimaVersao || null,
      })),
    };
  }
}
