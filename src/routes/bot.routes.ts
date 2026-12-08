import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma, getCurrentPeriod } from '../lib/prisma.js';
import { ClaimError, issueClaimCode, linkPlaceholderToGroup, recoverGroup } from '../lib/claims.js';
import { findOrCreateGroupByWid, planIdOf } from '../lib/groups.js';
import { verifyBotKey } from '../middlewares/auth.js';

const authorizeSchema = z.object({
  group_wid: z.string(),
  group_name: z.string().optional(),
  command_slug: z.string(),
});

const planSchema = z.object({
  group_wid: z.string(),
  group_name: z.string().optional(),
});

const claimSchema = z.object({
  group_wid: z.string(),
  group_name: z.string().optional(),
  claim_code: z.string().optional(),
});

export async function botRoutes(app: FastifyInstance) {
  // Todas as rotas deste plugin exigem a chave do bot.
  app.addHook('preHandler', verifyBotKey);

  /**
   * Consulta o plano do grupo SEM contabilizar uso de nenhum comando.
   * Usado por -comprar / -ajuda.
   */
  app.post('/bot/plan', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = planSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const group = await findOrCreateGroupByWid(parsed.data.group_wid, parsed.data.group_name);

    return reply.send({
      group_id: group.id,
      plan_type: group.plan_type,
      plan_id: planIdOf(group.plan_type),
      plan_expires_at: group.plan_expires_at,
    });
  });

  app.post('/bot/authorize', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = authorizeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_wid, group_name, command_slug } = parsed.data;

    const group = await findOrCreateGroupByWid(group_wid, group_name);

    let feature = await prisma.feature.findUnique({ where: { slug: command_slug } });
    if (!feature) {
      request.log.warn(
        { command_slug },
        'Comando sem cadastro na tabela features — criado com limite padrão. Rode o seed para sincronizar.'
      );
      await prisma.feature.createMany({
        data: [{ slug: command_slug, name: command_slug, category: 'Geral', is_free_by_default: true, free_monthly_limit: 5 }],
        skipDuplicates: true,
      });
      feature = await prisma.feature.findUniqueOrThrow({ where: { slug: command_slug } });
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
        plan_type: group.plan_type,
        message: '🚫 Esse comando está desligado neste grupo. Quem cuida do grupo no site pode ligar de novo!',
      });
    }

    const period = getCurrentPeriod();
    let limit: number | null;
    if (group.plan_type === 'FULL') {
      limit = null;
    } else if (groupFeature?.paid_until && groupFeature.paid_until > new Date()) {
      // Módulo comprado avulso. Estar ligado no painel (is_enabled) não basta: precisa estar pago.
      limit = groupFeature.custom_monthly_limit;
    } else {
      limit = feature.free_monthly_limit;
    }

    if (limit === 0) {
      return reply.send({
        allowed: false,
        reason: 'PLAN_REQUIRED',
        plan_type: group.plan_type,
        limit: 0,
        used: 0,
        message: '🔒 Esse comando é só para grupos assinantes. Manda `-comprar` para liberar!',
      });
    }

    // Confere e conta numa operação só: senão, vários comandos ao mesmo tempo passariam todos do limite.
    const usageKey = { group_id: group.id, feature_slug: feature.slug, period };
    await prisma.groupUsage.createMany({ data: [usageKey], skipDuplicates: true });
    const { count } = await prisma.groupUsage.updateMany({
      where: { ...usageKey, ...(limit !== null ? { used_count: { lt: limit } } : {}) },
      data: { used_count: { increment: 1 } },
    });

    if (count === 0) {
      return reply.send({
        allowed: false,
        reason: 'LIMIT_REACHED',
        plan_type: group.plan_type,
        limit,
        used: limit,
        message: `⚠️ O grupo já usou *${feature.name}* ${limit} ${limit === 1 ? 'vez' : 'vezes'} este mês, que é o limite. Manda \`-comprar\` para usar à vontade!`,
      });
    }

    return reply.send({ allowed: true, plan_type: group.plan_type, limit });
  });

  /** Devolve um uso para a cota: o bot chama quando o comando autorizado falhou. */
  app.post('/bot/refund', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = authorizeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { count } = await prisma.groupUsage.updateMany({
      where: {
        group: { group_wid: parsed.data.group_wid },
        feature_slug: parsed.data.command_slug,
        period: getCurrentPeriod(),
        used_count: { gt: 0 },
      },
      data: { used_count: { decrement: 1 } },
    });
    return reply.send({ refunded: count > 0 });
  });

  app.post('/bot/recover', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = planSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { claim_code, group_id, previous_owner_id } = await recoverGroup(parsed.data.group_wid, parsed.data.group_name);
    // Trilha de auditoria: permite desfazer manualmente se houver disputa.
    request.log.warn({ group_id, previous_owner_id }, 'Grupo recuperado pelos admins do WhatsApp');

    return reply.send({ claim_code });
  });

  app.post('/bot/claim', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = claimSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_wid, group_name, claim_code } = parsed.data;

    try {
      if (claim_code) {
        await linkPlaceholderToGroup(claim_code.toUpperCase(), group_wid, group_name);
        return reply.send({ linked: true });
      }

      const newCode = await issueClaimCode(group_wid, group_name);
      return reply.send({ linked: false, claim_code: newCode });
    } catch (err) {
      if (err instanceof ClaimError) return reply.status(err.status).send({ error: err.message });
      throw err;
    }
  });
}
