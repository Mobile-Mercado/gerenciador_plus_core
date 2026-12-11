import assert from 'node:assert/strict';
import test from 'node:test';
import { LeadsDeProspeccao, dadosDoLead } from '../src/application/admin/LeadsDeProspeccao.js';
import { FirestoreEmMemoria } from './apoio/firestoreEmMemoria.js';

const HORA = () => new Date('2026-12-11T12:00:00Z');
const BASE = { nome: 'Ana', celular: '(27) 99876-5432', origem: 'instagram' };

test('prospeccao: cria o lead em leads_de_prospeccao, na coluna contato', async () => {
  const banco = new FirestoreEmMemoria();
  const leads = new LeadsDeProspeccao({ firestore: banco, serverTimestamp: HORA });
  const lead = await leads.criar({ ...BASE, empresa: 'Bom Preço', cnpj: '11.222.333/0001-81', uf: 'es' }, { uid: 'uid-admin' });
  assert.equal(lead.coluna, 'contato');
  assert.equal(lead.celular, '27998765432');
  assert.equal(lead.cnpj, '11222333000181');
  assert.equal(lead.uf, 'ES');
  const gravado = banco.dados(`leads_de_prospeccao/${lead.id}`);
  assert.equal(gravado.criadoPor, 'uid-admin');
  assert.equal((await leads.listar()).length, 1);
});

test('prospeccao: recusa origem fora da lista, CNPJ inválido e WhatsApp curto', () => {
  assert.throws(() => dadosDoLead({ ...BASE, origem: 'tiktok' }), /origem/);
  assert.throws(() => dadosDoLead({ ...BASE, cnpj: '11222333000180' }), /CNPJ/);
  assert.throws(() => dadosDoLead({ ...BASE, celular: '9999' }), /WhatsApp/);
  assert.throws(() => dadosDoLead({ ...BASE, nome: '  ' }), /nome/);
  assert.equal(dadosDoLead(BASE).cnpj, null);
});

test('prospeccao: muda a coluna e recusa coluna desconhecida ou lead inexistente', async () => {
  const banco = new FirestoreEmMemoria();
  const leads = new LeadsDeProspeccao({ firestore: banco, serverTimestamp: HORA });
  const lead = await leads.criar(BASE);
  assert.equal((await leads.mudarColuna(lead.id, 'fechado')).coluna, 'fechado');
  await assert.rejects(() => leads.mudarColuna(lead.id, 'proposta'), /Coluna/);
  await assert.rejects(() => leads.mudarColuna('nao-existe', 'conversa'), /não encontrado/);
});
