import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma, getCurrentPeriod, generateClaimCode } from '../lib/prisma.js';

const authorizeSchema = z.object({
  group_wid: z.string(),
  group_name: z.string().optional(),
  command_slug: z.string(),
});

const claimSchema = z.object({
  group_wid: z.string(),
  group_name: z.string().optional(),
  claim_code: z.string().optional(),
});

export async function botRoutes(app: FastifyInstance) {
  app.post('/bot/authorize', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = authorizeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_wid, group_name, command_slug } = parsed.data;

    let group = await prisma.group.findUnique({
      where: { group_wid },
      include: { features: true },
    });

    if (!group) {
      group = await prisma.group.create({
        data: {
          group_wid,
          name: group_name || group_wid,
          claim_code: generateClaimCode(),
          plan_type: 'FREE',
        },
        include: { features: true },
      });
    } else if (group_name && group.name !== group_name) {
      group = await prisma.group.update({
        where: { id: group.id },
        data: { name: group_name },
        include: { features: true },
      });
    }

    if (group.plan_type !== 'FREE' && group.plan_expires_at && group.plan_expires_at < new Date()) {
      group = await prisma.group.update({
        where: { id: group.id },
        data: {
          plan_type: 'FREE',
          plan_expires_at: null,
        },
        include: { features: true },
      });
    }

    let feature = await prisma.feature.findUnique({ where: { slug: command_slug } });
    if (!feature) {
      feature = await prisma.feature.create({
        data: {
          slug: command_slug,
          name: command_slug,
          category: 'Geral',
          is_free_by_default: true,
          free_monthly_limit: 5,
        },
      });
    }

    const groupFeature = await prisma.groupFeature.findUnique({
      where: {
        group_id_feature_slug: {
          group_id: group.id,
          feature_slug: feature.slug,
        },
      },
    });

    if (groupFeature && !groupFeature.is_enabled) {
      return reply.send({
        allowed: false,
        reason: 'FEATURE_DISABLED',
        message: '🚫 Esta funcionalidade foi desativada para este grupo no painel do MinkBot.',
      });
    }

    const period = getCurrentPeriod();
    const usage = await prisma.groupUsage.findUnique({
      where: {
        group_id_feature_slug_period: {
          group_id: group.id,
          feature_slug: feature.slug,
          period,
        },
      },
    });

    const currentUsed = usage ? usage.used_count : 0;

    let limit: number | null = 5;
    if (group.plan_type === 'FULL') {
      limit = null;
    } else if (group.plan_type === 'CUSTOM') {
      if (groupFeature && groupFeature.is_enabled) {
        limit = groupFeature.custom_monthly_limit ?? null;
      } else {
        limit = feature.free_monthly_limit;
      }
    } else {
      limit = feature.free_monthly_limit;
    }

    if (limit === 0) {
      return reply.send({
        allowed: false,
        reason: 'PLAN_REQUIRED',
        limit: 0,
        used: currentUsed,
        message: '🔒 Este comando é exclusivo para grupos assinantes! Digite `-comprar` para liberar.',
      });
    }

    if (limit !== null && currentUsed >= limit) {
      return reply.send({
        allowed: false,
        reason: 'LIMIT_REACHED',
        limit,
        used: currentUsed,
        message: `⚠️ O grupo atingiu o limite gratuito de *${limit} usos/mês* para o comando *${feature.name}*. Digite \`-comprar\` para liberar o uso ilimitado!`,
      });
    }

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

    return reply.send({
      allowed: true,
      plan_type: group.plan_type,
      used: currentUsed + 1,
      limit,
      remaining: limit !== null ? Math.max(0, limit - (currentUsed + 1)) : null,
    });
  });

  app.post('/bot/claim', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = claimSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_wid, group_name, claim_code } = parsed.data;

    if (claim_code) {
      const codeUpper = claim_code.toUpperCase();
      const pendingGroup = await prisma.group.findUnique({ where: { claim_code: codeUpper } });
      if (pendingGroup) {
        if (pendingGroup.group_wid && pendingGroup.group_wid !== group_wid) {
          // Merge or update group_wid
          const existingRealGroup = await prisma.group.findUnique({ where: { group_wid } });
          if (existingRealGroup) {
            // Transfer owner / plan if needed, delete old placeholder or merge
            await prisma.group.update({
              where: { id: existingRealGroup.id },
              data: {
                owner_id: pendingGroup.owner_id || existingRealGroup.owner_id,
                plan_type: pendingGroup.plan_type !== 'FREE' ? pendingGroup.plan_type : existingRealGroup.plan_type,
                plan_expires_at: pendingGroup.plan_expires_at || existingRealGroup.plan_expires_at,
              },
            });
            await prisma.group.delete({ where: { id: pendingGroup.id } });
            const updated = await prisma.group.findUnique({ where: { group_wid } });
            return reply.send({ linked: true, claim_code: codeUpper, group: updated });
          } else {
            const updated = await prisma.group.update({
              where: { id: pendingGroup.id },
              data: {
                group_wid,
                name: group_name || pendingGroup.name,
              },
            });
            return reply.send({ linked: true, claim_code: codeUpper, group: updated });
          }
        } else {
          const updated = await prisma.group.update({
            where: { id: pendingGroup.id },
            data: {
              group_wid,
              name: group_name || pendingGroup.name,
            },
          });
          return reply.send({ linked: true, claim_code: codeUpper, group: updated });
        }
      } else {
        return reply.status(404).send({ error: 'Código de vinculação inválido ou não encontrado.' });
      }
    }

    let group = await prisma.group.findUnique({ where: { group_wid } });
    if (!group) {
      group = await prisma.group.create({
        data: {
          group_wid,
          name: group_name || group_wid,
          claim_code: generateClaimCode(),
          plan_type: 'FREE',
        },
      });
    } else if (group_name && group.name !== group_name) {
      group = await prisma.group.update({
        where: { id: group.id },
        data: { name: group_name },
      });
    }

    if (!group.claim_code) {
      group = await prisma.group.update({
        where: { id: group.id },
        data: { claim_code: generateClaimCode() },
      });
    }

    return reply.send({ linked: false, claim_code: group.claim_code, group });
  });
}
