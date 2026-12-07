import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { Payment } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { computePlanAmount, PLAN_DURATION_MS } from '../lib/pricing.js';
import { createPixCharge, getPixCharge } from '../services/efi.service.js';
import { verifyJwt } from '../middlewares/auth.js';

// Obs.: `amount` e `user_id` não são aceitos do cliente — o valor é calculado no servidor.
const paymentSchema = z.object({
  group_id: z.string(),
  plan_type: z.enum(['CUSTOM', 'FULL']).optional(),
  payer_name: z.string().min(3),
  payer_document: z.string().min(11),
  selected_features: z.array(z.string()).optional(),
});

const webhookSchema = z.object({
  pix: z
    .array(
      z.object({
        txid: z.string().optional(),
      }).passthrough()
    )
    .optional(),
});

/** Cobranças Pix expiram em 1h na Efí (calendario.expiracao = 3600). */
const CHARGE_TTL_MS = 65 * 60 * 1000;
/** Evita consultar a Efí a cada poll do front. */
const STATUS_CHECK_INTERVAL_MS = 15 * 1000;
const lastEfiCheck = new Map<string, number>();

/**
 * Confirma o pagamento consultando a Efí e, se estiver pago, aprova e libera o plano.
 * Idempotente: pode ser chamado pelo webhook e pelo polling ao mesmo tempo.
 */
async function confirmPayment(payment: Payment, log: FastifyInstance['log']): Promise<Payment> {
  if (payment.status !== 'PENDING' || !payment.external_id) return payment;

  const charge = await getPixCharge(payment.external_id);

  if (charge.status !== 'CONCLUIDA') {
    const expired =
      charge.status.startsWith('REMOVIDA') || Date.now() - payment.created_at.getTime() > CHARGE_TTL_MS;
    if (expired) {
      return prisma.payment.update({ where: { id: payment.id }, data: { status: 'EXPIRED' } });
    }
    return payment;
  }

  if (charge.amount + 0.001 < payment.amount) {
    log.error({ paymentId: payment.id, expected: payment.amount, got: charge.amount }, 'Valor pago menor que o cobrado');
    return prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED', error_code: 'AMOUNT_MISMATCH', error_message: 'Valor pago menor que o cobrado' },
    });
  }

  // Marca como aprovado só se ainda estiver pendente (evita liberar o plano duas vezes).
  const { count } = await prisma.payment.updateMany({
    where: { id: payment.id, status: 'PENDING' },
    data: { status: 'APPROVED', paid_at: new Date() },
  });
  if (count === 0) {
    return (await prisma.payment.findUnique({ where: { id: payment.id } })) ?? payment;
  }

  const group = await prisma.group.findUnique({ where: { id: payment.group_id } });
  if (group) {
    const now = Date.now();
    const currentExpiry = group.plan_expires_at?.getTime() ?? 0;
    const hasActivePlan = group.plan_type !== 'FREE' && currentExpiry > now;
    // Renovação: soma os 30 dias ao vencimento atual em vez de sobrescrever.
    const base = hasActivePlan ? currentExpiry : now;
    // Não rebaixa um FULL ativo para CUSTOM.
    const planType = hasActivePlan && group.plan_type === 'FULL' ? 'FULL' : payment.plan_type;

    await prisma.group.update({
      where: { id: group.id },
      data: {
        plan_type: planType,
        plan_expires_at: new Date(base + PLAN_DURATION_MS),
      },
    });
  }

  if (payment.selected_features && Array.isArray(payment.selected_features)) {
    const slugs = payment.selected_features.filter((slug): slug is string => typeof slug === 'string');
    for (const slug of slugs) {
      const feature = await prisma.feature.findUnique({ where: { slug } });
      if (!feature) continue;
      await prisma.groupFeature.upsert({
        where: {
          group_id_feature_slug: {
            group_id: payment.group_id,
            feature_slug: feature.slug,
          },
        },
        update: { is_enabled: true },
        create: {
          group_id: payment.group_id,
          feature_slug: feature.slug,
          is_enabled: true,
        },
      });
    }
  }

  log.info({ paymentId: payment.id, groupId: payment.group_id }, 'Pagamento aprovado');
  return (await prisma.payment.findUnique({ where: { id: payment.id } })) ?? payment;
}

export async function paymentsRoutes(app: FastifyInstance) {
  app.post('/payments/pix', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = paymentSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_id, plan_type, payer_name, payer_document, selected_features } = parsed.data;

    // Rota pública (link do -comprar), mas se vier logado vincula o pagamento ao usuário.
    let userId: string | null = null;
    try {
      await request.jwtVerify();
      userId = (request.user as any)?.sub ?? null;
    } catch {}

    const group = await prisma.group.findFirst({
      where: {
        OR: [{ id: group_id }, { group_wid: group_id }],
      },
    });

    if (!group) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    let pricing;
    try {
      pricing = await computePlanAmount(plan_type || 'FULL', selected_features);
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }

    try {
      const charge = await createPixCharge({
        amount: pricing.amount,
        cpf: payer_document,
        fullName: payer_name,
        description: `Assinatura MinkBot - Grupo ${group.name}`,
      });

      const payment = await prisma.payment.create({
        data: {
          group_id: group.id,
          user_id: userId || group.owner_id,
          amount: pricing.amount,
          plan_type: pricing.planType,
          status: 'PENDING',
          external_id: charge.txid,
          payer_name,
          payer_document: payer_document.replace(/\D/g, ''),
          pix_copy_paste: charge.pixCopyPaste,
          raw_response: charge.raw,
          selected_features: pricing.features.length ? pricing.features : undefined,
        },
      });

      return reply.status(201).send({
        payment_id: payment.id,
        status: payment.status,
        amount: payment.amount,
        plan_type: payment.plan_type,
        pix_copy_paste: charge.pixCopyPaste,
      });
    } catch (err: any) {
      const errCode = String(err?.response?.status || err?.code || 'EFI_ERROR');
      const errMsg = err?.message || 'Erro ao gerar cobrança Pix';
      const rawErr = err?.response?.data || { message: err?.message };

      request.log.error({ groupId: group.id, errCode, errMsg }, 'Falha ao gerar cobrança Pix');

      const failedPayment = await prisma.payment.create({
        data: {
          group_id: group.id,
          user_id: userId || group.owner_id,
          amount: pricing.amount,
          plan_type: pricing.planType,
          status: 'FAILED',
          payer_name,
          error_code: errCode,
          error_message: errMsg,
          raw_response: rawErr,
          selected_features: pricing.features.length ? pricing.features : undefined,
        },
      });

      return reply.status(400).send({
        error: 'Falha ao processar pagamento',
        payment_id: failedPayment.id,
        details: failedPayment.error_message,
      });
    }
  });

  /**
   * Webhook da Efí. O corpo NÃO é confiável: cada txid é confirmado consultando a cobrança na Efí.
   * A Efí acrescenta "/pix" à URL cadastrada, por isso as duas rotas.
   * Se EFI_WEBHOOK_SECRET estiver definido, a URL cadastrada deve ter ?hmac=<segredo>.
   */
  const webhookHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const secret = process.env.EFI_WEBHOOK_SECRET;
    if (secret) {
      const provided = (request.query as Record<string, string | undefined>)?.hmac;
      if (provided !== secret) {
        request.log.warn('Webhook Efí rejeitado: hmac inválido');
        return reply.status(401).send({ error: 'unauthorized' });
      }
    }

    const parsed = webhookSchema.safeParse(request.body);
    if (!parsed.success || !parsed.data.pix) {
      return reply.send({ success: true });
    }

    for (const p of parsed.data.pix) {
      if (!p.txid) continue;
      const payment = await prisma.payment.findUnique({ where: { external_id: p.txid } });
      if (!payment) continue;
      try {
        await confirmPayment(payment, request.log);
      } catch (err) {
        request.log.error({ err, txid: p.txid }, 'Falha ao confirmar pagamento na Efí');
      }
    }

    return reply.send({ success: true });
  };

  app.post('/payments/webhook/efi', webhookHandler);
  app.post('/payments/webhook/efi/pix', webhookHandler);

  /** Polling do front. Se o webhook ainda não chegou, consulta a Efí (com throttle). */
  app.get('/payments/:id/status', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.status(404).send({ error: 'Pagamento não encontrado' });
    }

    let payment = await prisma.payment.findUnique({ where: { id } });
    if (!payment) {
      return reply.status(404).send({ error: 'Pagamento não encontrado' });
    }

    if (payment.status === 'PENDING') {
      const last = lastEfiCheck.get(payment.id) ?? 0;
      if (Date.now() - last > STATUS_CHECK_INTERVAL_MS) {
        lastEfiCheck.set(payment.id, Date.now());
        try {
          payment = await confirmPayment(payment, request.log);
        } catch (err) {
          request.log.warn({ err, paymentId: payment.id }, 'Não foi possível consultar a cobrança na Efí');
        }
      }
    }
    if (payment.status !== 'PENDING') lastEfiCheck.delete(payment.id);

    return reply.send({
      payment_id: payment.id,
      status: payment.status,
      plan_type: payment.plan_type,
      paid_at: payment.paid_at,
    });
  });

  app.get('/payments', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;

    const userGroups = await prisma.group.findMany({
      where: { owner_id: userId },
      select: { id: true },
    });
    const groupIds = userGroups.map((g) => g.id);

    const payments = await prisma.payment.findMany({
      where: {
        OR: [{ user_id: userId }, { group_id: { in: groupIds } }],
      },
      orderBy: { created_at: 'desc' },
      include: { group: true },
    });

    return reply.send({ payments });
  });

  app.get('/payments/group/:group_id', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const { group_id } = request.params as { group_id: string };

    const group = await prisma.group.findFirst({
      where: {
        OR: [{ id: group_id }, { group_wid: group_id }],
      },
    });

    if (!group || group.owner_id !== userId) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    const payments = await prisma.payment.findMany({
      where: { group_id: group.id },
      orderBy: { created_at: 'desc' },
    });

    return reply.send({ payments });
  });
}
