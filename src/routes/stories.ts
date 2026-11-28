import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { publicUser, requireAuth } from '../auth.js';
import { isOurMedia } from './media.js';

export const storiesRouter = Router();
storiesRouter.use(requireAuth);

storiesRouter.get('/', async (req, res) => {
  const me = req.user!.id;
  await prisma.story.deleteMany({ where: { expiresAt: { lt: new Date() } } }); // expiração após 24h
  const rows = await prisma.story.findMany({
    where: { expiresAt: { gt: new Date() }, author: { OR: [{ id: me }, { followers: { some: { followerId: me } } }], blocksMade: { none: { blockedId: me } }, blocksReceived: { none: { blockerId: me } } } },
    orderBy: { createdAt: 'asc' }, include: { author: true, views: { where: { userId: me } }, _count: { select: { views: true } } } });
  const groups = new Map<string, any>();
  for (const r of rows) {
    const g = groups.get(r.authorId) ?? { user: publicUser(r.author), isMe: r.authorId === me, stories: [] };
    g.stories.push({ id: r.id, type: r.type, url: r.url, createdAt: r.createdAt, viewed: r.authorId === me || r.views.length > 0, liked: r.views[0]?.liked ?? false, views: r.authorId === me ? r._count.views : undefined });
    groups.set(r.authorId, g);
  }
  const list = [...groups.values()].map(g => ({ ...g, allViewed: g.stories.every((s: any) => s.viewed) }));
  list.sort((a, b) => Number(b.isMe) - Number(a.isMe) || Number(a.allViewed) - Number(b.allViewed)
    || +new Date(b.stories.at(-1).createdAt) - +new Date(a.stories.at(-1).createdAt));
  res.json({ groups: list });
});

storiesRouter.post('/', async (req, res) => {
  const p = z.object({ url: z.string().url(), type: z.enum(['IMAGE', 'VIDEO']) }).safeParse(req.body);
  if (!p.success || !isOurMedia(p.data.url)) return res.status(400).json({ error: 'Mídia inválida.' });
  const s = await prisma.story.create({ data: { authorId: req.user!.id, ...p.data, expiresAt: new Date(Date.now() + 24 * 36e5) } });
  res.status(201).json({ story: { id: s.id } });
});

const active = (id: string) => prisma.story.findFirst({ where: { id, expiresAt: { gt: new Date() } } });

storiesRouter.post('/:id/view', async (req, res) => {
  const s = await active(req.params.id); if (!s) return res.status(404).json({ error: 'Story não encontrado.' });
  if (s.authorId !== req.user!.id) await prisma.storyView.upsert({ where: { storyId_userId: { storyId: s.id, userId: req.user!.id } }, create: { storyId: s.id, userId: req.user!.id }, update: {} });
  res.json({ ok: true });
});

storiesRouter.get('/:id/views', async (req, res) => {
  const s = await active(req.params.id); if (!s) return res.status(404).json({ error: 'Story não encontrado.' });
  if (s.authorId !== req.user!.id) return res.status(403).json({ error: 'Sem permissão.' });
  const v = await prisma.storyView.findMany({ where: { storyId: s.id }, orderBy: { viewedAt: 'desc' }, include: { user: true }, take: 200 });
  res.json({ viewers: v.map(x => ({ user: publicUser(x.user), liked: x.liked, viewedAt: x.viewedAt })) });
});

storiesRouter.post('/:id/like', async (req, res) => {
  const s = await active(req.params.id); if (!s) return res.status(404).json({ error: 'Story não encontrado.' });
  if (s.authorId === req.user!.id) return res.status(400).json({ error: 'Você não pode curtir o próprio story.' });
  const key = { storyId_userId: { storyId: s.id, userId: req.user!.id } };
  const cur = await prisma.storyView.findUnique({ where: key });
  const liked = !(cur?.liked ?? false);
  await prisma.storyView.upsert({ where: key, create: { storyId: s.id, userId: req.user!.id, liked }, update: { liked } });
  res.json({ liked });
});

storiesRouter.delete('/:id', async (req, res) => {
  const s = await prisma.story.findUnique({ where: { id: req.params.id } });
  if (!s) return res.status(404).json({ error: 'Story não encontrado.' });
  if (s.authorId !== req.user!.id && req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Sem permissão.' });
  await prisma.story.delete({ where: { id: s.id } }); res.json({ ok: true });
});
