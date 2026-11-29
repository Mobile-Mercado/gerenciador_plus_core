// Proposta da regra do Storage (cola RP-15, item 3): fotos de cupom fiscal em cuponsFiscais/{uid}/.
// Roda so no emulador do Storage, com projeto demo-* e esta pasta como configuracao:
//
//   npx firebase-tools@15.30.0 emulators:exec --only storage,firestore --project demo-regras \
//     --config regras-propostas/storage/firebase.json "node regras-propostas/storage/testar-no-emulador.mjs"
//
// O firebase-tools 15 pede Java 21. O SDK web vem de ../web_gerenciador_plus/node_modules
// (FIREBASE_WEB_SDK_DIR muda) e o firebase-admin de ../gerenciador_plus_core/node_modules
// (FIREBASE_ADMIN_SDK_DIR muda), que grava como o servidor, sem passar pela regra. O emulador
// do Firestore entra porque a regra de produtosForaDoBanco/ le usersAdmin/{uid} (B57-23, item 3).
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, '../..');
const PROJETO = process.env.GCLOUD_PROJECT || 'demo-regras';
const HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || process.env.STORAGE_EMULATOR_HOST;
if (!HOST) throw new Error('Rode dentro de "firebase emulators:exec --only storage".');
if (!PROJETO.startsWith('demo-')) throw new Error('Use um projeto demo-*: este teste nunca fala com produção.');
const [hostname, porta] = HOST.replace(/^https?:\/\//, '').split(':');

const web = createRequire(path.join(process.env.FIREBASE_WEB_SDK_DIR || path.resolve(raiz, '../web_gerenciador_plus'), 'package.json'));
const { initializeApp, deleteApp } = web('firebase/app');
const { getStorage, connectStorageEmulator, ref, uploadBytes, getMetadata, getBytes, deleteObject } = web('firebase/storage');

const BUCKET = `${PROJETO}.appspot.com`;

// Servidor (Admin SDK): ignora as regras, como o Core.
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Rode com o emulador do Firestore junto (--only storage,firestore).');
const adminSdk = createRequire(path.join(process.env.FIREBASE_ADMIN_SDK_DIR || path.resolve(raiz, '../gerenciador_plus_core'), 'package.json'));
const { initializeApp: iniciarServidor, deleteApp: fecharServidor } = adminSdk('firebase-admin/app');
const { getFirestore: firestoreDoServidor } = adminSdk('firebase-admin/firestore');
const { getStorage: storageDoServidor } = adminSdk('firebase-admin/storage');
const servidor = iniciarServidor({ projectId: PROJETO, storageBucket: BUCKET }, 'servidor');
await firestoreDoServidor(servidor).doc('usersAdmin/uid-admin').set({ isAdmin: true });
await firestoreDoServidor(servidor).doc('usersAdmin/uid-ex-admin').set({ isAdmin: false });
const FOTO_FORA = 'produtosForaDoBanco/loja-1/7891000100103/foto.webp';
await storageDoServidor(servidor).bucket().file(FOTO_FORA).save(Buffer.alloc(1024, 7), { contentType: 'image/webp' });
const TOKENS = {
  cliente: { sub: 'uid-cli', firebase: { sign_in_provider: 'phone' } },
  outro: { sub: 'uid-outro', firebase: { sign_in_provider: 'phone' } },
  lojista: { sub: 'uid-dono1', adminOf: 'loja-1' },
  adminPlataforma: { sub: 'uid-admin', email: 'admin@demo.test' },
  exAdmin: { sub: 'uid-ex-admin', email: 'ex-admin@demo.test' },
  semLogin: null,
};
const apps = new Map();
function storage(quem) {
  if (!apps.has(quem)) {
    const app = initializeApp({ projectId: PROJETO, apiKey: 'demo', storageBucket: BUCKET }, `app-${quem}`);
    const st = getStorage(app);
    connectStorageEmulator(st, hostname, Number(porta), TOKENS[quem] ? { mockUserToken: TOKENS[quem] } : {});
    apps.set(quem, { app, st });
  }
  return apps.get(quem).st;
}
const imagem = (bytes = 1024) => new Uint8Array(bytes).fill(7);
const enviar = (quem, caminho, { bytes = 1024, tipo = 'image/jpeg' } = {}) => uploadBytes(ref(storage(quem), caminho), imagem(bytes), { contentType: tipo });
const ler = (quem, caminho) => getMetadata(ref(storage(quem), caminho));

// [descricao, operacao, permitido]
const CASOS = [
  ['dono envia a foto do cupom (jpeg)', () => enviar('cliente', 'cuponsFiscais/uid-cli/foto-1.jpg'), true],
  ['dono le a propria foto', () => ler('cliente', 'cuponsFiscais/uid-cli/foto-1.jpg'), true],
  ['outro cliente le a foto', () => ler('outro', 'cuponsFiscais/uid-cli/foto-1.jpg'), false],
  ['sem login le a foto (a regra geral nao vale para a pasta)', () => ler('semLogin', 'cuponsFiscais/uid-cli/foto-1.jpg'), false],
  ['lojista le a foto', () => ler('lojista', 'cuponsFiscais/uid-cli/foto-1.jpg'), false],
  ['outro cliente grava na pasta de alguem', () => enviar('outro', 'cuponsFiscais/uid-cli/foto-2.jpg'), false],
  ['dono sobrescreve a foto', () => enviar('cliente', 'cuponsFiscais/uid-cli/foto-1.jpg'), false],
  ['dono envia PDF', () => enviar('cliente', 'cuponsFiscais/uid-cli/nota.pdf', { tipo: 'application/pdf' }), false],
  ['dono envia foto acima de 8 MB', () => enviar('cliente', 'cuponsFiscais/uid-cli/grande.jpg', { bytes: 8 * 1024 * 1024 + 1 }), false],
  ['dono envia png', () => enviar('cliente', 'cuponsFiscais/uid-cli/foto-3.png', { tipo: 'image/png' }), true],
  ['dono grava em subpasta (fora do formato)', () => enviar('cliente', 'cuponsFiscais/uid-cli/sub/foto.jpg'), false],
  ['outro cliente apaga a foto', () => deleteObject(ref(storage('outro'), 'cuponsFiscais/uid-cli/foto-3.png')), false],
  ['dono apaga a foto', () => deleteObject(ref(storage('cliente'), 'cuponsFiscais/uid-cli/foto-3.png')), true],
  // O resto do bucket continua como esta no ar.
  ['loja envia banner (regra geral)', () => enviar('lojista', 'Banners/loja-1/banner.jpg'), true],
  ['sem login le o banner (leitura publica)', () => ler('semLogin', 'Banners/loja-1/banner.jpg'), true],
  ['sem login grava imagem de produto (dossie item 3, fechado)', () => enviar('semLogin', 'Products/p1/images/i1.jpg'), false],
  ['loja grava imagem de produto', () => enviar('lojista', 'Products/p1/images/i1.jpg'), true],
  ['arquivo na raiz do bucket: loja grava', () => enviar('lojista', 'logo.png', { tipo: 'image/png' }), true],
  ['arquivo na raiz do bucket: sem login le', () => ler('semLogin', 'logo.png'), true],
  // produtosForaDoBanco/ (B57-23, item 3): so o servidor grava; so o Admin da plataforma le.
  ['Admin da plataforma le a foto fora do banco', () => ler('adminPlataforma', FOTO_FORA), true],
  ['Admin da plataforma baixa a foto fora do banco', () => getBytes(ref(storage('adminPlataforma'), FOTO_FORA)), true],
  ['conta com usersAdmin.isAdmin false le', () => ler('exAdmin', FOTO_FORA), false],
  ['lojista le a foto fora do banco', () => ler('lojista', FOTO_FORA), false],
  ['cliente le a foto fora do banco', () => ler('cliente', FOTO_FORA), false],
  ['sem login le a foto fora do banco', () => ler('semLogin', FOTO_FORA), false],
  ['Admin da plataforma grava na pasta', () => enviar('adminPlataforma', 'produtosForaDoBanco/loja-1/789/nova.webp', { tipo: 'image/webp' }), false],
  ['Admin da plataforma sobrescreve a foto', () => enviar('adminPlataforma', FOTO_FORA, { tipo: 'image/webp' }), false],
  ['lojista grava na pasta', () => enviar('lojista', 'produtosForaDoBanco/loja-1/789/nova.webp', { tipo: 'image/webp' }), false],
  ['cliente grava na pasta', () => enviar('cliente', 'produtosForaDoBanco/loja-1/789/nova.webp', { tipo: 'image/webp' }), false],
  ['sem login grava na pasta', () => enviar('semLogin', 'produtosForaDoBanco/loja-1/789/nova.webp', { tipo: 'image/webp' }), false],
  ['Admin da plataforma apaga a foto', () => deleteObject(ref(storage('adminPlataforma'), FOTO_FORA)), false],
  ['lojista apaga a foto', () => deleteObject(ref(storage('lojista'), FOTO_FORA)), false],
];

let falhas = 0;
for (const [descricao, operacao, esperado] of CASOS) {
  let permitido = true;
  try {
    await operacao();
  } catch (erro) {
    if (!['storage/unauthorized', 'storage/unauthenticated'].includes(erro.code)) throw erro;
    permitido = false;
  }
  const ok = permitido === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok  ' : 'FORA'} | ${descricao} | ${permitido ? 'permite' : 'NEGA'}`);
}
await Promise.all([...apps.values()].map(({ app }) => deleteApp(app)));
await fecharServidor(servidor);
console.log(`\n${CASOS.length} casos, ${falhas} fora do esperado.`);
process.exitCode = falhas ? 1 : 0;
