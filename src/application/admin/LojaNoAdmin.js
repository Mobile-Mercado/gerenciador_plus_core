import { FieldValue } from 'firebase-admin/firestore';
import { AppError } from '../../domain/errors/AppError.js';
import { lojaLiberada } from '../../domain/cadastro/lojaLiberada.js';
import {
  formatarCnpj, somenteDigitos, validarCnpj, validarNomeNoApp,
} from '../../domain/cadastro/validacoes.js';
import { quandoIso } from './PedidosDeLoja.js';
import {
  COLECOES_DO_FORMATO_ANTIGO, PASTA_DOS_PRODUTOS_FORA_DO_BANCO, PRODUTOS_DO_FORMATO_ANTIGO, casoDaExclusao, clienteDoPedido, pagamentoAprovadoPeloSafrapay, pastasDaLojaNoStorage,
  pedidoDeTeste, produtoAntigoParaOBanco, produtoParaOBanco,
} from '../../domain/loja/exclusaoDaLoja.js';

// Estabelecimentos > abrir uma loja (Admin, rodada de 13/10/2026): contas da loja e se cada
// uma entra no Gerenciador Plus, "Corrigir acesso", edicao com previa, ligar no app Mobile
// Supermercados (isActive, sempre manual), excluir so loja vazia, aparencia e agendamento.
const COR = /^#[0-9A-Fa-f]{6}$/;
// Fundo de Ofertas do app desde 14/11 (cola B57-01b, item C6): #F5F5F7, o FUNDO_DE_OFERTAS_PADRAO da
// web. Antes, #FFF4D1.
export const OFFER_COLOR_PADRAO = '#F5F5F7';
// Cor do selo "-N%" do card de produto do app (cola B57-01, item C6). Sem o campo, #1F9D4E, o
// "texto verde" do mockup "Selo de desconto" aprovado pelo Thay em 18/11 (cola B57-01b, item C6).
export const DISCOUNT_BADGE_COLOR_PADRAO = '#1F9D4E';
const CAMPOS_EDITAVEIS = ['name', 'address', 'phone', 'cnpj'];
const CAMPOS_ENDERECO = ['street', 'number', 'complement', 'neighborhood', 'city', 'uf', 'zipCode'];
// Texto aprovado do bloco "Excluir loja" com algum pedido real (cola do Thay B57-20, item 1d).
export const TEXTO_LOJA_COM_PEDIDOS = 'Esta loja tem pedidos: não se exclui. Dá para desligar no app.';
// Copia da loja excluida guardada por 30 dias (cola B57-20, item 2d). Texto da falha aprovado na cola
// do Thay B57-21, item 1; vale tambem para a guarda dos produtos fora do banco (item 6).
const DIAS_DA_COPIA = 30;
const TEXTO_COPIA_FALHOU = 'A cópia da loja não foi guardada, e nada foi apagado. Tente de novo.';

function naoEncontrada() {
  return new AppError('Loja não encontrada.', { statusCode: 404, code: 'loja_nao_encontrada' });
}

function texto(valor, maximo = 120) {
  const limpo = String(valor ?? '').replace(/\s+/g, ' ').trim();
  return limpo ? limpo.slice(0, maximo) : null;
}

export class LojaNoAdmin {
  constructor({
    firestore, auth, accessRepository, imagens = null, serverTimestamp = () => FieldValue.serverTimestamp(),
    bucket = null, agora = () => new Date(),
  }) {
    this.firestore = firestore;
    this.auth = auth;
    this.accessRepository = accessRepository;
    this.imagens = imagens;
    this.serverTimestamp = serverTimestamp;
    // Storage das fotos da loja (cola B57-20, item 2b). Sem bucket, nenhuma foto e lida nem apagada.
    this.bucket = bucket;
    this.agora = agora;
  }

  async loja(lojaId) {
    const loja = await this.firestore.collection('estabelecimentos').doc(String(lojaId || '')).get();
    if (!loja.exists) throw naoEncontrada();
    return loja;
  }

  // ===== Contas da loja =====

  // Dono e so a conta do Users apontado em userReference (13/10/2026). Funcionarios vem de
  // AdminUsers. Quem so tem Users.id = loja, sem a loja apontar para ele, aparece como
  // "sem vinculo". Para cada um, o papel e se a conta entra no Gerenciador Plus nesta loja.
  async contas(lojaId) {
    const loja = await this.loja(lojaId);
    const papeis = new Map();
    const [uidDono, porId, funcionarios] = await Promise.all([
      this.uidDoDono(loja),
      this.firestore.collection('Users').where('id', '==', loja.id).get(),
      loja.ref.collection('AdminUsers').get(),
    ]);
    if (uidDono) papeis.set(uidDono, 'dono');
    funcionarios.docs.forEach((documento) => {
      if (!papeis.has(documento.id)) papeis.set(documento.id, 'funcionario');
    });
    porId.docs.forEach((documento) => {
      const uid = documento.data()?.userAuthId;
      if (uid && !papeis.has(uid)) papeis.set(uid, 'sem_vinculo');
    });
    const contas = await Promise.all([...papeis.entries()].map(([uid, papel]) => this.conta(loja, uid, papel)));
    const ordem = { dono: 0, funcionario: 1, sem_vinculo: 2 };
    return contas.sort((a, b) => (ordem[a.papel] - ordem[b.papel]) || String(a.email).localeCompare(String(b.email)));
  }

  // Conta dona: a do Users apontado em userReference da loja, so quando o caminho do dono do
  // Core (findAccountByUid) chega nesta loja (RP-67, B.2). userReference para o Users de outra
  // loja nao faz do dono daquela loja o dono desta.
  async uidDoDono(loja) {
    const referencia = await this.referenciaDoDono(loja);
    return referencia.estado === 'certo' ? referencia.uid : null;
  }

  // userReference da loja: 'ausente', 'inexistente' (Users que nao existe ou sem userAuthId),
  // 'outra_loja' (o Core acha outra loja para essa conta) ou 'certo'.
  async referenciaDoDono(loja) {
    const referencia = loja.data()?.userReference;
    if (!referencia) return { estado: 'ausente', caminho: null, usuario: null, uid: null };
    if (typeof referencia.get !== 'function') return { estado: 'inexistente', caminho: String(referencia), usuario: null, uid: null };
    const usuario = await referencia.get();
    const uid = usuario.exists ? usuario.data()?.userAuthId || null : null;
    if (!uid) return { estado: 'inexistente', caminho: referencia.path, usuario: usuario.exists ? usuario : null, uid: null };
    const conta = await this.accessRepository.findAccountByUid(uid);
    return { estado: conta?.establishmentId === loja.id ? 'certo' : 'outra_loja', caminho: referencia.path, usuario, uid };
  }

  // "O Users do dono" quando o userReference esta errado (RP-67, B.2): o Users com id = id da
  // loja e userType empresa, como o cadastro antigo gravava (o mesmo Users.id que contas() mostra
  // como "sem vinculo"). Mais de um ou nenhum: nao ha como escolher, e vale a conta nova por
  // e-mail (B.1).
  async usuariosDoDono(loja) {
    const porId = await this.firestore.collection('Users').where('id', '==', loja.id).get();
    return porId.docs.filter((documento) => documento.data()?.userType === 'UserType.empresa' && documento.data()?.userAuthId);
  }

  async registroOuNada(uid) {
    if (!uid) return null;
    try {
      return await this.auth.getUser(uid);
    } catch (error) {
      if (error?.code === 'auth/user-not-found') return null;
      throw error;
    }
  }

  // Claims de dono: adminOf passa a ser a loja; groupId so fica se o grupo existe nesta loja.
  async claimsDeDono(loja, claimsAntigas) {
    const claimsNovas = { ...claimsAntigas, adminOf: loja.id };
    if (claimsNovas.groupId) {
      const grupo = await loja.ref.collection('PermissionGroups').doc(String(claimsNovas.groupId)).get();
      if (!grupo.exists) delete claimsNovas.groupId;
    }
    return claimsNovas;
  }

  async conta(loja, uid, papel) {
    let registro = null;
    try {
      registro = await this.auth.getUser(uid);
    } catch (error) {
      if (error?.code !== 'auth/user-not-found') throw error;
    }
    const claims = registro?.customClaims || {};
    const base = { uid, papel, email: registro?.email || null, claims };
    if (!registro) return { ...base, entra: false, motivo: 'A conta não existe mais no login.' };
    if (registro.disabled) return { ...base, entra: false, motivo: 'A conta está desativada no login.' };
    if (papel === 'sem_vinculo') {
      return { ...base, entra: false, motivo: 'O Users desta conta aponta para a loja, mas a loja não aponta para ele (userReference).' };
    }
    let resolvida = null;
    try {
      resolvida = await this.accessRepository.findAccountByClaims({ uid, adminOf: claims.adminOf, groupId: claims.groupId });
    } catch (error) {
      if (error?.code === 'admin_user_disabled') return { ...base, entra: false, motivo: 'O funcionário está desativado nesta loja.' };
      throw error;
    }
    if (!resolvida) return { ...base, entra: false, motivo: 'A conta não tem documento em Users nem acesso de funcionário.' };
    if (resolvida.establishmentId !== loja.id) {
      const outra = resolvida.hasEstablishment ? `a loja ${resolvida.establishmentId}` : `uma loja que não existe (${resolvida.establishmentId})`;
      return {
        ...base,
        entra: false,
        motivo: claims.adminOf && claims.adminOf !== loja.id
          ? `A claim adminOf aponta para ${outra}.`
          : `O painel acha ${outra} para esta conta.`,
      };
    }
    if (!lojaLiberada(resolvida.establishmentDocument)) {
      return { ...base, entra: false, motivo: 'A loja ainda não foi aprovada (pedido de loja).' };
    }
    return { ...base, entra: true, motivo: null };
  }

  // Corrigir acesso: a claim adminOf passa a ser a loja. groupId so fica se o grupo existe
  // nesta loja; sem ele, o dono entra com acesso total (no painel e no app gerenciador).
  // So para a conta dona (A9): funcionario perderia o groupId e ficaria sem permissao.
  async previaDoAcesso(lojaId, uid) {
    const loja = await this.loja(lojaId);
    if (!uid || uid !== await this.uidDoDono(loja)) {
      throw new AppError('Corrigir acesso é só para a conta dona da loja.', { statusCode: 403, code: 'acesso_so_do_dono' });
    }
    // Conta apagada no login: nao ha claim para trocar; o caminho e a conta nova (B.1).
    const registro = await this.registroOuNada(uid);
    if (!registro) {
      throw new AppError('A conta não existe mais no login.', { statusCode: 409, code: 'conta_do_dono_apagada' });
    }
    const claimsAntigas = { ...(registro.customClaims || {}) };
    const claimsNovas = await this.claimsDeDono(loja, claimsAntigas);
    const antes = await this.conta(loja, uid, 'dono');
    return { uid, email: registro.email || null, claimsAntigas, claimsNovas, entraHoje: antes.entra, motivoHoje: antes.motivo };
  }

  async corrigirAcesso(lojaId, uid) {
    const previa = await this.previaDoAcesso(lojaId, uid);
    await this.auth.setCustomUserClaims(uid, previa.claimsNovas);
    const loja = await this.loja(lojaId);
    const depois = await this.conta(loja, uid, 'dono');
    return { ...previa, entraDepois: depois.entra, motivoDepois: depois.motivo };
  }

  // ===== Dono da loja (RP-67, B.1 e B.2) =====

  // O que a tela do Admin precisa para escolher o caminho: userReference certo com a conta no
  // login (nada aqui; "Corrigir acesso" cuida da claim), userReference errado com um unico Users
  // do dono (B.2, pela conta candidata) ou conta nova por e-mail (B.1: conta apagada, ou
  // userReference errado sem um unico Users do dono).
  async situacaoDoDono(lojaId) {
    const loja = await this.loja(lojaId);
    const referencia = await this.referenciaDoDono(loja);
    if (referencia.estado === 'certo') {
      const apagada = !(await this.registroOuNada(referencia.uid));
      return { lojaId: loja.id, userReference: 'certo', contaApagada: apagada, candidatoUid: null, pedeEmail: apagada };
    }
    const candidato = await this.candidatoADono(loja, referencia);
    return {
      lojaId: loja.id, userReference: referencia.estado, contaApagada: false, candidatoUid: candidato?.data()?.userAuthId || null, pedeEmail: !candidato,
    };
  }

  async candidatoADono(loja, referencia) {
    const candidatos = await this.usuariosDoDono(loja);
    return candidatos.length === 1 && candidatos[0].ref.path !== referencia.caminho ? candidatos[0] : null;
  }

  // Previa do dono: sem e-mail, B.2 (userReference para o Users do dono, sem mexer em claim);
  // com e-mail, B.1 (conta nova: userReference para o Users dela e a claim adminOf da loja,
  // mantendo as outras claims). Nada do dono antigo e apagado.
  async previaDoDono(lojaId, { email } = {}) {
    const loja = await this.loja(lojaId);
    const referencia = await this.referenciaDoDono(loja);
    const contaNova = email !== undefined;
    let uid;
    let userId;
    let registro;
    if (contaNova) {
      registro = await this.contaPeloEmail(email);
      // Mesmo Users que o caminho do dono do Core usa para esta conta.
      const conta = await this.accessRepository.findAccountByUid(registro.uid);
      if (!conta?.userId) {
        throw new AppError('A conta não tem documento em Users nem acesso de funcionário.', { statusCode: 409, code: 'conta_sem_users' });
      }
      // Conta que ja e dona de outra loja: trocar a claim dela tiraria o acesso la.
      if (conta.hasEstablishment && conta.establishmentId !== loja.id) {
        throw new AppError(`O painel acha a loja ${conta.establishmentId} para esta conta.`, { statusCode: 409, code: 'conta_dona_de_outra_loja' });
      }
      ({ uid } = registro);
      ({ userId } = conta);
    } else {
      if (referencia.estado === 'certo') {
        return {
          lojaId: loja.id, tipo: 'userReference', uid: referencia.uid, uidAntigo: referencia.uid, userReferenceAntes: referencia.caminho, userReferenceDepois: referencia.caminho, diferencas: [],
        };
      }
      const candidato = await this.candidatoADono(loja, referencia);
      if (!candidato) throw new AppError('Nenhuma conta ligada a esta loja.', { statusCode: 409, code: 'dono_sem_users_da_loja' });
      uid = candidato.data().userAuthId;
      userId = candidato.id;
      registro = await this.registroOuNada(uid);
    }
    const userReferenceDepois = this.firestore.collection('Users').doc(userId).path;
    const diferencas = [];
    if (referencia.uid !== uid) {
      diferencas.push({ campo: 'dono', antes: await this.rotuloDaConta(referencia.uid, referencia.usuario), depois: { uid, email: registro?.email || null } });
    }
    if (referencia.caminho !== userReferenceDepois) diferencas.push({ campo: 'userReference', antes: referencia.caminho, depois: userReferenceDepois });
    const resultado = {
      lojaId: loja.id, tipo: contaNova ? 'contaNova' : 'userReference', uid, uidAntigo: referencia.uid, userReferenceAntes: referencia.caminho, userReferenceDepois,
    };
    if (contaNova) {
      resultado.claimsAntigas = { ...(registro.customClaims || {}) };
      resultado.claimsNovas = await this.claimsDeDono(loja, resultado.claimsAntigas);
      if (resultado.claimsAntigas.adminOf !== loja.id) diferencas.push({ campo: 'adminOf', antes: resultado.claimsAntigas.adminOf ?? null, depois: loja.id });
    }
    return { ...resultado, diferencas };
  }

  async contaPeloEmail(email) {
    try {
      return await this.auth.getUserByEmail(String(email || '').trim());
    } catch (error) {
      if (['auth/user-not-found', 'auth/invalid-email', 'auth/argument-error'].includes(error?.code)) {
        throw new AppError('Nenhuma conta com este e-mail.', { statusCode: 404, code: 'conta_nao_encontrada' });
      }
      throw error;
    }
  }

  async rotuloDaConta(uid, usuario) {
    if (!uid) return null;
    const registro = await this.registroOuNada(uid);
    return { uid, email: registro?.email || usuario?.data()?.email || null };
  }

  // Salvar: claim primeiro (so na conta nova); se a gravacao do userReference falhar, a claim
  // antiga volta.
  async ligarDono(lojaId, entrada = {}) {
    const previa = await this.previaDoDono(lojaId, entrada);
    const loja = await this.loja(lojaId);
    const mudaClaim = Boolean(previa.claimsNovas) && JSON.stringify(previa.claimsNovas) !== JSON.stringify(previa.claimsAntigas);
    const mudaReferencia = previa.userReferenceDepois !== previa.userReferenceAntes;
    if (mudaClaim) await this.auth.setCustomUserClaims(previa.uid, previa.claimsNovas);
    try {
      if (mudaReferencia) {
        const userId = previa.userReferenceDepois.split('/').pop();
        await loja.ref.update({ userReference: this.firestore.collection('Users').doc(userId), updatedAt: this.serverTimestamp() });
      }
    } catch (error) {
      if (mudaClaim) await this.auth.setCustomUserClaims(previa.uid, previa.claimsAntigas);
      throw error;
    }
    const depois = await this.conta(await this.loja(lojaId), previa.uid, 'dono');
    return { ...previa, entraDepois: depois.entra, motivoDepois: depois.motivo };
  }

  // ===== Edicao com previa =====

  normalizarEdicao(entrada = {}) {
    const mudancas = {};
    if (entrada.name !== undefined) mudancas.name = validarNomeNoApp(entrada.name);
    if (entrada.phone !== undefined) {
      // Telefone da loja: fixo (10 digitos) ou celular (11), com DDD.
      const telefone = somenteDigitos(entrada.phone);
      if (telefone.length < 10 || telefone.length > 11) {
        throw new AppError('Telefone inválido. Use o DDD e o número.', { statusCode: 400, code: 'loja_telefone_invalido' });
      }
      mudancas.phone = telefone;
    }
    if (entrada.cnpj !== undefined) mudancas.cnpj = validarCnpj(entrada.cnpj);
    if (entrada.address !== undefined) {
      mudancas.address = Object.fromEntries(CAMPOS_ENDERECO.map((campo) => [campo, texto(entrada.address?.[campo])]));
      if (mudancas.address.uf) mudancas.address.uf = mudancas.address.uf.toUpperCase().slice(0, 2);
    }
    return mudancas;
  }

  async previaDaEdicao(lojaId, entrada) {
    const loja = await this.loja(lojaId);
    const atual = loja.data() || {};
    const mudancas = this.normalizarEdicao(entrada);
    const diferencas = CAMPOS_EDITAVEIS.filter((campo) => mudancas[campo] !== undefined)
      .map((campo) => {
        const antes = campo === 'address'
          ? Object.fromEntries(CAMPOS_ENDERECO.map((parte) => [parte, atual.address?.[parte] ?? (parte === 'uf' ? atual.address?.state : null) ?? null]))
          : (campo === 'cnpj' ? atual.cnpj || String(atual.cpfOrCnpj || '').replace(/\D/g, '') || null : atual[campo] ?? null);
        return { campo, antes, depois: mudancas[campo] };
      })
      .filter(({ antes, depois }) => JSON.stringify(antes) !== JSON.stringify(depois));
    if (mudancas.cnpj && diferencas.some(({ campo }) => campo === 'cnpj')) await this.assertCnpjDeOutraLoja(loja.id, mudancas.cnpj);
    return { lojaId: loja.id, diferencas };
  }

  async assertCnpjDeOutraLoja(lojaId, cnpj) {
    const lojas = this.firestore.collection('estabelecimentos');
    const consultas = await Promise.all([
      lojas.where('cnpj', '==', cnpj).limit(5).get(),
      lojas.where('cpfOrCnpj', '==', formatarCnpj(cnpj)).limit(5).get(),
    ]);
    if (consultas.some((resultado) => resultado.docs.some((documento) => documento.id !== lojaId))) {
      throw new AppError('Este CNPJ já está em outra loja.', { statusCode: 409, code: 'loja_cnpj_em_uso' });
    }
  }

  async editar(lojaId, entrada) {
    const { diferencas } = await this.previaDaEdicao(lojaId, entrada);
    if (!diferencas.length) return { lojaId, diferencas };
    const atualizacao = { updatedAt: this.serverTimestamp() };
    diferencas.forEach(({ campo, depois }) => {
      if (campo === 'address') {
        Object.entries(depois).forEach(([parte, valor]) => { atualizacao[`address.${parte}`] = valor; });
        atualizacao['address.state'] = depois.uf;
        atualizacao['address.fullAddress'] = [
          [depois.street, depois.number].filter(Boolean).join(', '), depois.neighborhood, [depois.city, depois.uf].filter(Boolean).join(' - '),
        ].filter(Boolean).join(', ') || null;
        atualizacao['address.updateAt'] = this.serverTimestamp();
      } else if (campo === 'cnpj') {
        atualizacao.cnpj = depois;
        atualizacao.cpfOrCnpj = formatarCnpj(depois);
      } else {
        atualizacao[campo] = depois;
      }
    });
    await this.firestore.collection('estabelecimentos').doc(lojaId).update(atualizacao);
    return { lojaId, diferencas };
  }

  // Ligar no app Mobile Supermercados: so pelo botao do Admin.
  async ativarNoApp(lojaId, ativa) {
    const loja = await this.loja(lojaId);
    await loja.ref.update({ isActive: ativa === true, updatedAt: this.serverTimestamp() });
    return { lojaId: loja.id, ativa: ativa === true, antes: loja.data()?.isActive !== false };
  }

  // ===== Excluir (cola do Thay B57-20): loja sem pedidos, ou so com pedidos de teste sem pagamento
  // aprovado pelo SafraPay, sai de vez com os produtos. Com algum pedido real, so desligar no app. =====

  // Pedidos da loja (companyReference), todos: cancelados e de teste contam. Le de 300 em 300 e, com
  // pararNoReal, para no primeiro pedido real ou com pagamento aprovado, que ja decide o caso.
  async pedidosDaLoja(loja, { pararNoReal = true } = {}) {
    const consulta = this.firestore.collection('PurchaseRequests').where('companyReference', '==', loja.ref).orderBy('__name__');
    const contasDeTeste = new Map();
    const contaDeTeste = async (clienteId) => {
      if (!clienteId) return false;
      if (!contasDeTeste.has(clienteId)) {
        const cliente = await this.firestore.collection('Users').doc(clienteId).get();
        contasDeTeste.set(clienteId, cliente.exists && cliente.data()?.isTestAccount === true);
      }
      return contasDeTeste.get(clienteId);
    };
    const resultado = { deTeste: [], reais: 0, aprovados: 0, parouNoReal: false };
    let ultimo = null;
    for (;;) {
      const pagina = await (ultimo ? consulta.startAfter(ultimo) : consulta).limit(300).get();
      for (const documento of pagina.docs) {
        const dados = documento.data() || {};
        const teste = pedidoDeTeste(dados) || await contaDeTeste(clienteDoPedido(dados));
        const aprovado = pagamentoAprovadoPeloSafrapay(dados);
        if (aprovado) resultado.aprovados += 1;
        if (teste) resultado.deTeste.push(documento.ref);
        else resultado.reais += 1;
        if (pararNoReal && (aprovado || !teste)) {
          resultado.parouNoReal = true;
          return resultado;
        }
      }
      if (pagina.docs.length < 300) return resultado;
      ultimo = pagina.docs.at(-1);
    }
  }

  async previaDaExclusao(lojaId) {
    const loja = await this.loja(lojaId);
    const [produtos, pedidos, subcolecoes] = await Promise.all([
      loja.ref.collection('Products').count().get(),
      this.firestore.collection('PurchaseRequests').where('companyReference', '==', loja.ref).count().get(),
      typeof loja.ref.listCollections === 'function' ? loja.ref.listCollections() : [],
    ]);
    const contagens = await Promise.all(subcolecoes.map(async (colecao) => ({
      colecao: colecao.id,
      documentos: Number((await colecao.count().get()).data()?.count) || 0,
    })));
    // B57-25, itens 3a e 3e: o formato antigo da loja entra na contagem; o que nao sai so e contado.
    const [formatoAntigo, naoSaem] = await Promise.all([this.contagemDoFormatoAntigo(loja), this.contagemDoQueNaoSai(loja)]);
    const totalProdutos = (Number(produtos.data()?.count) || 0)
      + PRODUTOS_DO_FORMATO_ANTIGO.reduce((soma, colecao) => soma + formatoAntigo[colecao], 0);
    const contados = Number(pedidos.data()?.count) || 0;
    const lidos = contados > 0 ? await this.pedidosDaLoja(loja) : null;
    // Contagem e leitura sao duas consultas: vale a que achou mais pedidos.
    const totalPedidos = lidos && !lidos.parouNoReal ? Math.max(contados, lidos.deTeste.length + lidos.reais) : contados;
    const caso = lidos?.parouNoReal ? 'com_pedidos' : casoDaExclusao({
      pedidos: totalPedidos, deTeste: lidos ? lidos.deTeste.length : 0, aprovados: lidos ? lidos.aprovados : 0,
    });
    const sai = [{ colecao: '(documento da loja)', documentos: 1 }, ...contagens];
    if (caso === 'so_teste') sai.push({ colecao: 'PurchaseRequests (pedidos de teste)', documentos: lidos.deTeste.length });
    Object.entries(formatoAntigo).filter(([, quantos]) => quantos > 0)
      .forEach(([colecao, quantos]) => sai.push({ colecao: `${colecao} (formato antigo)`, documentos: quantos }));
    return {
      lojaId: loja.id,
      nome: loja.data()?.name || loja.data()?.nomeEstabelecimento || loja.id,
      produtos: totalProdutos,
      pedidos: totalPedidos,
      pedidosDeTeste: lidos?.parouNoReal ? null : (lidos?.deTeste.length || 0),
      caso,
      podeExcluir: caso !== 'com_pedidos',
      sai,
      formatoAntigo,
      naoSaem,
    };
  }

  // ===== Formato antigo (cola do Thay B57-25, item 3) =====

  // Consultas de cada colecao do formato antigo que acham os documentos desta loja (e so dela): o id
  // da loja no campo; companyReference igual a referencia da loja ou ao caminho em texto.
  consultasDoFormatoAntigo(loja, { colecao, campo, referencia }) {
    const colecaoRef = this.firestore.collection(colecao);
    if (!referencia) return [colecaoRef.where(campo, '==', loja.id)];
    return [loja.ref, `estabelecimentos/${loja.id}`, `/estabelecimentos/${loja.id}`].map((valor) => colecaoRef.where(campo, '==', valor));
  }

  async contagemDoFormatoAntigo(loja) {
    const contagem = {};
    await Promise.all(COLECOES_DO_FORMATO_ANTIGO.map(async (definicao) => {
      const totais = await Promise.all(this.consultasDoFormatoAntigo(loja, definicao)
        .map(async (consulta) => Number((await consulta.count().get()).data()?.count) || 0));
      let total = totais.reduce((soma, valor) => soma + valor, 0);
      if (definicao.peloId) {
        const documento = await this.firestore.collection(definicao.colecao).doc(loja.id).get();
        // O documento com o id da loja que tambem tem o campo ja entrou pela consulta.
        if (documento.exists && documento.data()?.[definicao.campo] !== loja.id) total += 1;
      }
      contagem[definicao.colecao] = total;
    }));
    return Object.fromEntries(COLECOES_DO_FORMATO_ANTIGO.map(({ colecao }) => [colecao, contagem[colecao]]));
  }

  // Documentos do formato antigo desta loja, sem repetir: { colecao, snapshot }.
  async documentosDoFormatoAntigo(loja) {
    const porCaminho = new Map();
    for (const definicao of COLECOES_DO_FORMATO_ANTIGO) {
      for (const consulta of this.consultasDoFormatoAntigo(loja, definicao)) {
        (await consulta.get()).docs.forEach((documento) => porCaminho.set(documento.ref.path, { colecao: definicao.colecao, snapshot: documento }));
      }
      if (definicao.peloId) {
        const documento = await this.firestore.collection(definicao.colecao).doc(loja.id).get();
        if (documento.exists) porCaminho.set(documento.ref.path, { colecao: definicao.colecao, snapshot: documento });
      }
    }
    return [...porCaminho.values()];
  }

  // 3e: fora da exclusao, so contados: AgenteVendas (estabelecimentoId; a colecao tambem guarda, por
  // cliente, conversas com outras lojas), PurchaseReviews (companyId), Coupons (establishmentIds: um
  // cupom pode valer em varias lojas) e usersEstabelecimento (o documento que a loja aponta em
  // userEstabelecimento, como o admin antigo grava).
  async contagemDoQueNaoSai(loja) {
    const contar = async (consulta) => Number((await consulta.count().get()).data()?.count) || 0;
    const usuarioId = typeof loja.data()?.userEstabelecimento === 'string' ? loja.data().userEstabelecimento.trim() : '';
    const [agente, avaliacoes, cupons, usuario] = await Promise.all([
      contar(this.firestore.collection('AgenteVendas').where('estabelecimentoId', '==', loja.id)),
      contar(this.firestore.collection('PurchaseReviews').where('companyId', '==', loja.id)),
      contar(this.firestore.collection('Coupons').where('establishmentIds', 'array-contains', loja.id)),
      usuarioId && !usuarioId.includes('/') ? this.firestore.collection('usersEstabelecimento').doc(usuarioId).get() : null,
    ]);
    return {
      AgenteVendas: agente, PurchaseReviews: avaliacoes, Coupons: cupons, usersEstabelecimento: usuario?.exists ? 1 : 0,
    };
  }

  async excluir(lojaId, confirmacaoNome, ator = {}) {
    const previa = await this.previaDaExclusao(lojaId);
    if (!previa.podeExcluir) {
      throw new AppError(TEXTO_LOJA_COM_PEDIDOS, { statusCode: 409, code: 'loja_com_pedidos' });
    }
    if (String(confirmacaoNome || '').trim() !== String(previa.nome).trim()) {
      throw new AppError('Digite o nome da loja exatamente como aparece para confirmar.', { statusCode: 400, code: 'loja_confirmacao_nome' });
    }
    const loja = await this.loja(lojaId);
    // De novo, agora lendo todos os pedidos (2a), mesmo com a contagem em 0 (pedido que acabou de
    // chegar): os de teste saem junto no caso 1b.
    const pedidos = await this.pedidosDaLoja(loja, { pararNoReal: false });
    if (pedidos.reais > 0 || pedidos.aprovados > 0) {
      throw new AppError(TEXTO_LOJA_COM_PEDIDOS, { statusCode: 409, code: 'loja_com_pedidos' });
    }

    // So leitura ate a copia: tudo abaixo da loja, os pedidos de teste dela, as fotos e as contas.
    const documentos = await this.documentosAbaixo(loja.ref);
    for (const pedido of pedidos.deTeste) documentos.push(...await this.documentosAbaixo(pedido));
    // B57-25, item 3b: o formato antigo da loja, com as subcolecoes (chat/{id}/mensagens...).
    const antigos = await this.documentosDoFormatoAntigo(loja);
    const antigosComSubcolecao = new Set();
    for (let inicio = 0; inicio < antigos.length; inicio += 50) {
      const partes = await Promise.all(antigos.slice(inicio, inicio + 50).map(({ snapshot }) => this.documentosAbaixo(snapshot.ref)));
      partes.forEach((parte, indice) => {
        documentos.push(...parte);
        if (parte.length > 1) antigosComSubcolecao.add(antigos[inicio + indice].snapshot.ref.path);
      });
    }
    const fotos = await this.fotosDaLoja(loja.id);
    const plano = await this.contasDaExclusao(loja);
    const ligacoes = await this.ligacoesDaLoja(loja);

    // 2d: a copia completa fica guardada antes de apagar; se ela falha, nada e apagado.
    const copia = await this.guardarCopia({
      loja, previa, documentos, fotos, ator,
    });
    // B57-21, item 6: depois da copia e antes de apagar, os produtos fora do banco; se falha, nada e
    // apagado.
    let produtosForaDoBanco;
    try {
      produtosForaDoBanco = await this.guardarProdutosForaDoBanco({
        loja, nome: previa.nome, documentos, antigos, copiaId: copia.id,
      });
    } catch (error) {
      await copia.set({ situacao: 'falhou' }, { merge: true }).catch(() => {});
      throw new AppError(TEXTO_COPIA_FALHOU, { statusCode: 503, code: 'loja_copia_falhou', cause: error });
    }

    for (const pedido of pedidos.deTeste) await this.firestore.recursiveDelete(pedido);
    await this.firestore.recursiveDelete(loja.ref);
    // B57-25, item 3d: o formato antigo, depois da copia, em lotes; com subcolecao, recursiveDelete.
    const semSubcolecao = [];
    for (const { snapshot } of antigos) {
      if (antigosComSubcolecao.has(snapshot.ref.path)) await this.firestore.recursiveDelete(snapshot.ref);
      else semSubcolecao.push(snapshot.ref);
    }
    for (let inicio = 0; inicio < semSubcolecao.length; inicio += 400) {
      const lote = this.firestore.batch();
      semSubcolecao.slice(inicio, inicio + 400).forEach((ref) => lote.delete(ref));
      await lote.commit();
    }
    const fotosComFalha = [];
    for (const foto of fotos) {
      try {
        await foto.arquivo.delete();
      } catch (error) {
        fotosComFalha.push(foto.caminho);
      }
    }
    const contas = await this.aplicarContas(loja, plano);
    const ligacoesApagadas = await this.apagarLigacoes(ligacoes);
    await this.marcarLojaExcluidaNoDono(loja, previa.nome);
    const sai = this.oQueSai(loja, documentos, fotos);
    await copia.update({
      situacao: 'excluida', excluidaEm: this.agora(), sai, contas, fotosComFalha, ligacoes: ligacoesApagadas, produtosForaDoBanco, naoSaem: previa.naoSaem,
    });
    return {
      ...previa, excluida: true, documento: loja.data(), copiaId: copia.id, sai, fotos: fotos.length, fotosComFalha, contas, ligacoes: ligacoesApagadas, produtosForaDoBanco,
    };
  }

  // Cola do Thay B57-21, item 6: os produtos da loja (Products, primeiro nivel) com codigo de barras
  // valido e nome que nao estao no banco principal (produtosMobile, campo codbar) ficam em
  // produtosForaDoBanco/{loja}_{codigo}, com nome, codigo, marca, unidade, categoria, subcategoria, a
  // foto copiada para produtosForaDoBanco/{loja}/{codigo}/ no Storage e a loja de origem. Preco e
  // estoque nao vao. Foto que nao esta no Storage: o produto vai sem foto. Outra falha: a guarda para.
  async guardarProdutosForaDoBanco({
    loja, nome, documentos, antigos = [], copiaId,
  }) {
    const prefixo = `${loja.ref.path}/Products/`;
    const porCodigo = new Map();
    documentos.forEach(({ caminho, dados }) => {
      if (!caminho.startsWith(prefixo) || caminho.slice(prefixo.length).includes('/')) return;
      const produto = produtoParaOBanco(dados);
      if (produto && !porCodigo.has(produto.codigo)) porCodigo.set(produto.codigo, produto);
    });
    // B57-25, item 3c: os produtos do formato antigo (produtos e produtosInconsistentes), com a mesma
    // regra; o produto do formato novo com o mesmo codigo vale primeiro.
    const categoriasAntigas = new Map(antigos.filter(({ colecao }) => colecao === 'categoriasProdutosEstabelecimentos')
      .map(({ snapshot }) => [snapshot.id, snapshot.data() || {}]));
    antigos.filter(({ colecao }) => PRODUTOS_DO_FORMATO_ANTIGO.includes(colecao)).forEach(({ snapshot }) => {
      const produto = produtoAntigoParaOBanco(snapshot.data() || {}, categoriasAntigas);
      if (produto && !porCodigo.has(produto.codigo)) porCodigo.set(produto.codigo, produto);
    });
    const candidatos = [...porCodigo.values()];
    const foraDoBanco = [];
    for (let inicio = 0; inicio < candidatos.length; inicio += 20) {
      const pagina = candidatos.slice(inicio, inicio + 20);
      const noBanco = await Promise.all(pagina.map(async (produto) => !(await this.firestore.collection('produtosMobile').where('codbar', '==', produto.codigo).limit(1).get()).empty));
      pagina.forEach((produto, indice) => { if (!noBanco[indice]) foraDoBanco.push(produto); });
    }
    const agora = this.agora();
    const itens = [];
    for (const { fotoDeOrigem, ...produto } of foraDoBanco) {
      let foto = null;
      if (fotoDeOrigem && this.bucket) {
        const destino = `${PASTA_DOS_PRODUTOS_FORA_DO_BANCO}/${loja.id}/${produto.codigo}/${fotoDeOrigem.split('/').pop()}`;
        try {
          await this.bucket.file(fotoDeOrigem).copy(destino);
          foto = { caminho: destino, origem: fotoDeOrigem };
        } catch (error) {
          if (error?.code !== 404) throw error;
        }
      }
      itens.push({
        ref: this.firestore.collection(PASTA_DOS_PRODUTOS_FORA_DO_BANCO).doc(`${loja.id}_${produto.codigo}`),
        dados: {
          ...produto, foto, lojaDeOrigem: { id: loja.id, nome }, copiaId, guardadoEm: agora,
        },
      });
    }
    for (let inicio = 0; inicio < itens.length; inicio += 100) {
      const lote = this.firestore.batch();
      itens.slice(inicio, inicio + 100).forEach(({ ref, dados }) => lote.set(ref, dados));
      await lote.commit();
    }
    return itens.length;
  }

  // Cola do Thay B57-21, item 3: o que liga uma conta a esta loja fora dela, para apagar depois da
  // exclusao (a claim adminOf sai em aplicarContas). So leitura aqui.
  //   - Users com id = esta loja (o dono do cadastro antigo, e quem mais tiver o id dela): o id passa
  //     a ser a outra loja que aponta para esse Users (userReference), se houver; senao, o id do
  //     proprio documento, como o cadastro pelo servidor grava a conta sem loja (Users/{uid}.id = uid).
  //   - pedidosDeLoja aprovado com lojaId = esta loja: o lojaId fica null.
  async ligacoesDaLoja(loja) {
    const usuarios = new Map();
    const referencia = loja.data()?.userReference;
    if (referencia && typeof referencia.get === 'function') {
      const dono = await referencia.get();
      if (dono.exists && dono.data()?.id === loja.id) usuarios.set(dono.ref.path, dono);
    }
    (await this.firestore.collection('Users').where('id', '==', loja.id).get()).docs
      .forEach((usuario) => usuarios.set(usuario.ref.path, usuario));
    const planoDosUsuarios = [];
    for (const usuario of usuarios.values()) {
      const outras = await this.firestore.collection('estabelecimentos').where('userReference', '==', usuario.ref).limit(2).get();
      const outra = outras.docs.find((documento) => documento.id !== loja.id);
      planoDosUsuarios.push({ ref: usuario.ref, antes: loja.id, depois: outra ? outra.id : usuario.id });
    }
    const pedidosDeLoja = (await this.firestore.collection('pedidosDeLoja').where('lojaId', '==', loja.id).get()).docs.map((pedido) => pedido.ref);
    return { usuarios: planoDosUsuarios, pedidosDeLoja };
  }

  // Cola do Thay B57-23, item 2: o Users do dono (o userReference da loja) guarda a loja excluida,
  // para o App Gerenciador mostrar "Esta loja foi excluída. Fale com a Móbile." (CadastroDeLoja.situacao)
  // tambem depois que a copia em lojasExcluidas expira. Falha aqui nao para a exclusao.
  async marcarLojaExcluidaNoDono(loja, nome) {
    const referencia = loja.data()?.userReference;
    if (!referencia || typeof referencia.update !== 'function') return false;
    try {
      await referencia.update({ lojaExcluida: { lojaId: loja.id, nome: nome || null, excluidaEm: this.agora() } });
      return true;
    } catch (error) {
      return false;
    }
  }

  async apagarLigacoes({ usuarios, pedidosDeLoja }) {
    const resultado = { usuarios: [], pedidosDeLoja: [], falhas: [] };
    for (const { ref, antes, depois } of usuarios) {
      try {
        await ref.update({ id: depois });
        resultado.usuarios.push({ caminho: ref.path, antes, depois });
      } catch (error) {
        resultado.falhas.push({ caminho: ref.path, erro: String(error?.message || error) });
      }
    }
    for (const ref of pedidosDeLoja) {
      try {
        await ref.update({ lojaId: null, updatedAt: this.serverTimestamp() });
        resultado.pedidosDeLoja.push(ref.path);
      } catch (error) {
        resultado.falhas.push({ caminho: ref.path, erro: String(error?.message || error) });
      }
    }
    return resultado;
  }

  // Todos os documentos de ref para baixo (o proprio, se existe, e todas as subcolecoes, em qualquer
  // nivel), com os dados como estao: { caminho, dados }.
  async documentosAbaixo(ref) {
    const encontrados = [];
    const visitarColecao = async (colecao) => {
      const [snapshot, refs] = await Promise.all([colecao.get(), colecao.listDocuments()]);
      snapshot.docs.forEach((documento) => encontrados.push({ caminho: documento.ref.path, dados: documento.data() }));
      for (let inicio = 0; inicio < refs.length; inicio += 50) {
        await Promise.all(refs.slice(inicio, inicio + 50).map(async (filho) => {
          for (const subcolecao of await filho.listCollections()) await visitarColecao(subcolecao);
        }));
      }
    };
    const [raiz, colecoes] = await Promise.all([ref.get(), ref.listCollections()]);
    if (raiz.exists) encontrados.push({ caminho: ref.path, dados: raiz.data() });
    for (const colecao of colecoes) await visitarColecao(colecao);
    return encontrados;
  }

  // Fotos das pastas da loja no Storage (pastasDaLojaNoStorage), com o arquivo para apagar depois.
  async fotosDaLoja(lojaId) {
    if (!this.bucket) return [];
    const fotos = [];
    for (const prefixo of pastasDaLojaNoStorage(lojaId)) {
      const [arquivos] = await this.bucket.getFiles({ prefix: prefixo });
      arquivos.filter((arquivo) => String(arquivo.name || '').startsWith(prefixo)).forEach((arquivo) => fotos.push({
        caminho: arquivo.name,
        tamanho: Number(arquivo.metadata?.size) || 0,
        contentType: arquivo.metadata?.contentType || null,
        arquivo,
      }));
    }
    return fotos;
  }

  // 2c: o dono (a conta do Users do userReference) so perde a claim desta loja, e nao e desligado: pode
  // ser dono de outra. Os funcionarios (AdminUsers) sao desligados, menos a conta que e de outra loja
  // (claim adminOf de outra loja ou dona de outra loja) e o admin da plataforma (usersAdmin).
  async contasDaExclusao(loja) {
    const referencia = loja.data()?.userReference;
    let uidDono = null;
    if (referencia && typeof referencia.get === 'function') {
      const usuario = await referencia.get();
      uidDono = usuario.exists ? usuario.data()?.userAuthId || null : null;
    }
    const plano = uidDono ? [{ uid: uidDono, papel: 'dono', desligar: false }] : [];
    const funcionarios = await loja.ref.collection('AdminUsers').get();
    for (const documento of funcionarios.docs) {
      if (documento.id === uidDono) continue;
      plano.push({ uid: documento.id, papel: 'funcionario', desligar: await this.desligaFuncionario(loja, documento.id) });
    }
    return plano;
  }

  async desligaFuncionario(loja, uid) {
    const registro = await this.registroOuNada(uid);
    if (!registro) return false;
    const adminOf = registro.customClaims?.adminOf;
    if (adminOf && adminOf !== loja.id) return false;
    if ((await this.firestore.collection('usersAdmin').doc(uid).get()).exists) return false;
    const conta = this.accessRepository ? await this.accessRepository.findAccountByUid(uid) : null;
    return !(conta?.hasEstablishment === true && conta.establishmentId !== loja.id);
  }

  async aplicarContas(loja, plano) {
    const resultado = [];
    for (const { uid, papel, desligar } of plano) {
      try {
        const registro = await this.registroOuNada(uid);
        if (!registro) {
          resultado.push({ uid, papel, desligada: false, claimTirada: false, semConta: true });
          continue;
        }
        const claims = { ...(registro.customClaims || {}) };
        const claimTirada = claims.adminOf === loja.id;
        if (claimTirada) {
          delete claims.adminOf;
          delete claims.groupId;
          await this.auth.setCustomUserClaims(uid, claims);
        }
        if (desligar) await this.auth.updateUser(uid, { disabled: true });
        resultado.push({ uid, papel, desligada: desligar, claimTirada });
      } catch (error) {
        resultado.push({ uid, papel, desligada: false, claimTirada: false, erro: String(error?.message || error) });
      }
    }
    return resultado;
  }

  // Copia em lojasExcluidas/{copia}: o resumo e, nas subcolecoes documentosDaLoja e fotosDaLoja, cada
  // documento como estava e a lista das fotos. expiraEm (30 dias) em todos, para a politica de TTL.
  async guardarCopia({
    loja, previa, documentos, fotos, ator = {},
  }) {
    const agora = this.agora();
    const expiraEm = new Date(agora.getTime() + DIAS_DA_COPIA * 24 * 60 * 60 * 1000);
    const copia = this.firestore.collection('lojasExcluidas').doc();
    try {
      await copia.set({
        lojaId: loja.id,
        nome: previa.nome,
        caso: previa.caso,
        situacao: 'copiando',
        excluidaPor: { uid: ator?.uid || null, email: ator?.email || null },
        copiadaEm: agora,
        expiraEm,
        documentos: documentos.length,
        fotos: fotos.length,
      });
      const itens = [
        ...documentos.map(({ caminho, dados }, ordem) => ['documentosDaLoja', { ordem, caminho, dados, expiraEm }]),
        ...fotos.map(({ caminho, tamanho, contentType }, ordem) => ['fotosDaLoja', {
          ordem, caminho, tamanho, contentType, expiraEm,
        }]),
      ];
      for (let inicio = 0; inicio < itens.length; inicio += 100) {
        const lote = this.firestore.batch();
        itens.slice(inicio, inicio + 100).forEach(([colecao, dados]) => lote.set(copia.collection(colecao).doc(), dados));
        await lote.commit();
      }
      await copia.update({ situacao: 'copiada' });
    } catch (error) {
      await copia.set({ situacao: 'falhou' }, { merge: true }).catch(() => {});
      throw new AppError(TEXTO_COPIA_FALHOU, { statusCode: 503, code: 'loja_copia_falhou', cause: error });
    }
    return copia;
  }

  // O que saiu, por colecao (Products, Products/Historico...), mais os pedidos de teste e as fotos.
  oQueSai(loja, documentos, fotos) {
    const contagem = new Map();
    documentos.forEach(({ caminho }) => {
      let chave = 'PurchaseRequests (pedidos de teste)';
      if (caminho === loja.ref.path) chave = '(documento da loja)';
      else if (!caminho.startsWith('PurchaseRequests/') && !caminho.startsWith(`${loja.ref.path}/`)) {
        chave = `${caminho.split('/').filter((_, indice) => indice % 2 === 0).join('/')} (formato antigo)`;
      }
      else if (caminho.startsWith(`${loja.ref.path}/`)) {
        chave = caminho.slice(loja.ref.path.length + 1).split('/').filter((_, indice) => indice % 2 === 0).join('/');
      }
      contagem.set(chave, (contagem.get(chave) || 0) + 1);
    });
    const sai = [...contagem.entries()].map(([colecao, quantos]) => ({ colecao, documentos: quantos }));
    sai.push({ colecao: 'Fotos no Storage', documentos: fotos.length });
    return sai;
  }

  // ===== Aparencia (so campos que o app ja le, mais offerColor e discountBadgeColor) =====

  async aparencia(lojaId) {
    const data = (await this.loja(lojaId)).data() || {};
    return {
      lojaId,
      primaryColor: data.primaryColor || null,
      secondaryColor: data.secondaryColor || null,
      offerColor: data.offerColor || null,
      offerColorPadrao: OFFER_COLOR_PADRAO,
      discountBadgeColor: data.discountBadgeColor || null,
      discountBadgeColorPadrao: DISCOUNT_BADGE_COLOR_PADRAO,
      slogan: data.slogan || null,
      chatProfileImageUrl: data.chatProfileImageUrl || null,
      coverImageUrl: data.coverImageUrl || null,
      splashImageUrl: data.splashImageUrl || null,
      loadingImageUrl: data.loadingImageUrl || null,
    };
  }

  async salvarAparencia(lojaId, entrada = {}) {
    const loja = await this.loja(lojaId);
    const atualizacao = {};
    ['primaryColor', 'secondaryColor', 'offerColor', 'discountBadgeColor'].forEach((campo) => {
      if (entrada[campo] === undefined) return;
      if (entrada[campo] === null || entrada[campo] === '') {
        atualizacao[campo] = FieldValue.delete();
        return;
      }
      if (!COR.test(String(entrada[campo]))) {
        throw new AppError('Use a cor no formato #RRGGBB.', { statusCode: 400, code: 'aparencia_cor_invalida', details: { campo } });
      }
      atualizacao[campo] = String(entrada[campo]).toUpperCase();
    });
    if (entrada.slogan !== undefined) atualizacao.slogan = texto(entrada.slogan, 80);
    if (!Object.keys(atualizacao).length) return this.aparencia(loja.id);
    await loja.ref.update({ ...atualizacao, updatedAt: this.serverTimestamp() });
    return this.aparencia(loja.id);
  }

  async trocarImagem(lojaId, tipo, conteudo) {
    const loja = await this.loja(lojaId);
    return this.imagens.trocar(loja.id, tipo, conteudo, { updatedAt: this.serverTimestamp() });
  }

  // ===== Agendamento contratado (scheduling.contracted) =====

  async agendamento(lojaId) {
    const data = (await this.loja(lojaId)).data() || {};
    return { lojaId, contracted: data.scheduling?.contracted === true, enabled: data.scheduling?.enabled === true };
  }

  // Tirar o contrato desliga tambem o agendamento da loja.
  async contratarAgendamento(lojaId, contratado) {
    const loja = await this.loja(lojaId);
    const atualizacao = { 'scheduling.contracted': contratado === true, updatedAt: this.serverTimestamp() };
    if (contratado !== true) atualizacao['scheduling.enabled'] = false;
    await loja.ref.update(atualizacao);
    return this.agendamento(loja.id);
  }

  resumoDaLoja(documento) {
    const data = documento.data() || {};
    return {
      id: documento.id,
      nome: data.name || data.nomeEstabelecimento || documento.id,
      name: data.name || null,
      nomeEstabelecimento: data.nomeEstabelecimento || null,
      address: data.address ? Object.fromEntries(CAMPOS_ENDERECO.map((parte) => [parte, data.address[parte] ?? (parte === 'uf' ? data.address.state : null) ?? null])) : null,
      phone: data.phone || null,
      cnpj: data.cnpj || String(data.cpfOrCnpj || '').replace(/\D/g, '') || null,
      ativa: data.isActive !== false,
      status: data.status || null,
      criadaEm: quandoIso(data.createdAt),
    };
  }

  async resumo(lojaId) {
    return this.resumoDaLoja(await this.loja(lojaId));
  }

  // Loja aberta no Admin (cola 05 do Thay, 21/11, item 2.1): o resumo mais o nome do dono, so leitura,
  // de Users/{id}.name da conta dona (a do userReference, quando o caminho do dono do Core chega nesta
  // loja; o mesmo dono de contas()). Sem dono ou sem nome gravado: null. Nenhuma rota grava o nome.
  async resumoComDono(lojaId) {
    const loja = await this.loja(lojaId);
    const referencia = await this.referenciaDoDono(loja);
    const nome = referencia.estado === 'certo' ? referencia.usuario?.data()?.name : null;
    return { ...this.resumoDaLoja(loja), nomeDoDono: typeof nome === 'string' && nome.trim() ? nome.trim() : null };
  }
}
