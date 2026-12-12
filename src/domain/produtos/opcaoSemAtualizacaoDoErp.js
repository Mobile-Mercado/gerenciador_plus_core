// Cola 143, item 1: opcao "Deixar indisponivel o produto que ficar N dias sem receber atualizacoes
// do ERP". A regra mora num arquivo so, o da tarefa da madrugada (functions/semAtualizacaoDoErp.js),
// como clientesDaLoja.js: o proxy de dados e a tarefa leem a opcao do mesmo jeito.
import semAtualizacaoDoErp from '../../../functions/semAtualizacaoDoErp.js';

export const {
  CAMPO_DA_OPCAO,
  CAMPO_DA_NOITE,
  DIAS_MINIMO,
  DIAS_MAXIMO,
  DIAS_PADRAO,
  erroDaOpcao,
} = semAtualizacaoDoErp;
