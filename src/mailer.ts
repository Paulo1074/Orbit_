import nodemailer from 'nodemailer';
import { env } from './env.js';
const transport = env.SMTP_HOST
  ? nodemailer.createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined })
  : null;
export async function sendMail(to: string, subject: string, text: string) {
  if (!transport) { console.log(`[EMAIL não configurado] Para: ${to}\n${subject}\n${text}`); return; }
  try { await transport.sendMail({ from: env.SMTP_FROM, to, subject, text }); }
  catch (e) { console.error('Falha ao enviar e-mail', e); }
}
