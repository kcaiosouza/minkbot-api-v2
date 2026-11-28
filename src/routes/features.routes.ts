import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../lib/prisma.js';

export async function featuresRoutes(app: FastifyInstance) {
  app.get('/features', async (_request: FastifyRequest, reply: FastifyReply) => {
    const features = await prisma.feature.findMany({
      orderBy: [
        { category: 'asc' },
        { name: 'asc' },
      ],
    });
    return reply.send({ features });
  });
}
