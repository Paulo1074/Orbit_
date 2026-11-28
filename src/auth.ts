import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { prisma } from './db.js';
import { isProd } from './env.js';

export const COOKIE = 'orbit_session';
const DAYS = 30;
export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('hex');

export async function createSession(req: Request, res: Response, userId: string) {
  const token = randomToken();
  await prisma.session.create({ data: {
    userId, tokenHash: sha(token), ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 250),
    expiresAt: new Date(Date.now() + DAYS * 864e5) } });
  res.cookie(COOKIE, token, { httpOnly: true, secure: isProd, sameSite: isProd ? 'none' : 'lax', maxAge: DAYS * 864e5, path: '/' });
}

async function resolveUser(req: Request) {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  const s = await prisma.session.findUnique({ where: { tokenHash: sha(token) }, include: { user: true } });
  if (!s || s.expiresAt < new Date() || s.user.status !== 'ACTIVE') return null;
  return s.user;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const u = await resolveUser(req);
  if (!u) return res.status(401).json({ error: 'Não autenticado.' });
  req.user = u; next();
}
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  req.user = (await resolveUser(req)) ?? undefined; next();
}
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Acesso negado.' });
  next();
}
export const publicUser = (u: any) => ({ id: u.id, username: u.username, name: u.name, avatarUrl: u.avatarUrl, bio: u.bio, link: u.link, createdAt: u.createdAt });
export const privateUser = (u: any) => ({ ...publicUser(u), email: u.email, emailVerified: u.emailVerified, birthDate: u.birthDate, role: u.role });
