// Cola 127, item 1: produto "fora do ERP" sai do app depois de 2 cargas completas seguidas sem o seu
// codigo de barras.
//
// Hoje (integrador 1.0.39, integration_controller.dart notFromErpUpdates) a carga completa do Linear
// marca com o motivo fora_do_erp (offReasons, offReasonsSince.fora_do_erp) o produto publicado cujo
// codigo de barras nao veio no arquivo, sem mexer em mais nada: o produto continua no app. Quando o
// codigo volta em qualquer arquivo, o integrador tira o motivo e grava isActive pelas regras de
// sempre (hasChangesToSync, offReasons diferentes), e o produto volta sozinho.
//
// Esta rotina roda quando a nuvem grava o registro de uma carga completa do Linear
// (estabelecimentos/{loja}/IntegrationLogs, arquivo PRODUTOSddmmaaaahhmmss.xml, sem erro) e tira
// do app (isActive false) o produto ligado, fora da lixeira, que ja estava com fora_do_erp desde
// antes desta carga (offReasonsSince.fora_do_erp anterior ao inicio da leitura, ou sem data):
// a carga anterior marcou e esta tambem nao trouxe o codigo, senao o integrador teria tirado o
// motivo. Produto marcado nesta propria carga (primeira falta) fica como esta.
//
// Carga completa pequena demais (menos de 90% dos produtos da carga completa anterior, a mesma
// regra do integrador para marcar fora_do_erp) nao conta: nada sai.
//
// Nao apaga nada, nao manda para a lixeira e nao mexe nos motivos: so isActive e updatedAt. Cada
// saida entra no Log das acoes da equipe (AcoesEquipe) como as saidas do integrador
// (produto.saiuDoApp, quem "Linear", origem integrador), na mesma transacao da gravacao.
//
// Arquivo puro: recebe db e FieldValue por parametro.

const ORIGEM = 'tirarDoAppForaDoErp';
const FORA_DO_ERP = 'fora_do_erp';
const CARGA_COMPLETA_DO_LINEAR = /^PRODUTOS\d{14}\.xml$/i;
const PROPORCAO_MINIMA = 0.9;
const LOGS_LIDOS_PARA_A_ANTERIOR = 200;

function emMs(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor.toMillis === 'function') return valor.toMillis();
  if (typeof valor.toDate === 'function') return valor.toDate().getTime();
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  if (typeof valor.seconds === 'number') return valor.seconds * 1000;
  if (typeof valor._seconds === 'number') return valor._seconds * 1000;
  if (typeof valor === 'string') {
    const ms = Date.parse(valor);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

function numero(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

// Registro de uma carga completa do Linear, lida sem erro e com produtos.
function ehCargaCompletaDoLinear(carga) {
  if (!carga || typeof carga.fileName !== 'string') return false;
  if (!CARGA_COMPLETA_DO_LINEAR.test(carga.fileName.trim())) return false;
  if (carga.error) return false;
  return (numero(carga.productsRead) ?? 0) > 0;
}

// Instante que separa "marcado antes desta carga" de "marcado por esta carga": o inicio da leitura.
function inicioDaCarga(carga) {
  return emMs(carga?.startedAt) ?? emMs(carga?.receivedAt);
}

// Produto que sai agora: ligado, fora da lixeira, com fora_do_erp marcado antes do inicio desta carga.
function saiDoApp(produto, inicio) {
  if (!produto || produto.isActive !== true || produto.isTrashed === true) return false;
  const motivos = Array.isArray(produto.offReasons) ? produto.offReasons : [];
  if (!motivos.includes(FORA_DO_ERP)) return false;
  const desde = emMs(produto.offReasonsSince?.[FORA_DO_ERP]);
  return desde === null || desde < inicio;
}

function registroDaSaida({ produtoId, produto, FieldValue }) {
  const motivos = Array.isArray(produto.offReasons) ? [...produto.offReasons] : [FORA_DO_ERP];
  return {
    em: FieldValue.serverTimestamp(),
    quem: 'Linear',
    tela: 'integrador',
    acao: 'produto.saiuDoApp',
    alvo: { tipo: 'produto', id: produtoId, rotulo: produto.name || produtoId },
    antes: { isActive: true, offReasons: motivos },
    depois: { isActive: false, offReasons: motivos },
    origem: 'integrador',
    motivo: null,
    origemDaAcao: { tipo: 'rotina', tela: ORIGEM, caminho: [], rota: null },
  };
}

// Carga completa anterior a esta (a mais recente com recebimento antes dela), ou null.
async function cargaCompletaAnterior({ loja, carga }) {
  const recebida = carga.receivedAt ?? null;
  if (recebida === null) return null;
  const snapshot = await loja.collection('IntegrationLogs')
    .where('receivedAt', '<', recebida)
    .orderBy('receivedAt', 'desc')
    .limit(LOGS_LIDOS_PARA_A_ANTERIOR)
    .get();
  const anterior = snapshot.docs.map((documento) => documento.data() || {}).find(ehCargaCompletaDoLinear);
  return anterior || null;
}

// Carga que conta: completa do Linear e com pelo menos 90% dos produtos da completa anterior.
async function cargaConta({ loja, carga }) {
  if (!ehCargaCompletaDoLinear(carga)) return { conta: false, motivo: 'nao_e_carga_completa' };
  const anterior = await cargaCompletaAnterior({ loja, carga });
  const lidos = numero(carga.productsRead) ?? 0;
  const antes = numero(anterior?.productsRead);
  if (antes !== null && antes > 0 && lidos < antes * PROPORCAO_MINIMA) {
    return { conta: false, motivo: 'carga_pequena', lidos, antes };
  }
  return { conta: true };
}

async function tirarDoAppOsForaDoErp({ db, FieldValue, lojaId, carga }) {
  const loja = db.collection('estabelecimentos').doc(lojaId);
  const avaliacao = await cargaConta({ loja, carga });
  if (!avaliacao.conta) return { ...avaliacao, candidatos: 0, tirados: 0, falhas: 0 };
  const inicio = inicioDaCarga(carga);
  if (inicio === null) return { conta: false, motivo: 'carga_sem_data', candidatos: 0, tirados: 0, falhas: 0 };
  const snapshot = await loja.collection('Products')
    .where('offReasons', 'array-contains', FORA_DO_ERP)
    .where('isTrashed', '==', false)
    .get();
  const candidatos = snapshot.docs.filter((documento) => saiDoApp(documento.data(), inicio));
  let tirados = 0;
  let falhas = 0;
  for (const candidato of candidatos) {
    try {
      // Le de novo na transacao: se o integrador tirou o motivo ou alguem mudou o produto entre a
      // consulta e a gravacao, nada e gravado.
      // eslint-disable-next-line no-await-in-loop
      const tirou = await db.runTransaction(async (transacao) => {
        const atual = await transacao.get(candidato.ref);
        const produto = atual.exists ? atual.data() || {} : null;
        if (!saiDoApp(produto, inicio)) return false;
        transacao.update(candidato.ref, { isActive: false, updatedAt: FieldValue.serverTimestamp() });
        transacao.create(loja.collection('AcoesEquipe').doc(), registroDaSaida({ produtoId: candidato.id, produto, FieldValue }));
        return true;
      });
      if (tirou) tirados += 1;
    } catch (error) {
      falhas += 1;
      console.error(`[${ORIGEM}] Falha no produto`, { establishmentId: lojaId, productId: candidato.id, error });
    }
  }
  return { conta: true, candidatos: candidatos.length, tirados, falhas };
}

module.exports = {
  CARGA_COMPLETA_DO_LINEAR,
  FORA_DO_ERP,
  ORIGEM,
  PROPORCAO_MINIMA,
  cargaConta,
  ehCargaCompletaDoLinear,
  inicioDaCarga,
  registroDaSaida,
  saiDoApp,
  tirarDoAppOsForaDoErp,
};
