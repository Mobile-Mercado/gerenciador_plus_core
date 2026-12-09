import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Cola do Thay B57-130 (07/12): Users/{userId}/FavoriteProducts/{productId} (storeId, createdAt) e
// Users/{userId}/ProductRatings/{productId} (storeId, stars de 1 a 5, updatedAt). So o dono le e
// grava; o uid do login e o userAuthId do Users (o id do Users nao e o uid), como no ShoppingCart.
const REGRAS = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('B57-130: as duas colecoes dentro do Users, so com os campos da cola e a hora do servidor', () => {
  const usuarios = REGRAS.indexOf('match /Users/{userId}');
  const favoritos = REGRAS.indexOf('match /FavoriteProducts/{productId}');
  const notas = REGRAS.indexOf('match /ProductRatings/{productId}');
  assert.ok(usuarios > 0 && favoritos > usuarios && notas > favoritos);
  assert.match(REGRAS, /function donoDoUsuario\(\) \{\s*return request\.auth != null &&\s*request\.auth\.uid == get\(\/databases\/\$\(database\)\/documents\/Users\/\$\(userId\)\)\.data\.userAuthId;/);
  const blocoFavoritos = REGRAS.slice(favoritos, notas);
  assert.match(blocoFavoritos, /keys\(\)\.hasOnly\(\['storeId', 'createdAt'\]\)/);
  assert.match(blocoFavoritos, /createdAt == request\.time/);
  const blocoNotas = REGRAS.slice(notas, REGRAS.indexOf('}\n      }', notas) + 10);
  assert.match(blocoNotas, /keys\(\)\.hasOnly\(\['storeId', 'stars', 'updatedAt'\]\)/);
  assert.match(blocoNotas, /stars is int/);
  assert.match(blocoNotas, /stars >= 1 && request\.resource\.data\.stars <= 5/);
  assert.match(blocoNotas, /updatedAt == request\.time/);
  for (const bloco of [blocoFavoritos, blocoNotas]) {
    assert.match(bloco, /storeId is string/);
    assert.match(bloco, /allow read, delete: if donoDoUsuario\(\);/);
    assert.match(bloco, /allow create, update: if donoDoUsuario\(\)/);
  }
});

// No emulador do Firestore (so o de regras): FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test
// test/FavoritosENotasDoCliente.test.js, com `firebase emulators:start --only firestore` rodando.
// Sem a variavel, estes casos ficam de fora. Usa so a API REST do emulador, sem dependencia nova.
const EMULADOR = process.env.FIRESTORE_EMULATOR_HOST;
const PROJETO = 'b57-130-regras';
const BASE = `http://${EMULADOR}/v1/projects/${PROJETO}/databases/(default)/documents`;
const base64 = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
const token = (uid) => `${base64({ alg: 'none', typ: 'JWT' })}.${base64({ sub: uid, user_id: uid, iat: 0, exp: 4102444800, aud: PROJETO, iss: `https://securetoken.google.com/${PROJETO}` })}.`;

async function chamar(caminho, { metodo = 'GET', corpo, uid = null, dono = false } = {}) {
  const autorizacao = dono ? 'Bearer owner' : (uid ? `Bearer ${token(uid)}` : undefined);
  const resposta = await fetch(caminho, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(autorizacao ? { authorization: autorizacao } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return resposta.status;
}

// Grava com a hora do servidor (REQUEST_TIME) no campo de data, como o app faz com serverTimestamp.
function gravar(caminho, campos, campoDaHora, uid) {
  const nome = `projects/${PROJETO}/databases/(default)/documents/${caminho}`;
  const transformacoes = campoDaHora ? [{ fieldPath: campoDaHora, setToServerValue: 'REQUEST_TIME' }] : [];
  return chamar(`${BASE}:commit`, { metodo: 'POST', uid, corpo: { writes: [{ update: { name: nome, fields: campos }, updateTransforms: transformacoes }] } });
}

test('B57-130 no emulador: dono le e grava; outro usuario, sem login, campo a mais, data do aparelho e nota fora de 1 a 5 recusados', { skip: !EMULADOR && 'sem FIRESTORE_EMULATOR_HOST' }, async () => {
  const regras = { rules: { files: [{ name: 'firestore.rules', content: REGRAS }] } };
  assert.equal(await chamar(`http://${EMULADOR}/emulator/v1/projects/${PROJETO}:securityRules`, { metodo: 'PUT', corpo: regras, dono: true }), 200);
  await chamar(`http://${EMULADOR}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { metodo: 'DELETE', dono: true });
  // Users/cliente-1 e do login auth-1; Users/cliente-2 e do auth-2 (o id do Users nao e o uid).
  for (const [id, uid] of [['cliente-1', 'auth-1'], ['cliente-2', 'auth-2']]) {
    assert.equal(await chamar(`${BASE}/Users/${id}`, { metodo: 'PATCH', dono: true, corpo: { fields: { userAuthId: { stringValue: uid } } } }), 200);
  }
  const loja = { storeId: { stringValue: 'loja-1' } };
  const nota = (estrelas) => ({ ...loja, stars: { integerValue: String(estrelas) } });

  // Favoritos.
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-1', loja, 'createdAt', 'auth-1'), 200, 'dono cria');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/FavoriteProducts/prod-1`, { uid: 'auth-1' }), 200, 'dono le');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/FavoriteProducts/prod-1`, { uid: 'auth-2' }), 403, 'outro nao le');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/FavoriteProducts/prod-1`), 403, 'sem login nao le');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', loja, 'createdAt', 'auth-2'), 403, 'outro nao grava');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', loja, 'createdAt', null), 403, 'sem login nao grava');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', { ...loja, preco: { integerValue: '1' } }, 'createdAt', 'auth-1'), 403, 'campo a mais');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', { ...loja, createdAt: { timestampValue: '2026-01-01T00:00:00Z' } }, null, 'auth-1'), 403, 'data do aparelho');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', { storeId: { integerValue: '1' } }, 'createdAt', 'auth-1'), 403, 'storeId nao e texto');
  assert.equal(await gravar('Users/cliente-1/FavoriteProducts/prod-2', {}, 'createdAt', 'auth-1'), 403, 'sem storeId');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/FavoriteProducts/prod-1`, { metodo: 'DELETE', uid: 'auth-2' }), 403, 'outro nao desfavorita');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/FavoriteProducts/prod-1`, { metodo: 'DELETE', uid: 'auth-1' }), 200, 'dono desfavorita');

  // Notas.
  for (const estrelas of [1, 3, 5]) {
    assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', nota(estrelas), 'updatedAt', 'auth-1'), 200, `nota ${estrelas}`);
  }
  for (const estrelas of [0, 6, -1]) {
    assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', nota(estrelas), 'updatedAt', 'auth-1'), 403, `nota ${estrelas}`);
  }
  assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', { ...loja, stars: { doubleValue: 4.5 } }, 'updatedAt', 'auth-1'), 403, 'nota quebrada');
  assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', { ...loja, stars: { stringValue: '5' } }, 'updatedAt', 'auth-1'), 403, 'nota em texto');
  assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', nota(4), null, 'auth-1'), 403, 'sem updatedAt');
  assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', { ...nota(4), comentario: { stringValue: 'x' } }, 'updatedAt', 'auth-1'), 403, 'campo a mais');
  assert.equal(await gravar('Users/cliente-1/ProductRatings/prod-1', nota(4), 'updatedAt', 'auth-2'), 403, 'outro nao grava');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/ProductRatings/prod-1`, { uid: 'auth-2' }), 403, 'outro nao le');
  assert.equal(await chamar(`${BASE}/Users/cliente-1/ProductRatings/prod-1`, { uid: 'auth-1' }), 200, 'dono le');
});
