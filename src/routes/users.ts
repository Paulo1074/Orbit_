import { Router } from 'express';
import { prisma } from '../db.js';
import { publicUser, requireAuth } from '../auth.js';

export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get('/search', async (req, res) => {
  const q = String(req.query.q ?? '').trim().replace(/^@/, '').slice(0, 50);
  const users = await prisma.user.findMany({
    where: { id: { not: req.user!.id }, status: 'ACTIVE', ...(q ? { OR: [{ username: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}),
      blocksMade: { none: { blockedId: req.user!.id } } },
    take: 30, orderBy: { createdAt: 'desc' }, include: { followers: { where: { followerId: req.user!.id } } } });
  res.json({ users: users.map(u => ({ ...publicUser(u), followedByMe: u.followers.length > 0 })) });
});

usersRouter.get('/:username', async (req, res) => {
  const u = await prisma.user.findUnique({ where: { username: req.params.username.toLowerCase() },
    include: { _count: { select: { followers: true, following: true, posts: true } }, followers: { where: { followerId: req.user!.id } }, blocksMade: { where: { blockedId: req.user!.id } } } });
  if (!u || u.status !== 'ACTIVE' || u.blocksMade.length) return res.status(404).json({ error: 'Usuário não encontrado.' });
  res.json({ user: { ...publicUser(u), followers: u._count.followers, following: u._count.following, posts: u._count.posts, followedByMe: u.followers.length > 0, isMe: u.id === req.user!.id } });
});

usersRouter.post('/:username/follow', async (req, res) => {
  const target = await prisma.user.findUnique({ where: { username: req.params.username.toLowerCase() } });
  if (!target) return res.status(404).json({ error: 'Usuário não encontrado.' });
  if (target.id === req.user!.id) return res.status(400).json({ error: 'Você não pode seguir a si mesmo.' });
  const key = { followerId_followingId: { followerId: req.user!.id, followingId: target.id } };
  const had = await prisma.follow.findUnique({ where: key });
  if (had) await prisma.follow.delete({ where: key });
  else { await prisma.follow.create({ data: { followerId: req.user!.id, followingId: target.id } });
    await prisma.notification.create({ data: { userId: target.id, actorId: req.user!.id, type: 'FOLLOW' } }); }
  res.json({ following: !had });
});
