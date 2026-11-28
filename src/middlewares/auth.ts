import { FastifyRequest, FastifyReply } from 'fastify';

export async function verifyJwt(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.status(401).send({ error: 'Token inválido ou ausente' });
  }
}

export async function verifyBotKey(request: FastifyRequest, reply: FastifyReply) {
  const botApiKey = process.env.BOT_API_KEY;
  const providedKey = request.headers['x-bot-key'];
  const clientIp = request.ip;

  const isLocalhost = clientIp === '127.0.0.1' || clientIp === '::1';

  if (botApiKey && providedKey !== botApiKey) {
    if (!isLocalhost || providedKey !== undefined) {
      reply.status(401).send({ error: 'Chave do bot inválida' });
    }
  }
}
