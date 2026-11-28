import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { publicUser, requireAuth } from '../auth.js';
import { isOurMedia } from './media.js';

export const videosRouter = Router();
videosRouter.use(requireAuth);

const include = (me: string) => ({ author: true, _count: { select: { likes: true } }, likes: { where: { userId: me }, select: { userId: true } } });
const shape = (v: any) => ({ id: v.id, url: v.url, caption: v.caption, views: v.views, createdAt: v.createdAt, author: publicUser(v.author), likes: v._count.likes, likedByMe: v.likes.length > 0 });

// Feed: mais recentes primeiro. A recomendação por interesse (tempo assistido, curtidas) entra numa próxima fase.
videosRouter.get('/', async (req, res) => {
  const me = req.user!.id;
  const q = z.object({ cursor: z.string().optional(), limit: z.coerce.number().min(1).max(20).default(8) }).parse(req.query);
  const rows = await prisma.video.findMany({
    where: { author: { blocksReceived: { none: { blockerId: me } }, blocksMade: { none: { blockedId: me } } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: include(me) });
  const next = rows.length > q.limit ? rows.pop()!.id : null;
  res.json({ videos: rows.map(shape), nextCursor: next });
});

videosRouter.post('/', async (req, res) => {
  const p = z.object({ url: z.string().url(), caption: z.string().trim().max(200).default('') }).safeParse(req.body);
  if (!p.success || !isOurMedia(p.data.url)) return res.status(400).json({ error: 'Vídeo inválido.' });
  const v = await prisma.video.create({ data: { authorId: req.user!.id, ...p.data }, include: include(req.user!.id) });
  res.status(201).json({ video: shape(v) });
});

videosRouter.post('/:id/view', async (req, res) => {
  const p = z.object({ watchMs: z.coerce.number().min(0).max(3_600_000).default(0), start: z.boolean().default(false) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Dados inválidos.' });
  try { await prisma.video.update({ where: { id: req.params.id }, data: { views: { increment: p.data.start ? 1 : 0 }, watchMs: { increment: BigInt(Math.round(p.data.watchMs)) } } }); } catch { return res.status(404).json({ error: 'Vídeo não encontrado.' }); }
  res.json({ ok: true });
});

videosRouter.post('/:id/like', async (req, res) => {
  const key = { userId_videoId: { userId: req.user!.id, videoId: req.params.id } };
  if (!(await prisma.video.findUnique({ where: { id: req.params.id } }))) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  const had = await prisma.videoLike.findUnique({ where: key });
  if (had) await prisma.videoLike.delete({ where: key }); else await prisma.videoLike.create({ data: { userId: req.user!.id, videoId: req.params.id } });
  res.json({ active: !had, count: await prisma.videoLike.count({ where: { videoId: req.params.id } }) });
});

videosRouter.delete('/:id', async (req, res) => {
  const v = await prisma.video.findUnique({ where: { id: req.params.id } });
  if (!v) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  if (v.authorId !== req.user!.id && req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Sem permissão.' });
  await prisma.video.delete({ where: { id: v.id } }); res.json({ ok: true });
});
