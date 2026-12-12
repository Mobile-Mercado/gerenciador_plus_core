import assert from 'node:assert/strict';
import test from 'node:test';
import { ManageImplantationPipelines, etapaDaLoja } from '../src/application/implantacao/ManageImplantationPipelines.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// Implantacao no Admin (mockup B aprovado em 12/12/2026).
const feito = (dia) => ({ pct: 100, status: 'concluido', lastRunAt: `2026-12-0${dia}T12:00:00.000Z` });

test('etapa da loja: primeira das 7 abaixo de 100%, desde a etapa anterior; todas feitas, App nas lojas', () => {
  assert.deepEqual(etapaDaLoja(null, '2026-12-01T00:00:00.000Z'), { etapa: 3, etapaNome: 'Importação de produtos', comQuem: 'Equipe', desde: '2026-12-01T00:00:00.000Z' });
  assert.equal(etapaDaLoja({ steps: { '01': feito(2) } }).desde, '2026-12-02T12:00:00.000Z');
  assert.equal(etapaDaLoja({ steps: { '01': feito(2) } }).etapa, 4);
  assert.equal(etapaDaLoja({ steps: { '01': { pct: 100 } } }).desde, null, 'sem data gravada, sem desde');
  const todas = Object.fromEntries(['01', '02', '03', '04', '05', '06', '07'].map((passo) => [passo, feito(5)]));
  assert.equal(etapaDaLoja({ steps: todas }).etapaNome, 'App nas lojas');
  const quaseValidada = { steps: Object.fromEntries(['01', '02', '03', '04', '05'].map((passo) => [passo, feito(3)])), manualChecks: { '06': { a: { approved: true }, clientApprovalRecorded: { approved: false } } } };
  assert.equal(etapaDaLoja(quaseValidada).comQuem, 'Lojista');
});

test('painel: pedidos abertos, lojas aprovadas e as que ja estao no app fora da lista', async () => {
  const banco = new FirestoreEmMemoria({
    'pedidosDeLoja/p1': { name: 'Mercado Novo', status: 'em_analise', enviadoEm: '2026-12-08T10:00:00.000Z' },
    'pedidosDeLoja/p2': { name: 'Recusado', status: 'recusada' },
    'estabelecimentos/a': { name: 'Loja Aprovada', status: 'aprovada', aprovadoEm: '2026-12-01T00:00:00.000Z', isActive: false },
    'estabelecimentos/b': { name: 'Loja Antiga No Ar', isActive: true },
    'estabelecimentos/c': { name: 'Loja Pronta', status: 'aprovada', aprovadoEm: '2026-11-01T00:00:00.000Z' },
    'estabelecimentos/c/implantacaoGrenciador/pipeline': { type: 'pipeline', appNasLojas: { em: '2026-11-21T00:00:00.000Z' } },
  });
  const painel = await new ManageImplantationPipelines({ firestore: banco }).painelDoAdmin();
  assert.deepEqual(painel.lojas.map((linha) => [linha.nome, linha.etapa, linha.comQuem]), [['Loja Aprovada', 3, 'Equipe'], ['Mercado Novo', 1, 'Equipe']]);
  assert.equal(painel.tempoMedioAteOAppDias, 20);
  assert.equal(painel.lojasNoApp, 1);
});
