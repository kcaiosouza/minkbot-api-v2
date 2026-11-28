import { timingSafeEqual } from 'crypto';
import { FastifyRequest, FastifyReply } from 'fastify';

export async function verifyJwt(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    return reply.status(401).send({ error: 'Token inválido ou ausente' });
  }
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Protege as rotas usadas pelo bot do WhatsApp.
 * Exige o header `x-bot-key` igual ao BOT_API_KEY do servidor (sem exceções para localhost).
 */
export async function verifyBotKey(request: FastifyRequest, reply: FastifyReply) {
  const botApiKey = process.env.BOT_API_KEY;
  const providedKey = request.headers['x-bot-key'];

  if (!botApiKey) {
    request.log.error('BOT_API_KEY não configurada no servidor — rotas do bot bloqueadas.');
    return reply.status(500).send({ error: 'Servidor sem BOT_API_KEY configurada' });
  }

  if (typeof providedKey !== 'string' || !safeEqual(providedKey, botApiKey)) {
    return reply.status(401).send({ error: 'Chave do bot inválida' });
  }
}
