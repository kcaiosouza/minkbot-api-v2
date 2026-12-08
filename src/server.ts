import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import axios from 'axios';
import { authRoutes } from './routes/auth.routes.js';
import { featuresRoutes } from './routes/features.routes.js';
import { groupsRoutes } from './routes/groups.routes.js';
import { botRoutes } from './routes/bot.routes.js';
import { paymentsRoutes } from './routes/payments.routes.js';
import { cameThroughCloudflare, clientIp, isCloudflareRequired } from './lib/cloudflare.js';
import { isBotRequest } from './middlewares/auth.js';
import { startPaymentReconciler } from './services/payments.service.js';

const TRUSTED_PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS ?? 1);

const app = Fastify({
  logger: true,
  // Quantos proxies reversos (nginx/traefik) há na frente. Não use `true`: aí o cliente escolhe o próprio IP
  // pelo X-Forwarded-For e escapa do limite de requisições.
  trustProxy: (_address, hop) => hop < TRUSTED_PROXY_HOPS,
  // Nenhuma rota recebe nada grande, nem demora para receber.
  bodyLimit: 64 * 1024,
  requestTimeout: 30_000,
});

const REQUIRED_ENV = ['JWT_SECRET', 'BOT_API_KEY', 'DATABASE_URL'];
/** Um segredo curto ou adivinhável deixa qualquer um se passar por qualquer usuário (ou pelo bot). */
const SECRET_ENV = ['JWT_SECRET', 'BOT_API_KEY', 'ORIGIN_SECRET'];
const MIN_SECRET_LENGTH = 32;

function checkEnv() {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  if (missing.length) {
    console.error(`Variáveis de ambiente obrigatórias ausentes: ${missing.join(', ')}`);
    process.exit(1);
  }

  const weak = SECRET_ENV.filter((key) => process.env[key] && process.env[key]!.length < MIN_SECRET_LENGTH);
  if (weak.length) {
    console.error(
      `SEGREDO FRACO em ${weak.join(', ')}: use ao menos ${MIN_SECRET_LENGTH} caracteres aleatórios. Gere com: openssl rand -hex 32`
    );
    if (process.env.NODE_ENV === 'production') process.exit(1);
  }
}

const BOT_STATUS_CACHE_MS = 10_000;
let botStatus: Promise<unknown> | null = null;

/** Status do bot, consultado no máximo uma vez a cada 10s, não importa quantas visitas o site receba. */
function getBotStatus(): Promise<unknown> {
  const url = process.env.BOT_STATUS_URL;
  if (!url) return Promise.resolve({ status: 'unknown' });
  if (!botStatus) {
    botStatus = axios.get(url, { timeout: 3000 }).then(
      (res) => res.data,
      () => ({ status: 'offline' })
    );
    setTimeout(() => (botStatus = null), BOT_STATUS_CACHE_MS).unref();
  }
  return botStatus;
}

const start = async () => {
  checkEnv();

  try {
    // Detalhes de erro ficam só no log: a mensagem original traz caminhos, SQL e nomes de serviços.
    app.setErrorHandler((err: any, request, reply) => {
      const status = err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
      let error = 'Requisição inválida.';
      if (status === 429) error = err.error;
      if (status === 500) {
        request.log.error({ err }, 'Erro inesperado');
        error = 'Algo deu errado por aqui. Tente de novo em instantes.';
      }
      return reply.status(status).send({ error });
    });

    // Antes de tudo: recusa quem tenta chegar ao servidor sem passar pelo Cloudflare.
    app.addHook('onRequest', async (request, reply) => {
      if (!isCloudflareRequired() || cameThroughCloudflare(request) || isBotRequest(request)) return;
      if (request.url === '/health') return;
      return reply.status(403).send({ error: 'Acesso negado' });
    });

    await app.register(cors, {
      origin: true,
      // O padrão do @fastify/cors 11 é só GET, HEAD e POST; o painel usa PUT.
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    });

    // Depois do CORS, para o navegador conseguir ler a resposta 429.
    await app.register(rateLimit, {
      max: 200,
      timeWindow: '1 minute',
      cache: 20_000,
      keyGenerator: clientIp,
      allowList: (request) => isBotRequest(request),
      errorResponseBuilder: (_request, { ttl }) => ({
        statusCode: 429,
        error: `Muitas tentativas. Aguarde ${Math.max(1, Math.ceil(ttl / 60_000))} min e tente de novo.`,
      }),
    });

    // Rotas inexistentes também contam no limite (é por onde os robôs procuram brechas).
    app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_request, reply) => {
      reply.status(404).send({ error: 'Não encontrado' });
    });

    await app.register(jwt, {
      secret: process.env.JWT_SECRET!,
    });

    // Register routes
    await app.register(authRoutes);
    await app.register(featuresRoutes);
    await app.register(groupsRoutes);
    await app.register(botRoutes);
    await app.register(paymentsRoutes);

    app.get('/health', async () => {
      return { status: 'ok', timestamp: new Date().toISOString() };
    });

    app.get('/status', async () => {
      return {
        api: 'online',
        timestamp: new Date().toISOString(),
        bot: await getBotStatus(),
      };
    });

    const port = Number(process.env.PORT) || 3333;
    await app.listen({ port, host: '0.0.0.0' });
    console.log(`Server listening on port ${port}`);
    startPaymentReconciler(app.log);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

// Termina as requisições em andamento (ex.: um pagamento sendo aprovado) antes de desligar.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(0), 8000).unref();
    await app.close().catch(() => {});
    process.exit(0);
  });
}

start();
