import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';

const u = `t${Date.now()}`;
const body = { name: 'Teste Orbit', username: u, email: `${u}@teste.com`, password: 'senha1234', birthDate: '2000-01-01' };
afterAll(async () => { await prisma.user.deleteMany({ where: { username: u } }); await prisma.$disconnect(); });

describe('autenticação e feed', () => {
  const agent = request.agent(app);
  it('rejeita rota protegida sem login', async () => { expect((await request(app).get('/api/posts')).status).toBe(401); });
  it('cadastra', async () => { expect((await agent.post('/api/auth/register').send(body)).status).toBe(201); });
  it('bloqueia usuário duplicado', async () => { expect((await request(app).post('/api/auth/register').send(body)).status).toBe(409); });
  it('rejeita senha fraca', async () => { expect((await request(app).post('/api/auth/register').send({ ...body, username: u + 'x', email: 'x' + body.email, password: '123' })).status).toBe(400); });
  it('mantém sessão em /me', async () => { expect((await agent.get('/api/auth/me')).body.user.username).toBe(u); });
  it('publica, curte e comenta', async () => {
    const p = (await agent.post('/api/posts').send({ text: 'Olá #orbit' })).body.post;
    expect((await agent.post(`/api/posts/${p.id}/like`)).body.count).toBe(1);
    expect((await agent.post(`/api/posts/${p.id}/comments`).send({ text: 'oi' })).status).toBe(201);
    expect((await agent.get('/api/posts')).body.posts.length).toBeGreaterThan(0);
  });
  it('login errado falha e logout encerra sessão', async () => {
    expect((await request(app).post('/api/auth/login').send({ identifier: u, password: 'errada123' })).status).toBe(401);
    await agent.post('/api/auth/logout'); expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});
