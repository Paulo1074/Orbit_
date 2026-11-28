# ORBIT — Servidor (Fases 1–3)

## Rodar
1. Instale Node 20+ e PostgreSQL (ou use um banco gerenciado: Neon, Supabase, Railway).
2. `cp .env.example .env` e preencha `DATABASE_URL`.
3. `npm install`
4. `npx prisma migrate dev --name init`
5. `npm run dev` → http://localhost:4000/health
6. `npm test` (usa o banco do `.env`; cria e remove um usuário de teste)

## Rotas (prefixo /api)
auth: POST register, login, logout, verify-email, forgot-password, reset-password, change-password; GET/PATCH/DELETE me
posts: GET / (scope=all|following, cursor, tag, author), POST /, GET/PATCH/DELETE /:id, POST /:id/like, /:id/repost, GET/POST /:id/comments
users: GET /search?q=, GET /:username, POST /:username/follow

## Variáveis externas
- SMTP_* para e-mails reais (sem isso, os links aparecem no console).
- S3_* para mídia (Fase 4, ainda não usado).
- Em produção: NODE_ENV=production, CLIENT_ORIGIN e APP_URL com o domínio do frontend (cookie usa Secure + SameSite=None).
