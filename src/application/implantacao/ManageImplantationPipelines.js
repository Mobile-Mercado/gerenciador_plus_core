import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';

const PIPELINE_COLLECTION = 'implantacaoGrenciador';
const PIPELINE_DOCUMENT = 'pipeline';
const MANUAL_CHECKS = Object.freeze({
  '06': {
    catalogReviewed: 'Catálogo em homologação revisado',
    pricesAndWeightsChecked: 'Preços e pesos vs. ERP',
    purchaseFlowTested: 'Fluxo de compra testado',
    paymentIntegrationChecked: 'Integração de pagamento ok',
    clientApprovalRecorded: 'Aprovação formal do cliente',
    mobileDevicesTested: 'Teste mobile em 2 dispositivos',
  },
  '07': {
    previousStepsChecked: 'Todos os passos obrigatórios ok',
    agentProfileConfigured: 'Configuração de tom e persona',
    standardResponseTested: 'Teste de resposta padrão',
    channelsConnected: 'Canais conectados',
    responsibleAuthorization: 'Autorizado pelo responsável',
    clientNotified: 'Cliente notificado',
  },
});

export class ManageImplantationPipelines {
  constructor({ firestore }) {
    this.firestore = firestore;
  }

  async list({ maxItems = 100 } = {}) {
    const snapshot = await this.firestore
      .collectionGroup(PIPELINE_COLLECTION)
      .where('type', '==', 'pipeline')
      .limit(Math.min(100, Math.max(1, Number(maxItems) || 100)))
      .get();

    return snapshot.docs
      .filter((document) => document.id === PIPELINE_DOCUMENT)
      .map((document) => normalizePipeline(document.data(), establishmentIdFromPath(document.ref.path)))
      .sort((left, right) => timestampMs(right.updatedAt) - timestampMs(left.updatedAt));
  }

  async get(establishmentId) {
    const snapshot = await this.pipelineRef(establishmentId).get();
    if (!snapshot.exists) {
      throw new AppError('Implantação não encontrada para este estabelecimento.', {
        statusCode: 404,
        code: 'implantation_pipeline_not_found',
      });
    }
    return normalizePipeline(snapshot.data(), establishmentId);
  }

  async setApproval({ establishmentId, step, checkId, approved, note, adminUid }) {
    if (!MANUAL_CHECKS[step]?.[checkId]) {
      throw new AppError('Etapa ou verificação manual inválida.', {
        statusCode: 400,
        code: 'implantation_check_invalid',
      });
    }

    const reference = this.pipelineRef(establishmentId);
    await this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists) {
        throw new AppError('Implantação não encontrada para este estabelecimento.', {
          statusCode: 404,
          code: 'implantation_pipeline_not_found',
        });
      }

      const pipeline = normalizePipeline(snapshot.data(), establishmentId);
      const checks = pipeline.manualChecks[step];
      checks[checkId] = {
        ...checks[checkId],
        approved,
        note: String(note || '').trim().slice(0, 500),
        approvedByUid: approved ? adminUid : null,
        approvedAt: approved ? FieldValue.serverTimestamp() : null,
      };

      const values = Object.values(checks);
      const approvedCount = values.filter((item) => item.approved).length;
      const completed = approvedCount === values.length;
      const pct = Math.round((approvedCount / values.length) * 100);
      const unlockedSteps = new Set(pipeline.unlockedSteps);
      unlockedSteps.add(step);
      if (completed && step === '06') unlockedSteps.add('07');

      transaction.set(reference, {
        manualChecks: pipeline.manualChecks,
        steps: {
          ...pipeline.steps,
          [step]: {
            ...pipeline.steps[step],
            pct,
            status: completed ? 'concluido' : 'aguardando aprovação',
            hasRun: pipeline.steps[step]?.hasRun === true || completed,
            lastRunAt: completed ? new Date().toISOString() : pipeline.steps[step]?.lastRunAt || null,
          },
        },
        unlockedSteps: [...unlockedSteps].sort(),
        updatedAt: FieldValue.serverTimestamp(),
        lastApprovalByUid: adminUid,
      }, { merge: true });
    });

    return this.get(establishmentId);
  }

  // Aprovacao formal do lojista (faixa de implantacao do Gerenciador Plus): so depois que a
  // implantacao chega na validacao (etapa 06 liberada). Grava o nome de quem aprovou e a data,
  // e marca a verificacao clientApprovalRecorded da etapa 06.
  async aprovarFormalmente({ establishmentId, nome, uid }) {
    const reference = this.pipelineRef(establishmentId);
    await this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      const pipeline = normalizePipeline(snapshot.exists ? snapshot.data() : {}, establishmentId);
      // Mesma regra da faixa do painel: a 06 aberta ou as etapas antes dela (menos a 05, pulada)
      // terminadas.
      const antesDaValidacao = ['01', '02', '03', '04'].every((step) => Number(pipeline.steps?.[step]?.pct) >= 100);
      if (!pipeline.unlockedSteps.includes('06') && !antesDaValidacao) {
        throw new AppError('A aprovação formal abre quando a implantação chega na validação.', {
          statusCode: 409,
          code: 'implantacao_aprovacao_antes_da_validacao',
        });
      }
      if (pipeline.aprovacaoFormal?.em) {
        throw new AppError('A implantação já tem aprovação formal.', { statusCode: 409, code: 'implantacao_ja_aprovada' });
      }
      transaction.set(reference, {
        aprovacaoFormal: { nome, uid, em: FieldValue.serverTimestamp() },
        manualChecks: {
          '06': {
            clientApprovalRecorded: {
              ...pipeline.manualChecks['06'].clientApprovalRecorded,
              approved: true,
              note: `Aprovação formal de ${nome}`,
              approvedByUid: uid,
              approvedAt: FieldValue.serverTimestamp(),
            },
          },
        },
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    return this.get(establishmentId);
  }

  // Fase final da Ficha no Admin: "App nas lojas", marcada pela equipe.
  async marcarAppNasLojas({ establishmentId, feito, uid }) {
    await this.pipelineRef(establishmentId).set({
      type: 'pipeline',
      appNasLojas: feito ? { em: FieldValue.serverTimestamp(), uid } : null,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return this.get(establishmentId);
  }

  // Implantacao no Admin (mockup B aprovado em 12/12/2026): uma linha por loja em implantacao, com a etapa
  // (1 a 10), com quem ela esta e desde quando. "Desde" so com data gravada: a etapa anterior concluida
  // (lastRunAt), a aprovacao da loja (aprovadoEm) ou o envio do pedido (enviadoEm); sem data, null.
  // Le os pedidos abertos, as lojas (so os campos usados) e os documentos da implantacao.
  async painelDoAdmin() {
    const [abertos, lojas, pipelines] = await Promise.all([
      Promise.all(['em_analise', 'em_conversa'].map((status) => this.firestore.collection('pedidosDeLoja').where('status', '==', status).get())),
      this.firestore.collection('estabelecimentos').select('name', 'fantasyName', 'nomeEstabelecimento', 'status', 'isActive', 'aprovadoEm').get(),
      this.list({ maxItems: 100 }),
    ]);
    const porLoja = new Map(pipelines.map((pipeline) => [pipeline.establishmentId, pipeline]));
    const linhas = [];
    abertos.flatMap((consulta) => consulta.docs).forEach((documento) => {
      const data = documento.data() || {};
      linhas.push({
        id: `pedido:${documento.id}`,
        pedidoId: documento.id,
        lojaId: null,
        nome: data.name || data.razaoSocial || documento.id,
        etapa: 1,
        etapaNome: 'Pedido em análise',
        comQuem: data.status === 'em_conversa' ? 'Equipe · em conversa' : 'Equipe',
        desde: isoDe(data.enviadoEm || data.createdAt),
      });
    });
    const tempos = [];
    lojas.docs.forEach((documento) => {
      const data = documento.data() || {};
      const pipeline = porLoja.get(documento.id) || null;
      const aprovadoEm = isoDe(data.aprovadoEm);
      if (pipeline?.appNasLojas?.em) {
        const fim = isoDe(pipeline.appNasLojas.em);
        if (aprovadoEm && fim) tempos.push((new Date(fim) - new Date(aprovadoEm)) / 86400000);
        return;
      }
      // Loja antiga (sem status) so entra com a ficha aberta e fora do app.
      if (data.status !== 'aprovada' && !(pipeline && data.isActive === false && !data.status)) return;
      const etapa = etapaDaLoja(pipeline, aprovadoEm);
      linhas.push({
        id: `loja:${documento.id}`,
        pedidoId: null,
        lojaId: documento.id,
        nome: data.fantasyName || data.name || data.nomeEstabelecimento || documento.id,
        ...etapa,
      });
    });
    linhas.sort((a, b) => (a.desde && b.desde ? a.desde.localeCompare(b.desde) : (!a.desde) - (!b.desde)));
    return {
      lojas: linhas,
      tempoMedioAteOAppDias: tempos.length ? Math.round(tempos.reduce((soma, valor) => soma + valor, 0) / tempos.length) : null,
      lojasNoApp: tempos.length,
    };
  }

  pipelineRef(establishmentId) {
    return this.firestore
      .collection('estabelecimentos')
      .doc(establishmentId)
      .collection(PIPELINE_COLLECTION)
      .doc(PIPELINE_DOCUMENT);
  }
}

function normalizePipeline(data = {}, establishmentId = '') {
  const manualChecks = {};
  Object.entries(MANUAL_CHECKS).forEach(([step, definitions]) => {
    manualChecks[step] = {};
    Object.entries(definitions).forEach(([checkId, label]) => {
      manualChecks[step][checkId] = {
        label,
        approved: false,
        ...(data.manualChecks?.[step]?.[checkId] || {}),
      };
    });
  });

  return {
    ...data,
    type: 'pipeline',
    establishmentId: data.establishmentId || establishmentId,
    establishmentName: data.establishmentName || data.establishmentId || establishmentId,
    steps: data.steps || {},
    manualChecks,
    unlockedSteps: Array.isArray(data.unlockedSteps) ? data.unlockedSteps : ['01'],
  };
}

function establishmentIdFromPath(path) {
  return String(path || '').split('/')[1] || '';
}

function timestampMs(value) {
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?._seconds === 'number') return value._seconds * 1000;
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  return Number(value) || 0;
}

const ETAPAS_DA_FICHA = Object.freeze([
  ['01', 'Importação de produtos'],
  ['02', 'Renomeação e descrição'],
  ['03', 'Taggeamento'],
  ['04', 'Categorização'],
  ['05', 'Padronização de imagens'],
  ['06', 'Validação final'],
  ['07', 'Agente de vendas IA'],
]);

function isoDe(valor) {
  const ms = timestampMs(valor) || (typeof valor === 'string' ? Date.parse(valor) : 0);
  return ms ? new Date(ms).toISOString() : null;
}

// Etapa 3 a 10 de uma loja aprovada: a primeira das 7 da Ficha abaixo de 100%; todas feitas, "App nas lojas".
export function etapaDaLoja(pipeline, aprovadoEm = null) {
  const passos = pipeline?.steps || {};
  const indice = ETAPAS_DA_FICHA.findIndex(([passo]) => !(Number(passos[passo]?.pct) >= 100));
  if (indice === -1) {
    return { etapa: 10, etapaNome: 'App nas lojas', comQuem: 'Equipe', desde: isoDe(passos['07']?.lastRunAt) };
  }
  const [passo, nome] = ETAPAS_DA_FICHA[indice];
  const anterior = indice > 0 ? ETAPAS_DA_FICHA[indice - 1][0] : null;
  const checks = pipeline?.manualChecks?.['06'] || {};
  const soFaltaOCliente = passo === '06' && checks.clientApprovalRecorded && !checks.clientApprovalRecorded.approved
    && Object.entries(checks).every(([id, check]) => id === 'clientApprovalRecorded' || check.approved);
  return {
    etapa: indice + 3,
    etapaNome: nome,
    comQuem: soFaltaOCliente ? 'Lojista' : 'Equipe',
    desde: anterior ? isoDe(passos[anterior]?.lastRunAt) : aprovadoEm,
  };
}
