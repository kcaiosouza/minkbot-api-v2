import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma, getCurrentPeriod, generateClaimCode } from '../lib/prisma.js';
import { verifyJwt, verifyBotKey } from '../middlewares/auth.js';
import { expirePlanIfNeeded, planIdOf } from '../lib/groups.js';

const createGroupSchema = z.object({
  name: z.string().min(1),
  group_wid: z.string().optional(),
  invite_code: z.string().optional(),
  selected_features: z.array(z.string()).optional(),
});

const claimGroupSchema = z.object({
  claim_code: z.string(),
});

const updateFeaturesSchema = z.object({
  features: z.array(
    z.object({
      slug: z.string(),
      is_enabled: z.boolean(),
      custom_monthly_limit: z.number().nullable().optional(),
    })
  ),
});

const legacyGroupSchema = z.object({
  group_id: z.string(),
  group_name: z.string().optional(),
});

const legacyGroupNameSchema = z.object({
  group_id: z.string(),
  group_name: z.string(),
});

const usageQuerySchema = z.object({
  command: z.string(),
  group_id: z.string().optional(),
});

export async function groupsRoutes(app: FastifyInstance) {
  // Panel routes (JWT required)
  app.get('/panel/groups', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const period = getCurrentPeriod();

    const groups = await prisma.group.findMany({
      where: { owner_id: userId },
      include: {
        features: {
          include: { feature: true },
        },
        usages: {
          where: { period },
        },
        payments: {
          orderBy: { created_at: 'desc' },
          take: 5,
        },
      },
    });

    return reply.send({ groups });
  });

  app.post('/panel/groups', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const parsed = createGroupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { name, group_wid, invite_code, selected_features } = parsed.data;
    const finalGroupWid = group_wid || `pending_${crypto.randomUUID()}@g.us`;
    const claimCode = generateClaimCode();

    const group = await prisma.group.create({
      data: {
        name,
        group_wid: finalGroupWid,
        invite_code,
        claim_code: claimCode,
        owner_id: userId,
        plan_type: 'FREE',
      },
    });

    if (selected_features && selected_features.length > 0) {
      for (const slug of selected_features) {
        const feature = await prisma.feature.findUnique({ where: { slug } });
        if (feature) {
          await prisma.groupFeature.create({
            data: {
              group_id: group.id,
              feature_slug: feature.slug,
              is_enabled: true,
            },
          });
        }
      }
    }

    const createdGroup = await prisma.group.findUnique({
      where: { id: group.id },
      include: {
        features: { include: { feature: true } },
      },
    });

    return reply.status(201).send({ group: createdGroup, claim_code: claimCode });
  });

  app.post('/panel/groups/claim', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const parsed = claimGroupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { claim_code } = parsed.data;

    const group = await prisma.group.findUnique({ where: { claim_code } });
    if (!group) {
      return reply.status(404).send({ error: 'Código de vínculo inválido ou expirado' });
    }

    const newClaimCode = generateClaimCode();
    const updatedGroup = await prisma.group.update({
      where: { id: group.id },
      data: {
        owner_id: userId,
        claim_code: newClaimCode,
      },
      include: {
        features: { include: { feature: true } },
      },
    });

    return reply.send({ group: updatedGroup });
  });

  app.put('/panel/groups/:id/features', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const { id } = request.params as { id: string };
    const parsed = updateFeaturesSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const group = await prisma.group.findUnique({ where: { id } });
    if (!group || group.owner_id !== userId) {
      return reply.status(403).send({ error: 'Grupo não encontrado ou sem permissão' });
    }

    const { features } = parsed.data;
    const updatedFeatures = [];

    for (const item of features) {
      let feature = await prisma.feature.findUnique({ where: { slug: item.slug } });
      if (!feature) {
        feature = await prisma.feature.create({
          data: {
            slug: item.slug,
            name: item.slug,
            category: 'Geral',
            is_free_by_default: true,
            free_monthly_limit: 5,
          },
        });
      }

      const groupFeature = await prisma.groupFeature.upsert({
        where: {
          group_id_feature_slug: {
            group_id: group.id,
            feature_slug: feature.slug,
          },
        },
        update: {
          is_enabled: item.is_enabled,
          custom_monthly_limit: item.custom_monthly_limit ?? null,
        },
        create: {
          group_id: group.id,
          feature_slug: feature.slug,
          is_enabled: item.is_enabled,
          custom_monthly_limit: item.custom_monthly_limit ?? null,
        },
        include: { feature: true },
      });

      updatedFeatures.push(groupFeature);
    }

    return reply.send({ features: updatedFeatures });
  });

  /**
   * Rota pública usada pela página de pagamento (link enviado pelo -comprar).
   * Retorna só o mínimo — nunca claim_code, owner ou group_wid (o claim_code permitiria tomar o grupo).
   */
  app.get('/group/:id', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    const found = await prisma.group.findUnique({ where: { id } });
    if (!found) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }
    const group = await expirePlanIfNeeded(found);

    return reply.send({
      id: group.id,
      group_name: group.name,
      plan_type: group.plan_type,
      plan_id: planIdOf(group.plan_type),
      plan_expires_at: group.plan_expires_at,
    });
  });

  // Legacy/Bot compatibility routes (exigem x-bot-key)
  app.get('/groupwid/:group_id', { preHandler: [verifyBotKey] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { group_id } = request.params as { group_id: string };

    const group = await prisma.group.findUnique({
      where: { group_wid: group_id },
      include: {
        features: { include: { feature: true } },
      },
    });

    if (!group) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    let planId = 0;
    if (group.plan_type === 'CUSTOM') planId = 1;
    if (group.plan_type === 'FULL') planId = 2;

    return reply.send({ ...group, plan_id: planId });
  });

  app.post('/group', { preHandler: [verifyBotKey] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = legacyGroupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_id, group_name } = parsed.data;

    await prisma.group.upsert({
      where: { group_wid: group_id },
      update: {
        ...(group_name ? { name: group_name } : {}),
      },
      create: {
        group_wid: group_id,
        name: group_name || group_id,
        claim_code: generateClaimCode(),
        plan_type: 'FREE',
      },
    });

    return reply.status(201).send({ success: true });
  });

  app.post('/group/name', { preHandler: [verifyBotKey] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = legacyGroupNameSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_id, group_name } = parsed.data;

    const group = await prisma.group.findUnique({ where: { group_wid: group_id } });
    if (!group) {
      await prisma.group.create({
        data: {
          group_wid: group_id,
          name: group_name,
          claim_code: generateClaimCode(),
          plan_type: 'FREE',
        },
      });
    } else {
      await prisma.group.update({
        where: { group_wid: group_id },
        data: { name: group_name },
      });
    }

    return reply.send({ success: true });
  });

  app.get('/verify_plan/:group_id', { preHandler: [verifyBotKey] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { group_id } = request.params as { group_id: string };

    let group = await prisma.group.findUnique({ where: { group_wid: group_id } });
    if (!group) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    if (group.plan_type !== 'FREE' && group.plan_expires_at && group.plan_expires_at < new Date()) {
      group = await prisma.group.update({
        where: { id: group.id },
        data: {
          plan_type: 'FREE',
          plan_expires_at: null,
        },
      });
    }

    let planId = 0;
    if (group.plan_type === 'CUSTOM') planId = 1;
    if (group.plan_type === 'FULL') planId = 2;

    return reply.send({ plan_type: group.plan_type, plan_id: planId });
  });

  app.get('/usage', { preHandler: [verifyBotKey] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = usageQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { command, group_id } = parsed.data;
    if (!group_id) {
      return reply.send({ message: 'Comando atualizado com sucesso!' });
    }

    const group = await prisma.group.findUnique({ where: { group_wid: group_id } });
    if (group) {
      let feature = await prisma.feature.findUnique({ where: { slug: command } });
      if (!feature) {
        feature = await prisma.feature.create({
          data: {
            slug: command,
            name: command,
            category: 'Geral',
            is_free_by_default: true,
            free_monthly_limit: 5,
          },
        });
      }

      const period = getCurrentPeriod();
      await prisma.groupUsage.upsert({
        where: {
          group_id_feature_slug_period: {
            group_id: group.id,
            feature_slug: feature.slug,
            period,
          },
        },
        update: {
          used_count: { increment: 1 },
        },
        create: {
          group_id: group.id,
          feature_slug: feature.slug,
          period,
          used_count: 1,
        },
      });
    }

    return reply.send({ message: 'Comando atualizado com sucesso!' });
  });
}
