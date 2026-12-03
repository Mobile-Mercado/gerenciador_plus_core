import { Router } from 'express';
import { asyncHandler } from '../middlewares/asyncHandler.js';

// Ajustes > Perfil da loja (Thay, 03/12): as categorias do estabelecimento, as mesmas da tela
// "Informações básicas" do app gerenciador (colecao categoriasEstabelecimento, sem "Todos").
export function createPerfilDaLojaRoutes({ firestore, accountForRequest }) {
  const router = Router();

  router.get('/categorias', asyncHandler(async (request, response) => {
    await accountForRequest(request);
    const snapshot = await firestore.collection('categoriasEstabelecimento').get();
    const categorias = snapshot.docs
      .map((documento) => ({ id: documento.id, ...(documento.data() || {}) }))
      .filter((categoria) => categoria.isActive !== false && String(categoria.name || '').toLowerCase() !== 'todos')
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((categoria) => ({ id: categoria.id, nome: String(categoria.name || ''), icone: categoria.icon || null }));
    response.json({ data: categorias });
  }));

  return router;
}
