import crypto from 'node:crypto';
import { Router, raw } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../auth.js';
import { env } from '../env.js';

export const mediaRouter = Router();
const IMG: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const VID: Record<string, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const publicBase = () => `${env.SUPABASE_URL}/storage/v1/object/public/${env.SUPABASE_BUCKET}/`;
export const isOurMedia = (u: string) => !!env.SUPABASE_URL && u.startsWith(publicBase());

mediaRouter.post('/', requireAuth, rateLimit({ windowMs: 60_000, limit: 20, message: { error: 'Muitos envios. Aguarde um minuto.' } }),
  raw({ type: [...Object.keys(IMG), ...Object.keys(VID)], limit: '60mb' }), async (req, res) => {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return res.status(503).json({ error: 'Armazenamento de mídia não configurado no servidor.' });
    const ct = (req.headers['content-type'] || '').split(';')[0].trim();
    const ext = IMG[ct] ?? VID[ct]; const isImg = ct in IMG;
    if (!ext) return res.status(415).json({ error: 'Formato não suportado. Use JPG, PNG, WEBP, GIF, MP4, WEBM ou MOV.' });
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) return res.status(400).json({ error: 'Arquivo vazio.' });
    if (isImg && body.length > 8 * 1024 * 1024) return res.status(413).json({ error: 'Foto muito grande (máximo 8 MB).' });
    const path = `${req.user!.id}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    const key = env.SUPABASE_SERVICE_KEY;
    const headers: Record<string, string> = { apikey: key, 'Content-Type': ct, 'x-upsert': 'false' };
    if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
    const r = await fetch(`${env.SUPABASE_URL}/storage/v1/object/${env.SUPABASE_BUCKET}/${path}`, { method: 'POST', headers, body: new Uint8Array(body) });
    if (!r.ok) { console.error('Storage', r.status, await r.text()); return res.status(502).json({ error: 'Falha ao salvar o arquivo no armazenamento.' }); }
    res.json({ url: publicBase() + path, type: isImg ? 'IMAGE' : 'VIDEO' });
  });
