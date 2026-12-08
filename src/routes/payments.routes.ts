import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { computePlanAmount } from '../lib/pricing.js';
import { createPixCharge } from '../services/efi.service.js';
import { canCheckNow, confirmPayment } from '../services/payments.service.js';
import { withLock } from '../lib/lock.js';
import { safeEqual } from '../lib/safeEqual.js';
import { findSessionUserId } from '../lib/session.js';
import { cpfField, featureSlug, text } from '../lib/validation.js';
import { publicPaymentSelect } from '../lib/payments.js';
import { limits } from '../lib/rateLimit.js';
import { verifyJwt } from '../middlewares/auth.js';

// Obs.: `amount` e `user_id` não são aceitos do cliente — o valor é calculado no servidor.
const paymentSchema = z.object({
  group_id: z.string().max(100),
  plan_type: z.enum(['CUSTOM', 'FULL']).optional(),
  payer_name: text(3, 120),
  payer_document: cpfField,
  selected_features: z.array(featureSlug).max(100).optional(),
});

/** Um Pix vale 1h. Só reaproveita o que ainda dá tempo de pagar. */
const REUSE_WINDOW_MS = 50 * 60 * 1000;
/** Cobranças por grupo nessa janela. Sem isso, um robô abriria milhares e atrasaria a confirmação de quem paga. */
const MAX_ATTEMPTS_PER_GROUP = 10;
const MAX_ATTEMPTS_OWNER = 20;
const MAX_WEBHOOK_TXIDS = 50;

const webhookSchema = z.object({
  pix: z
    .array(
      z.object({
        txid: z.string().max(100).optional(),
      }).passthrough()
    )
    .optional(),
});

export async function paymentsRoutes(app: FastifyInstance) {
  app.post('/payments/pix', { config: limits.createPix }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = paymentSchema.safeParse(request.body);
    if (!parsed.success) {
      const badCpf = parsed.error.issues.some((issue) => issue.path[0] === 'payer_document');
      return reply.status(400).send({ error: badCpf ? 'CPF inválido. Confira os números.' : 'Dados inválidos. Confira o nome e o CPF.' });
    }

    const { group_id, plan_type, payer_name, payer_document, selected_features } = parsed.data;

    // Rota pública (link do -comprar), mas se vier logado vincula o pagamento ao usuário.
    const userId = await findSessionUserId(request);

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

    // Um Pix por vez em cada grupo: senão, pedidos simultâneos passariam todos pela checagem abaixo.
    return withLock(group.id, async () => {
      const recent = await prisma.payment.findMany({
        where: {
          group_id: group.id,
          status: { in: ['PENDING', 'FAILED'] },
          created_at: { gte: new Date(Date.now() - REUSE_WINDOW_MS) },
        },
        orderBy: { created_at: 'desc' },
      });

      // A mesma pessoa pedindo a mesma coisa de novo: devolve o Pix que já está aberto.
      const features = pricing.features.slice().sort().join();
      const reusable = recent.find(
        (p) =>
          p.status === 'PENDING' &&
          p.pix_copy_paste &&
          p.payer_document === payer_document &&
          p.payer_name === payer_name &&
          p.plan_type === pricing.planType &&
          p.amount === pricing.amount &&
          (Array.isArray(p.selected_features) ? [...p.selected_features].sort().join() : '') === features
      );
      if (reusable) {
        return reply.status(201).send({
          payment_id: reusable.id,
          status: reusable.status,
          amount: reusable.amount,
          plan_type: reusable.plan_type,
          pix_copy_paste: reusable.pix_copy_paste,
        });
      }

      const isOwner = userId !== null && userId === group.owner_id;
      if (recent.length >= (isOwner ? MAX_ATTEMPTS_OWNER : MAX_ATTEMPTS_PER_GROUP)) {
        return reply.status(429).send({ error: 'Este grupo já tem muitos Pix em aberto. Pague um deles ou tente de novo mais tarde.' });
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
            payer_document,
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

        // O motivo técnico fica no banco e no log, nunca na resposta.
        return reply.status(400).send({
          error:
            err?.response?.status === 400
              ? 'Não conseguimos gerar o Pix. Confira o nome e o CPF e tente de novo.'
              : 'Não conseguimos gerar o Pix agora. Tente de novo em alguns minutos.',
          payment_id: failedPayment.id,
        });
      }
    });
  });

  /**
   * Webhook da Efí. O corpo NÃO é confiável: cada txid é confirmado consultando a cobrança na Efí.
   * É só um atalho: sem ele, a reconciliação confirma o pagamento em até 1 minuto.
   * A Efí acrescenta "/pix" à URL cadastrada, por isso as duas rotas.
   * Se EFI_WEBHOOK_SECRET estiver definido, cadastre a URL com ?hmac=<segredo>&ignorar= (o "ignorar=" evita o "/pix").
   */
  const webhookHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const secret = process.env.EFI_WEBHOOK_SECRET;
    if (secret) {
      // Sem o "ignorar=", o "/pix" da Efí vem grudado no fim do hmac.
      const provided = (request.query as Record<string, string | undefined>)?.hmac?.replace(/\/pix$/, '');
      if (!safeEqual(provided ?? '', secret)) {
        request.log.warn('Webhook Efí rejeitado: hmac inválido');
        return reply.status(401).send({ error: 'unauthorized' });
      }
    }

    const parsed = webhookSchema.safeParse(request.body);
    if (!parsed.success || !parsed.data.pix) {
      return reply.send({ success: true });
    }

    const txids = new Set(parsed.data.pix.flatMap((p) => p.txid ?? []));
    for (const txid of [...txids].slice(0, MAX_WEBHOOK_TXIDS)) {
      const payment = await prisma.payment.findUnique({ where: { external_id: txid } });
      // Sem segredo configurado, qualquer um pode chamar: limita as consultas à Efí.
      if (payment?.status !== 'PENDING' || (!secret && !canCheckNow(payment.id))) continue;
      try {
        await confirmPayment(payment, request.log);
      } catch (err) {
        request.log.error({ err, txid }, 'Falha ao confirmar pagamento na Efí');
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

    if (payment.status === 'PENDING' && canCheckNow(payment.id)) {
      try {
        payment = await confirmPayment(payment, request.log);
      } catch (err) {
        request.log.warn({ err, paymentId: payment.id }, 'Não foi possível consultar a cobrança na Efí');
      }
    }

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
      select: { ...publicPaymentSelect, group: { select: { id: true, name: true } } },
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
      select: publicPaymentSelect,
      orderBy: { created_at: 'desc' },
    });

    return reply.send({ payments });
  });
}
