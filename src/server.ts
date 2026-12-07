import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import axios from 'axios';
import { authRoutes } from './routes/auth.routes.js';
import { featuresRoutes } from './routes/features.routes.js';
import { groupsRoutes } from './routes/groups.routes.js';
import { botRoutes } from './routes/bot.routes.js';
import { paymentsRoutes } from './routes/payments.routes.js';

const app = Fastify({
  logger: true,
  // Atrás de proxy reverso (nginx/traefik) para request.ip correto nos logs.
  trustProxy: true,
});

const REQUIRED_ENV = ['JWT_SECRET', 'BOT_API_KEY', 'DATABASE_URL'];

const start = async () => {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  if (missing.length) {
    console.error(`Variáveis de ambiente obrigatórias ausentes: ${missing.join(', ')}`);
    process.exit(1);
  }

  try {
    await app.register(cors, {
      origin: true,
      // O padrão do @fastify/cors 11 é só GET, HEAD e POST; o painel usa PUT.
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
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

    app.get('/status', async (_request, reply) => {
      const botStatusUrl = process.env.BOT_STATUS_URL;
      let botStatus = { status: 'unknown' };

      if (botStatusUrl) {
        try {
          const res = await axios.get(botStatusUrl, { timeout: 3000 });
          botStatus = res.data;
        } catch (err) {
          botStatus = { status: 'offline' };
        }
      }

      return {
        api: 'online',
        timestamp: new Date().toISOString(),
        bot: botStatus,
      };
    });

    const port = Number(process.env.PORT) || 3333;
    await app.listen({ port, host: '0.0.0.0' });
    console.log(`Server listening on port ${port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
