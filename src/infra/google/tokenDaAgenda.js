// Token OIDC do Cloud Scheduler (cola B57-28, item 10). O Scheduler chama o Core com
// "Authorization: Bearer <token>" emitido para a conta de servico da agenda, com o publico (audience)
// igual a URL do Core. Conferimos pelo tokeninfo do Google (POST, o token vai no corpo), sem biblioteca
// nova: emissor do Google, publico, conta, e-mail verificado e validade.
const EMISSORES = new Set(['https://accounts.google.com', 'accounts.google.com']);

export function criarConferenciaDaAgenda({ conta, publico, buscar = fetch, agora = () => Date.now() }) {
  if (!conta || !publico) return null;
  return async function conferir(token) {
    if (!token) return false;
    let dados;
    try {
      const resposta = await buscar('https://oauth2.googleapis.com/tokeninfo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ id_token: token }).toString(),
      });
      if (!resposta.ok) return false;
      dados = await resposta.json();
    } catch {
      return false;
    }
    return EMISSORES.has(dados?.iss)
      && dados?.aud === publico
      && dados?.email === conta
      && String(dados?.email_verified) === 'true'
      && Number(dados?.exp) * 1000 > agora();
  };
}
