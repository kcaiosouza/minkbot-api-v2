import { FastifyRequest, FastifyReply } from 'fastify';
import { safeEqual } from '../lib/safeEqual.js';
import { findSessionUserId } from '../lib/session.js';

export async function verifyJwt(request: FastifyRequest, reply: FastifyReply) {
  if (!(await findSessionUserId(request))) {
    return reply.status(401).send({ error: 'Token inválido ou ausente' });
  }
}

/** A requisição veio do bot (header x-bot-key correto)? */
export function isBotRequest(request: FastifyRequest): boolean {
  const botApiKey = process.env.BOT_API_KEY;
  const providedKey = request.headers['x-bot-key'];
  return Boolean(botApiKey) && typeof providedKey === 'string' && safeEqual(providedKey, botApiKey!);
}

/**
 * Protege as rotas usadas pelo bot do WhatsApp.
 * Exige o header `x-bot-key` igual ao BOT_API_KEY do servidor (sem exceções para localhost).
 */
export async function verifyBotKey(request: FastifyRequest, reply: FastifyReply) {
  if (!isBotRequest(request)) {
    return reply.status(401).send({ error: 'Chave do bot inválida' });
  }
}
