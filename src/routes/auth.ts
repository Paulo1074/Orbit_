import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../db.js';
import { env } from '../env.js';
import { sendMail } from '../mailer.js';
import { isOurMedia } from './media.js';
import { COOKIE, createSession, privateUser, randomToken, requireAuth, sha } from '../auth.js';

export const authRouter = Router();
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas tentativas. Aguarde alguns minutos.' } });
authRouter.use(limiter);

const password = z.string().min(8, 'Mínimo 8 caracteres').max(100).regex(/[a-zA-Z]/, 'Use letras').regex(/\d/, 'Use números');
const registerSchema = z.object({
  name: z.string().trim().min(3).max(80),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,20}$/, 'Usuário inválido'),
  email: z.string().trim().toLowerCase().email(),
  password,
  birthDate: z.coerce.date(),
});

async function issueToken(userId: string, type: 'VERIFY_EMAIL' | 'RESET_PASSWORD', hours: number) {
  const token = randomToken();
  await prisma.emailToken.create({ data: { userId, type, tokenHash: sha(token), expiresAt: new Date(Date.now() + hours * 36e5) } });
  return token;
}

authRouter.post('/register', async (req, res) => {
  const p = registerSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  const d = p.data;
  if ((Date.now() - d.birthDate.getTime()) / 31557600000 < 13) return res.status(400).json({ error: 'É preciso ter 13 anos ou mais.' });
  const exists = await prisma.user.findFirst({ where: { OR: [{ username: d.username }, { email: d.email }] } });
  if (exists) return res.status(409).json({ error: exists.username === d.username ? 'Nome de usuário já existe.' : 'E-mail já cadastrado.' });
  const user = await prisma.user.create({ data: {
    name: d.name, username: d.username, email: d.email, birthDate: d.birthDate,
    passwordHash: await bcrypt.hash(d.password, 12), settings: { create: {} } } });
  const t = await issueToken(user.id, 'VERIFY_EMAIL', 48);
  await sendMail(user.email, 'Confirme seu e-mail na ORBIT', `Olá, ${user.name}! Confirme seu e-mail: ${env.APP_URL}/verify-email?token=${t}`);
  await createSession(req, res, user.id);
  res.status(201).json({ user: privateUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const p = z.object({ identifier: z.string().trim().toLowerCase().min(1), password: z.string().min(1) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Preencha usuário e senha.' });
  const id = p.data.identifier.replace(/^@/, '');
  const user = await prisma.user.findFirst({ where: { OR: [{ username: id }, { email: id }] } });
  if (!user || !(await bcrypt.compare(p.data.password, user.passwordHash))) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  if (user.status !== 'ACTIVE') return res.status(403).json({ error: 'Conta suspensa.' });
  await createSession(req, res, user.id);
  res.json({ user: privateUser(user) });
});

authRouter.post('/logout', async (req, res) => {
  const t = req.cookies?.[COOKIE];
  if (t) await prisma.session.deleteMany({ where: { tokenHash: sha(t) } });
  res.clearCookie(COOKIE); res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => res.json({ user: privateUser(req.user) }));

authRouter.patch('/me', requireAuth, async (req, res) => {
  const p = z.object({ name: z.string().trim().min(3).max(80).optional(), bio: z.string().trim().max(160).optional(),
    link: z.string().trim().max(200).refine(v => !v || /^https?:\/\//.test(v), 'Link deve começar com http(s)://').optional(),
    avatarUrl: z.string().url().nullable().optional() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  if (p.data.avatarUrl && !isOurMedia(p.data.avatarUrl)) return res.status(400).json({ error: 'Foto inválida.' });
  const u = await prisma.user.update({ where: { id: req.user!.id }, data: p.data });
  res.json({ user: privateUser(u) });
});

authRouter.post('/verify-email', async (req, res) => {
  const token = z.string().safeParse(req.body?.token);
  if (!token.success) return res.status(400).json({ error: 'Token inválido.' });
  const t = await prisma.emailToken.findUnique({ where: { tokenHash: sha(token.data) } });
  if (!t || t.type !== 'VERIFY_EMAIL' || t.expiresAt < new Date()) return res.status(400).json({ error: 'Link inválido ou expirado.' });
  await prisma.$transaction([prisma.user.update({ where: { id: t.userId }, data: { emailVerified: true } }), prisma.emailToken.delete({ where: { id: t.id } })]);
  res.json({ ok: true });
});

authRouter.post('/forgot-password', async (req, res) => {
  const email = z.string().trim().toLowerCase().email().safeParse(req.body?.email);
  if (email.success) {
    const u = await prisma.user.findUnique({ where: { email: email.data } });
    if (u) { const t = await issueToken(u.id, 'RESET_PASSWORD', 1); await sendMail(u.email, 'Redefinir senha - ORBIT', `Redefina sua senha (válido por 1 hora): ${env.APP_URL}/reset-password?token=${t}`); }
  }
  res.json({ ok: true }); // resposta igual exista ou não, para não vazar contas
});

authRouter.post('/reset-password', async (req, res) => {
  const p = z.object({ token: z.string(), password }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  const t = await prisma.emailToken.findUnique({ where: { tokenHash: sha(p.data.token) } });
  if (!t || t.type !== 'RESET_PASSWORD' || t.expiresAt < new Date()) return res.status(400).json({ error: 'Link inválido ou expirado.' });
  await prisma.$transaction([
    prisma.user.update({ where: { id: t.userId }, data: { passwordHash: await bcrypt.hash(p.data.password, 12) } }),
    prisma.emailToken.delete({ where: { id: t.id } }),
    prisma.session.deleteMany({ where: { userId: t.userId } })]);
  res.json({ ok: true });
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const p = z.object({ current: z.string(), password }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  if (!(await bcrypt.compare(p.data.current, req.user!.passwordHash))) return res.status(401).json({ error: 'Senha atual incorreta.' });
  const keep = sha(req.cookies[COOKIE]);
  await prisma.user.update({ where: { id: req.user!.id }, data: { passwordHash: await bcrypt.hash(p.data.password, 12) } });
  await prisma.session.deleteMany({ where: { userId: req.user!.id, NOT: { tokenHash: keep } } });
  res.json({ ok: true });
});

authRouter.delete('/me', requireAuth, async (req, res) => {
  const pw = z.string().safeParse(req.body?.password);
  if (!pw.success || !(await bcrypt.compare(pw.data, req.user!.passwordHash))) return res.status(401).json({ error: 'Senha incorreta.' });
  await prisma.user.delete({ where: { id: req.user!.id } });
  res.clearCookie(COOKIE); res.json({ ok: true });
});
