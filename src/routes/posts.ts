import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { publicUser, requireAuth } from '../auth.js';
import { isOurMedia } from './media.js';

export const postsRouter = Router();
postsRouter.use(requireAuth);

const text = z.string().trim().min(1, 'Escreva algo.').max(280, 'Máximo 280 caracteres.');

async function syncHashtags(postId: string, body: string) {
  const tags = [...new Set([...body.matchAll(/#([\p{L}\p{N}_]{2,50})/gu)].map(m => m[1].toLowerCase()))];
  await prisma.postHashtag.deleteMany({ where: { postId } });
  for (const tag of tags) {
    const h = await prisma.hashtag.upsert({ where: { tag }, update: {}, create: { tag } });
    await prisma.postHashtag.create({ data: { postId, hashtagId: h.id } });
  }
}

const include = (me: string) => ({
  author: true, media: { orderBy: { order: 'asc' as const } },
  _count: { select: { likes: true, comments: true, reposts: true } },
  likes: { where: { userId: me }, select: { userId: true } },
  reposts: { where: { userId: me }, select: { userId: true } },
});
const shape = (p: any) => ({ id: p.id, text: p.text, createdAt: p.createdAt, editedAt: p.editedAt, views: p.views,
  author: publicUser(p.author), media: p.media, likes: p._count.likes, comments: p._count.comments, reposts: p._count.reposts,
  likedByMe: p.likes.length > 0, repostedByMe: p.reposts.length > 0 });

const mediaItem = z.object({ url: z.string().url(), type: z.enum(['IMAGE', 'VIDEO']) });
postsRouter.post('/', async (req, res) => {
  const p = z.object({ text: z.string().trim().max(280, 'Máximo 280 caracteres.').default(''), media: z.array(mediaItem).max(4).default([]) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  const { text: body, media } = p.data;
  if (!body && !media.length) return res.status(400).json({ error: 'Escreva algo ou anexe uma mídia.' });
  if (media.some(m => !isOurMedia(m.url))) return res.status(400).json({ error: 'Mídia inválida.' });
  if (media.some(m => m.type === 'VIDEO') && media.length > 1) return res.status(400).json({ error: 'Use 1 vídeo ou até 4 fotos.' });
  const post = await prisma.post.create({ data: { text: body, authorId: req.user!.id, media: { create: media.map((m, i) => ({ ...m, order: i })) } }, include: include(req.user!.id) });
  await syncHashtags(post.id, body);
  res.status(201).json({ post: shape(post) });
});

postsRouter.get('/', async (req, res) => {
  const me = req.user!.id;
  const q = z.object({ scope: z.enum(['all', 'following']).default('all'), cursor: z.string().optional(), limit: z.coerce.number().min(1).max(50).default(20), author: z.string().optional(), tag: z.string().optional() }).parse(req.query);
  const posts = await prisma.post.findMany({
    where: {
      author: { blocksReceived: { none: { blockerId: me } }, blocksMade: { none: { blockedId: me } }, ...(q.author ? { username: q.author } : {}), mutesReceived: { none: { muterId: me } } },
      ...(q.scope === 'following' ? { OR: [{ authorId: me }, { author: { followers: { some: { followerId: me } } } }] } : {}),
      ...(q.tag ? { hashtags: { some: { hashtag: { tag: q.tag.toLowerCase().replace(/^#/, '') } } } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: include(me),
  });
  const next = posts.length > q.limit ? posts.pop()!.id : null;
  res.json({ posts: posts.map(shape), nextCursor: next });
});

postsRouter.get('/:id', async (req, res) => {
  const p = await prisma.post.findUnique({ where: { id: req.params.id }, include: include(req.user!.id) });
  if (!p) return res.status(404).json({ error: 'Publicação não encontrada.' });
  await prisma.post.update({ where: { id: p.id }, data: { views: { increment: 1 } } });
  res.json({ post: shape(p) });
});

postsRouter.patch('/:id', async (req, res) => {
  const p = z.object({ text }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  const own = await prisma.post.findUnique({ where: { id: req.params.id } });
  if (!own) return res.status(404).json({ error: 'Publicação não encontrada.' });
  if (own.authorId !== req.user!.id) return res.status(403).json({ error: 'Sem permissão.' });
  const post = await prisma.post.update({ where: { id: own.id }, data: { text: p.data.text, editedAt: new Date() }, include: include(req.user!.id) });
  await syncHashtags(post.id, p.data.text);
  res.json({ post: shape(post) });
});

postsRouter.delete('/:id', async (req, res) => {
  const own = await prisma.post.findUnique({ where: { id: req.params.id } });
  if (!own) return res.status(404).json({ error: 'Publicação não encontrada.' });
  if (own.authorId !== req.user!.id && req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Sem permissão.' });
  await prisma.post.delete({ where: { id: own.id } });
  res.json({ ok: true });
});

async function toggle(kind: 'like' | 'repost', req: any, res: any) {
  const me = req.user.id, postId = req.params.id;
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post) return res.status(404).json({ error: 'Publicação não encontrada.' });
  const m: any = kind === 'like' ? prisma.like : prisma.repost;
  const key = { userId_postId: { userId: me, postId } };
  const had = await m.findUnique({ where: key });
  if (had) await m.delete({ where: key });
  else {
    await m.create({ data: { userId: me, postId } });
    if (post.authorId !== me) await prisma.notification.create({ data: { userId: post.authorId, actorId: me, type: kind === 'like' ? 'LIKE' : 'REPOST', postId } });
  }
  const count = await m.count({ where: { postId } });
  res.json({ active: !had, count });
}
postsRouter.post('/:id/like', (req, res) => toggle('like', req, res));
postsRouter.post('/:id/repost', (req, res) => toggle('repost', req, res));

postsRouter.get('/:id/comments', async (req, res) => {
  const cs = await prisma.comment.findMany({ where: { postId: req.params.id }, orderBy: { createdAt: 'asc' }, take: 200, include: { author: true } });
  res.json({ comments: cs.map(c => ({ id: c.id, text: c.text, parentId: c.parentId, createdAt: c.createdAt, author: publicUser(c.author) })) });
});

postsRouter.post('/:id/comments', async (req, res) => {
  const p = z.object({ text, parentId: z.string().optional() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
  const post = await prisma.post.findUnique({ where: { id: req.params.id } });
  if (!post) return res.status(404).json({ error: 'Publicação não encontrada.' });
  if (p.data.parentId && !(await prisma.comment.findFirst({ where: { id: p.data.parentId, postId: post.id } }))) return res.status(400).json({ error: 'Comentário pai inválido.' });
  const c = await prisma.comment.create({ data: { text: p.data.text, postId: post.id, authorId: req.user!.id, parentId: p.data.parentId }, include: { author: true } });
  if (post.authorId !== req.user!.id) await prisma.notification.create({ data: { userId: post.authorId, actorId: req.user!.id, type: p.data.parentId ? 'REPLY' : 'COMMENT', postId: post.id } });
  res.status(201).json({ comment: { id: c.id, text: c.text, parentId: c.parentId, createdAt: c.createdAt, author: publicUser(c.author) } });
});

postsRouter.delete('/:id/comments/:cid', async (req, res) => {
  const c = await prisma.comment.findUnique({ where: { id: req.params.cid } });
  if (!c || c.postId !== req.params.id) return res.status(404).json({ error: 'Comentário não encontrado.' });
  if (c.authorId !== req.user!.id && req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Sem permissão.' });
  await prisma.comment.delete({ where: { id: c.id } });
  res.json({ ok: true });
});
