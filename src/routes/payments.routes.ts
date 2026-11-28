import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { createPixCharge } from '../services/efi.service.js';
import { verifyJwt } from '../middlewares/auth.js';

const paymentSchema = z.object({
  group_id: z.string(),
  user_id: z.string().optional(),
  plan_type: z.enum(['CUSTOM', 'FULL']).optional(),
  amount: z.number().optional(),
  payer_name: z.string(),
  payer_document: z.string(),
  selected_features: z.array(z.string()).optional(),
});

const webhookSchema = z.object({
  pix: z.array(
    z.object({
      txid: z.string(),
      valor: z.string(),
      horario: z.string(),
    })
  ).optional(),
});

export async function paymentsRoutes(app: FastifyInstance) {
  app.post('/payments/pix', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = paymentSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { group_id, user_id, plan_type, amount, payer_name, payer_document, selected_features } = parsed.data;

    let group = await prisma.group.findFirst({
      where: {
        OR: [{ id: group_id }, { group_wid: group_id }],
      },
    });

    if (!group) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    const finalAmount = amount !== undefined ? amount : 4.90;
    const finalPlanType = plan_type || 'FULL';

    try {
      const charge = await createPixCharge({
        amount: finalAmount,
        cpf: payer_document,
        fullName: payer_name,
        description: `Assinatura MinkBot - Grupo ${group.name}`,
      });

      const payment = await prisma.payment.create({
        data: {
          group_id: group.id,
          user_id: user_id || group.owner_id,
          amount: finalAmount,
          plan_type: finalPlanType,
          status: 'PENDING',
          external_id: charge.txid,
          pix_copy_paste: charge.pixCopyPaste,
          raw_response: charge.raw,
          selected_features: selected_features ?? undefined,
        },
      });

      return reply.status(201).send({
        payment,
        pix_copy_paste: charge.pixCopyPaste,
        raw: charge.raw,
      });
    } catch (err: any) {
      const errCode = String(err?.response?.status || err?.code || 'EFI_ERROR');
      const errMsg = err?.response?.data?.mensagem || err?.message || 'Erro ao gerar cobrança Pix';
      const rawErr = err?.response?.data || { message: err?.message };

      const failedPayment = await prisma.payment.create({
        data: {
          group_id: group.id,
          user_id: user_id || group.owner_id,
          amount: finalAmount,
          plan_type: finalPlanType,
          status: 'FAILED',
          error_code: errCode,
          error_message: errMsg,
          raw_response: rawErr,
          selected_features: selected_features ?? undefined,
        },
      });

      return reply.status(400).send({
        error: 'Falha ao processar pagamento',
        payment_id: failedPayment.id,
        details: failedPayment.error_message,
      });
    }
  });

  app.post('/payments/webhook/efi', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = webhookSchema.safeParse(request.body);
    if (!parsed.success || !parsed.data.pix) {
      return reply.send({ success: true });
    }

    for (const p of parsed.data.pix) {
      const txid = p.txid;
      if (!txid) continue;

      const payment = await prisma.payment.findUnique({
        where: { external_id: txid },
      });

      if (!payment || payment.status === 'APPROVED') continue;

      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'APPROVED',
          paid_at: new Date(),
        },
      });

      await prisma.group.update({
        where: { id: payment.group_id },
        data: {
          plan_type: payment.plan_type,
          plan_expires_at: expiresAt,
        },
      });

      if (payment.selected_features && Array.isArray(payment.selected_features)) {
        const slugs = payment.selected_features.filter((slug): slug is string => typeof slug === 'string');
        for (const slug of slugs) {
          const feature = await prisma.feature.findUnique({ where: { slug } });
          if (feature) {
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
      }
    }

    return reply.send({ success: true });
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

  app.get('/payments/group/:group_id', async (request: FastifyRequest, reply: FastifyReply) => {
    const { group_id } = request.params as { group_id: string };

    const group = await prisma.group.findFirst({
      where: {
        OR: [{ id: group_id }, { group_wid: group_id }],
      },
    });

    if (!group) {
      return reply.status(404).send({ error: 'Grupo não encontrado' });
    }

    const payments = await prisma.payment.findMany({
      where: { group_id: group.id },
      orderBy: { created_at: 'desc' },
    });

    return reply.send({ payments });
  });
}
