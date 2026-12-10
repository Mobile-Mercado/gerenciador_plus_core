import test from 'node:test';
import assert from 'node:assert/strict';
import { AGUARDANDO, LIBERADA, SessoesWeb } from '../src/application/sessoes/SessoesWeb.js';

// Limite de computadores da loja (Thay, 10/12/2026; mockups ADM-ACESSOS-LIMITE e GER-USUARIOS-LIMITE).

const AGORA = new Date('2026-12-10T15:00:00Z');

function repositorioEmMemoria({ limite = null, sessoes = [] } = {}) {
  const guardadas = new Map(sessoes.map((sessao) => [sessao.sessaoId, { ultimoUso: AGORA, ...sessao }]));
  let limiteDaLoja = limite;
  return {
    lojaExiste: async () => true,
    lerLimite: async () => limiteDaLoja,
    gravarLimite: async (_loja, valor) => { limiteDaLoja = valor; },
    ler: async ({ sessaoId }) => guardadas.get(sessaoId) || null,
    criar: async ({ sessaoId, dados }) => { guardadas.set(sessaoId, { sessaoId, ultimoUso: AGORA, ...dados }); },
    atualizar: async ({ sessaoId, campos }) => { guardadas.set(sessaoId, { ...guardadas.get(sessaoId), ...campos }); },
    listarAtivas: async () => [...guardadas.values()].filter((sessao) => !sessao.encerradaEm),
    lerPermissao: async () => ({ variosAparelhos: true }),
    gravarPermissao: async () => {},
    listarPermissoes: async () => [],
    encerrar: async ({ sessaoIds }) => { sessaoIds.forEach((id) => { guardadas.set(id, { ...guardadas.get(id), encerradaEm: AGORA }); }); return sessaoIds.length; },
  };
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const liberada = (n, uid = 'u1') => ({ sessaoId: id(n), uid, liberacao: LIBERADA });

test('loja sem limite: continua como hoje (quem pode ter varios aparelhos entra liberado)', async () => {
  const sessoes = new SessoesWeb({ repositorio: repositorioEmMemoria({ sessoes: [liberada(1), liberada(2)] }), clock: () => AGORA });
  assert.equal(await sessoes.liberacaoDoNovo('loja1', 'u1'), LIBERADA);
  assert.deepEqual(await sessoes.usoDaLoja('loja1'), { limite: null, emUso: 2, cheio: false });
});

test('limite cheio: o navegador novo entra aguardando, mesmo com "Permitir mais de um aparelho"', async () => {
  const sessoes = new SessoesWeb({ repositorio: repositorioEmMemoria({ limite: 2, sessoes: [liberada(1), liberada(2, 'u2')] }), clock: () => AGORA });
  assert.equal(await sessoes.liberacaoDoNovo('loja1', 'u1'), AGUARDANDO);
  assert.equal(await sessoes.liberacaoDoNovo('loja1', 'u3'), AGUARDANDO);
});

test('limite cheio: o "Liberar" do dono e recusado', async () => {
  const repositorio = repositorioEmMemoria({ limite: 2, sessoes: [liberada(1), liberada(2), { sessaoId: id(3), uid: 'u1', liberacao: AGUARDANDO }] });
  const sessoes = new SessoesWeb({ repositorio, clock: () => AGORA });
  await assert.rejects(() => sessoes.liberar({ lojaId: 'loja1', sessaoId: id(3), porUid: 'dono' }), (erro) => erro.code === 'limite_de_computadores' && erro.statusCode === 409);
});

test('desconectar um navegador abre a vaga: o "Liberar" passa', async () => {
  const repositorio = repositorioEmMemoria({ limite: 2, sessoes: [liberada(1), liberada(2), { sessaoId: id(3), uid: 'u1', liberacao: AGUARDANDO }] });
  const sessoes = new SessoesWeb({ repositorio, clock: () => AGORA });
  await sessoes.desligar({ lojaId: 'loja1', sessaoId: id(1), porUid: 'dono', motivo: 'desconectado_pelo_dono' });
  assert.equal((await sessoes.liberar({ lojaId: 'loja1', sessaoId: id(3), porUid: 'dono' })).liberacao, LIBERADA);
  assert.deepEqual(await sessoes.usoDaLoja('loja1'), { limite: 2, emUso: 2, cheio: true });
});

test('limite que baixa nao desliga ninguem; o Admin grava e apaga o limite', async () => {
  const repositorio = repositorioEmMemoria({ sessoes: [liberada(1), liberada(2), liberada(3)] });
  const sessoes = new SessoesWeb({ repositorio, clock: () => AGORA });
  assert.deepEqual(await sessoes.definirLimite({ lojaId: 'loja1', limite: 2 }), { limite: 2, emUso: 3, cheio: true });
  assert.equal((await repositorio.listarAtivas()).filter((sessao) => sessao.liberacao === LIBERADA).length, 3);
  assert.deepEqual(await sessoes.definirLimite({ lojaId: 'loja1', limite: null }), { limite: null, emUso: 3, cheio: false });
  await assert.rejects(() => sessoes.definirLimite({ lojaId: 'loja1', limite: 0 }), (erro) => erro.code === 'limite_invalido');
});
