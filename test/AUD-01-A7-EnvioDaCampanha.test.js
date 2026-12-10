import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EnvioDaCampanha, audienciaDoResumo, mensagemDaCampanha } from '../src/application/loja/EnvioDaCampanha.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

// AUD-01 A7: a campanha e enviada pelo Core (cupom pessoal, mensagem no chat e progresso gravado), no
// lugar do laco no navegador. Falha com o codigo de antes: nao havia envio no Core.
function banco() {
  return new FirestoreEmMemoria({
    'estabelecimentos/zg': { name: 'ZG' },
    'estabelecimentos/zg/Campaigns/camp-1': {
      name: 'Volta às aulas', message: 'Saudade de você!', offerValue: '10%', audienceIndex: 1, status: 'active', audienceCount: 0, sentCount: 0,
    },
    'estabelecimentos/zg/ResumoClientes/00': {
      clientes: {
        'u-vip': { userId: 'u-vip', nome: 'Ana VIP', segmento: 'VIP' },
        'u-fiel': { userId: 'u-fiel', nome: 'Bia Fiel', segmento: 'Fiel' },
        'name:sem cadastro': { userId: '', nome: 'Sem cadastro', segmento: 'VIP' },
      },
    },
    'estabelecimentos/zg/ResumoClientes/01': { clientes: { 'u-vip2': { userId: 'u-vip2', nome: 'Caio VIP', segmento: 'VIP' } } },
    // Outra loja: nunca entra.
    'estabelecimentos/outra/ResumoClientes/00': { clientes: { 'u-outra': { userId: 'u-outra', nome: 'Outra', segmento: 'VIP' } } },
    // Chat que ja existe, com o cliente como remetente.
    'Chats/chat-vip': { senderId: 'u-vip', receiverId: 'zg', lastMessage: null },
  });
}

function cupons({ repetidos = 0 } = {}) {
  const criados = [];
  let faltam = repetidos;
  return {
    criados,
    async createCoupon(dados) {
      if (faltam > 0) {
        faltam -= 1;
        throw Object.assign(new Error('Ja existe'), { code: 'coupon_code_already_exists' });
      }
      criados.push(dados);
      return { id: `c${criados.length}` };
    },
  };
}

const modelo = { description: 'Volta às aulas', discount: { kind: 'percentage', value: 10 }, startAt: '2026-12-10T00:00:00.000Z', endAt: null, rules: [], perCustomerLimit: 1, totalUsageLimit: 1 };

test('A7: envia aos VIPs da loja pelo resumo, com cupom pessoal, mensagem no chat e progresso', async () => {
  const db = banco();
  const manageCoupons = cupons({ repetidos: 1 });
  const codigos = ['CAMP111', 'CAMP111', 'CAMP222', 'CAMP333'];
  const envio = new EnvioDaCampanha({ firestore: db, manageCoupons, sortearCodigo: () => codigos.shift() });
  const resultado = await envio.enviar({ lojaId: 'zg', campanhaId: 'camp-1', cupom: modelo, actorUid: 'dono', actorNome: 'Dono' });

  assert.deepEqual(resultado, { audienceCount: 2, sentCount: 2 });
  assert.deepEqual(manageCoupons.criados.map((c) => [c.code, c.targetClientId, c.campaignId, c.establishmentId]), [
    ['CAMP111', 'u-vip', 'camp-1', 'zg'],
    ['CAMP222', 'u-vip2', 'camp-1', 'zg'],
  ]);
  assert.equal(manageCoupons.criados[0].description, 'Volta às aulas');
  const campanha = db.dados('estabelecimentos/zg/Campaigns/camp-1');
  assert.equal(campanha.audienceCount, 2);
  assert.equal(campanha.sentCount, 2);
  assert.equal(campanha.envio.situacao, 'enviada');
  assert.equal(campanha.envio.falhas, 0);
  // Conversa que ja existia recebe a mensagem; a nova e criada pela loja.
  const mensagens = [...db.docs.entries()].filter(([caminho]) => /^Chats\/[^/]+\/Messages\//.test(caminho));
  assert.equal(mensagens.length, 2);
  assert.ok(mensagens.some(([caminho, dados]) => caminho.startsWith('Chats/chat-vip/') && dados.mensage === '🎉 Saudade de você! Use o código CAMP111 (10%) no seu próximo pedido.' && dados.senderId === 'zg'));
  const nova = [...db.docs.entries()].find(([caminho, dados]) => /^Chats\/[^/]+$/.test(caminho) && dados.receiverId === 'u-vip2');
  assert.equal(nova[1].senderId, 'zg');
  assert.equal(nova[1].lastMessage.mensage, '🎉 Saudade de você! Use o código CAMP222 (10%) no seu próximo pedido.');
  assert.equal(db.dados('Chats/chat-vip').lastMessage.mensage, '🎉 Saudade de você! Use o código CAMP111 (10%) no seu próximo pedido.');
  // Nada para o cliente da outra loja nem para o Fiel.
  assert.ok(!manageCoupons.criados.some((c) => ['u-outra', 'u-fiel'].includes(c.targetClientId)));
});

test('A7: a mesma campanha nao e enviada duas vezes; rascunho nao e enviado', async () => {
  const db = banco();
  const envio = new EnvioDaCampanha({ firestore: db, manageCoupons: cupons(), sortearCodigo: () => `CAMP${Math.random()}` });
  await envio.enviar({ lojaId: 'zg', campanhaId: 'camp-1', cupom: modelo });
  await assert.rejects(envio.enviar({ lojaId: 'zg', campanhaId: 'camp-1', cupom: modelo }), (falha) => falha.code === 'campanha_ja_enviada');
  await db.collection('estabelecimentos').doc('zg').collection('Campaigns').doc('rascunho').set({ status: 'draft', audienceIndex: 0 });
  await assert.rejects(envio.enviar({ lojaId: 'zg', campanhaId: 'rascunho', cupom: modelo }), (falha) => falha.code === 'campanha_nao_ativa');
  await assert.rejects(envio.enviar({ lojaId: 'zg', campanhaId: 'nao-existe', cupom: modelo }), (falha) => falha.statusCode === 404);
});

test('A7: cliente que falha conta como falha e os outros seguem; audiencia sem dado e recusada e libera a campanha', async () => {
  const db = banco();
  const manageCoupons = {
    criados: [],
    async createCoupon(dados) {
      if (dados.targetClientId === 'u-vip') throw Object.assign(new Error('Cliente não encontrado nesta loja.'), { code: 'coupon_destinatario_invalido' });
      this.criados.push(dados);
    },
  };
  const envio = new EnvioDaCampanha({ firestore: db, manageCoupons, sortearCodigo: () => 'CAMP500' });
  assert.deepEqual(await envio.enviar({ lojaId: 'zg', campanhaId: 'camp-1', cupom: modelo }), { audienceCount: 2, sentCount: 1 });
  assert.equal(db.dados('estabelecimentos/zg/Campaigns/camp-1').envio.falhas, 1);

  await db.collection('estabelecimentos').doc('zg').collection('Campaigns').doc('busca').set({ status: 'active', audienceIndex: 6 });
  await assert.rejects(envio.enviar({ lojaId: 'zg', campanhaId: 'busca', cupom: modelo }), (falha) => falha.code === 'campanha_audiencia_sem_dado');
  assert.equal(db.dados('estabelecimentos/zg/Campaigns/busca').envio, undefined);
});

test('A7/A8: audiencia so do resumo da loja, pelo segmento dele; "Todos" sao os clientes da loja, ate 200', () => {
  const blocos = [{ clientes: { a: { userId: 'a', segmento: 'Fiel', nome: 'A' }, b: { userId: 'b', segmento: 'Novo' }, c: { userId: '', segmento: 'Fiel' } } }];
  assert.deepEqual(audienciaDoResumo(blocos, 2).map((c) => c.userId), ['a']);
  assert.deepEqual(audienciaDoResumo(blocos, 0).map((c) => c.userId), ['a', 'b']);
  const muitos = [{ clientes: Object.fromEntries(Array.from({ length: 250 }, (_v, i) => [`k${String(i).padStart(3, '0')}`, { userId: `u${i}` }])) }];
  assert.equal(audienciaDoResumo(muitos, 0).length, 200);
  assert.equal(mensagemDaCampanha({ message: 'Oi', offerValue: '' }, 'CAMP1'), '🎉 Oi Use o código CAMP1 no seu próximo pedido.');
});

test('A7: rota POST /api/loja/campanhas/:id/enviar com login, sessao, permissao de cupons e recurso Cupons', () => {
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /'\/api\/loja\/campanhas',\s+createFirebaseAuthMiddleware\(\{ required: true \}\),\s+sessaoWeb,/);
  const rotas = readFileSync(new URL('../src/http/routes/campanhasDaLojaRoutes.js', import.meta.url), 'utf8');
  assert.ok(rotas.includes("router.post('/:campanhaId/enviar', requirePermission('coupons.manage')"));
  assert.ok(rotas.includes("recursosDaLoja.exigir(lojaId, 'cupons')"));
  assert.ok(rotas.includes('const conta = await accountForRequest(request);'));
});
