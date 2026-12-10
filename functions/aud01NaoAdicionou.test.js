const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { adicionouAoCarrinho, contasDeTesteDosUsuarios, resumirBuscas } = require('./buscasResumo');

// AUD-01 A11 (regra do Thay de 09/12): "Achou e nao adicionou ao carrinho" e a busca com produto
// disponivel em que nenhum produto do resultado foi parar no carrinho do mesmo cliente, na mesma loja,
// ate 2 horas depois (no carrinho, pela hora em que o item entrou, ou num pedido nesse prazo). Pedido
// de teste e conta de teste nao contam. Limite conhecido: o item que entrou e saiu do carrinho conta
// como nao adicionado.
const DIA = '2026-12-09';
const H = 60 * 60 * 1000;
const em = (hora, minuto = 0) => new Date(Date.UTC(2026, 11, 9, hora + 3, minuto));
const busca = (extra = {}) => ({ termo: 'CAFE', clienteId: 'c1', resultados: 3, produtosDisponiveis: ['p1', 'p2'], em: em(10), ...extra });

test('A11: adicionouAoCarrinho olha so os produtos do resultado que entraram em ate 2 horas depois da busca', () => {
  const quando = em(10);
  assert.equal(adicionouAoCarrinho([{ produto: 'p1', em: em(11).getTime() }], quando, ['p1']), true);
  assert.equal(adicionouAoCarrinho([{ produto: 'p1', em: em(12, 1).getTime() }], quando, ['p1']), false, 'depois de 2 horas');
  assert.equal(adicionouAoCarrinho([{ produto: 'p1', em: em(9).getTime() }], quando, ['p1']), false, 'ja estava antes da busca');
  assert.equal(adicionouAoCarrinho([{ produto: 'p9', em: em(10, 5).getTime() }], quando, ['p1']), false, 'outro produto');
});

test('A11: conta a busca com produto disponivel sem carrinho nem pedido; carrinho ou pedido em 2 horas tira', () => {
  const buscas = [
    busca(), // c1: nada no carrinho nem pedido -> nao adicionou
    busca({ clienteId: 'c2' }), // c2: p2 no carrinho 30 min depois -> adicionou
    busca({ clienteId: 'c3' }), // c3: pedido com p1 1 h depois -> comprou
    busca({ clienteId: 'c4', produtosDisponiveis: [] }), // sem produto disponivel: fora
    busca({ clienteId: '' }), // sem cliente: fora
    busca({ clienteId: 'c5' }), // conta de teste: fora
    busca({ clienteId: 'c6' }), // so pedido de teste: nao adicionou
  ];
  const carrinhos = new Map([
    ['c2', [{ produto: 'p2', em: em(10, 30).getTime() }]],
    ['c5', []],
  ]);
  const pedidos = [
    { clientId: 'c3', createdAt: em(11), productsCart: [{ productRef: 'Products/p1' }] },
    { clientId: 'c6', createdAt: em(11), productsCart: [{ productRef: 'Products/p1' }], isTest: true },
  ];
  const resumo = resumirBuscas({ buscas, dia: DIA, pedidos, carrinhos, contasDeTeste: new Set(['c5']) });
  assert.equal(resumo.naoAdicionou, 2);
  const porCliente = Object.fromEntries(resumo.porCliente.map((c) => [c.clienteId, c.naoAdicionou]));
  assert.deepEqual(porCliente, { c1: 1, c2: 0, c3: 0, c4: 0, c5: 0, c6: 1 });
});

test('A11: sem a leitura do carrinho (dia antigo), o numero fica nulo e nao vira zero', () => {
  const resumo = resumirBuscas({ buscas: [busca()], dia: DIA });
  assert.equal(resumo.naoAdicionou, null);
  assert.equal(resumo.porCliente[0].naoAdicionou, null);
});

test('A11: o carrinho do uid e o do documento em Users contam juntos', () => {
  const indiceDeUsuarios = { documentoDe: (uid) => (uid === 'uid-1' ? 'doc-1' : null) };
  const carrinhos = new Map([['doc-1', [{ produto: 'p1', em: em(10, 10).getTime() }]]]);
  const resumo = resumirBuscas({ buscas: [busca({ clienteId: 'uid-1' })], dia: DIA, carrinhos, indiceDeUsuarios });
  assert.equal(resumo.naoAdicionou, 0);
});

test('A11: contas de teste pelo id do documento e pelo uid do login', () => {
  const documentos = [
    { id: 'd1', get: (campo) => ({ isTestAccount: true, userAuthId: 'u1' })[campo] },
    { id: 'd2', get: (campo) => ({ isTestAccount: false, userAuthId: 'u2' })[campo] },
  ];
  assert.deepEqual([...contasDeTesteDosUsuarios(documentos)].sort(), ['d1', 'u1']);
});

test('A11: a linha do topo guarda naoAdicionou e a rotina da noite le o carrinho', () => {
  const fonte = fs.readFileSync(path.join(__dirname, 'buscasResumo.js'), 'utf8');
  assert.ok(fonte.includes('naoAdicionou: resumo.naoAdicionou,'));
  const index = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const inicio = index.indexOf('exports.summarizeProductSearchesNightly');
  const rotina = index.slice(inicio, index.indexOf('\nexports.', inicio + 10));
  assert.ok(rotina.includes("collection('ShoppingCart').where('companyRef', '==', snapshot.ref)"));
  assert.ok(rotina.includes('carregarCarrinhos:'));
  assert.match(rotina, /\n\s+contasDeTeste,\n/);
  assert.ok(rotina.includes("select('userAuthId', 'whitelabelId', 'isTestAccount')"));
});
