import { FastifyBaseLogger } from 'fastify';
import { Group, Payment, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { PLAN_DURATION_MS } from '../lib/pricing.js';
import { getPixCharge } from './efi.service.js';

/** Cobranças Pix expiram em 1h na Efí (calendario.expiracao = 3600). */
const CHARGE_TTL_MS = 65 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 60 * 1000;
/** Depois disso desiste de uma cobrança que a Efí não consegue informar (ex.: criada em outro ambiente). */
const RECONCILE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Evita consultar a Efí a cada poll do site. */
const STATUS_CHECK_INTERVAL_MS = 15 * 1000;
const lastCheck = new Map<string, number>();

export function canCheckNow(paymentId: string): boolean {
  const now = Date.now();
  if (now - (lastCheck.get(paymentId) ?? 0) < STATUS_CHECK_INTERVAL_MS) return false;
  if (lastCheck.size > 1000) {
    for (const [id, at] of lastCheck) if (now - at >= STATUS_CHECK_INTERVAL_MS) lastCheck.delete(id);
  }
  lastCheck.set(paymentId, now);
  return true;
}

/** Consultas em andamento: quem pedir o mesmo pagamento espera a mesma resposta, sem outra chamada à Efí. */
const inFlight = new Map<string, Promise<Payment>>();

export function confirmPayment(payment: Payment, log: FastifyBaseLogger): Promise<Payment> {
  const current = inFlight.get(payment.id);
  if (current) return current;
  const promise = checkAndConfirm(payment, log).finally(() => inFlight.delete(payment.id));
  inFlight.set(payment.id, promise);
  return promise;
}

/**
 * Confirma o pagamento consultando a Efí e, se estiver pago, aprova e libera o plano.
 * Idempotente: webhook, polling do site e reconciliação podem chamar ao mesmo tempo.
 */
async function checkAndConfirm(payment: Payment, log: FastifyBaseLogger): Promise<Payment> {
  if (payment.status !== 'PENDING' || !payment.external_id) return payment;

  const charge = await getPixCharge(payment.external_id);

  if (charge.status !== 'CONCLUIDA') {
    const expired =
      charge.status.startsWith('REMOVIDA') || Date.now() - payment.created_at.getTime() > CHARGE_TTL_MS;
    if (!expired) return payment;
    await prisma.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
  } else if (charge.amount + 0.001 < payment.amount) {
    log.error({ paymentId: payment.id, expected: payment.amount, got: charge.amount }, 'Valor pago menor que o cobrado');
    await prisma.payment.updateMany({
      where: { id: payment.id, status: 'PENDING' },
      data: { status: 'FAILED', error_code: 'AMOUNT_MISMATCH', error_message: 'Valor pago menor que o cobrado' },
    });
  } else if (await approvePayment(payment.id)) {
    log.info({ paymentId: payment.id, groupId: payment.group_id }, 'Pagamento aprovado');
  }

  return (await prisma.payment.findUnique({ where: { id: payment.id } })) ?? payment;
}

/**
 * Aprova o pagamento e libera o plano na mesma transação: se algo falhar no meio, o pagamento
 * continua PENDING e a reconciliação tenta de novo. Devolve false se outro processo já aprovou.
 */
async function approvePayment(paymentId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: paymentId, status: 'PENDING' },
      data: { status: 'APPROVED', paid_at: new Date() },
    });
    if (count === 0) return false;

    // Relê: o pagamento pode ter mudado de grupo (-vincular) enquanto a Efí respondia.
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });

    // Trava o grupo: dois pagamentos simultâneos não podem somar os 30 dias sobre o mesmo vencimento.
    await tx.$queryRaw`SELECT id FROM groups WHERE id = ${payment.group_id} FOR UPDATE`;
    const group = await tx.group.findUniqueOrThrow({ where: { id: payment.group_id } });

    if (payment.plan_type === 'FULL') {
      await grantFullPlan(tx, group);
    } else {
      const slugs = Array.isArray(payment.selected_features)
        ? payment.selected_features.filter((slug): slug is string => typeof slug === 'string')
        : [];
      await grantModules(tx, group, slugs);
    }
    return true;
  });
}

const plus30Days = (date: Date) => new Date(date.getTime() + PLAN_DURATION_MS);

/** FULL ativo agora. Vencimento nulo = cortesia sem prazo. */
function hasActiveFull(group: Group, now: Date): boolean {
  return group.plan_type === 'FULL' && (!group.plan_expires_at || group.plan_expires_at > now);
}

/**
 * FULL: 30 dias a partir de agora, ou do vencimento se já for FULL. O tempo de um CUSTOM nunca vira tempo de
 * FULL; em vez disso, os módulos avulsos ficam pausados e voltam com os dias que faltavam.
 */
async function grantFullPlan(tx: Prisma.TransactionClient, group: Group): Promise<void> {
  const now = new Date();
  if (hasActiveFull(group, now) && !group.plan_expires_at) return;

  const start = hasActiveFull(group, now) ? group.plan_expires_at! : now;
  await tx.group.update({
    where: { id: group.id },
    data: { plan_type: 'FULL', plan_expires_at: plus30Days(start) },
  });

  const paidModules = await tx.groupFeature.findMany({ where: { group_id: group.id, paid_until: { gt: now } } });
  for (const { id, paid_until } of paidModules) {
    await tx.groupFeature.update({ where: { id }, data: { paid_until: plus30Days(paid_until!) } });
  }
}

/**
 * CUSTOM: 30 dias só para os módulos comprados, cada um com seu vencimento. Se o grupo está no FULL, os dias
 * começam a contar quando ele acabar (e nunca estendem o FULL).
 */
async function grantModules(tx: Prisma.TransactionClient, group: Group, slugs: string[]): Promise<void> {
  const now = new Date();
  const isFull = hasActiveFull(group, now);

  const features = await tx.feature.findMany({ where: { slug: { in: slugs } }, select: { slug: true } });
  for (const { slug } of features) {
    const where = { group_id_feature_slug: { group_id: group.id, feature_slug: slug } };
    const current = await tx.groupFeature.findUnique({ where });
    const start = Math.max(
      now.getTime(),
      current?.paid_until?.getTime() ?? 0,
      isFull ? group.plan_expires_at?.getTime() ?? 0 : 0
    );
    const data = { is_enabled: true, paid_until: plus30Days(new Date(start)) };
    await tx.groupFeature.upsert({ where, update: data, create: { group_id: group.id, feature_slug: slug, ...data } });
  }

  if (!isFull) {
    const { _max } = await tx.groupFeature.aggregate({ where: { group_id: group.id }, _max: { paid_until: true } });
    await tx.group.update({ where: { id: group.id }, data: { plan_type: 'CUSTOM', plan_expires_at: _max.paid_until } });
  }
}

const RECONCILE_BATCH = 100;
const RECONCILE_CONCURRENCY = 5;
const nextCheck = new Map<string, number>();

/** Pix recente é conferido todo minuto; quanto mais antigo, menos chance de ser pago e mais espaçado. */
function reconcileDelay(payment: Payment): number {
  const minutes = (Date.now() - payment.created_at.getTime()) / 60_000;
  if (minutes < 15) return 0;
  return (minutes < 70 ? 3 : 60) * 60_000;
}

/**
 * Confere na Efí os Pix pendentes. É o que garante o plano de quem paga e fecha a página.
 * Os mais novos primeiro e em lotes: muitas cobranças abandonadas não podem atrasar quem acabou de pagar.
 */
async function reconcilePendingPayments(log: FastifyBaseLogger): Promise<void> {
  const pending = await prisma.payment.findMany({
    where: {
      status: 'PENDING',
      external_id: { not: null },
      created_at: { gte: new Date(Date.now() - RECONCILE_MAX_AGE_MS) },
    },
    orderBy: { created_at: 'desc' },
    take: 1000,
  });

  const ids = new Set(pending.map((p) => p.id));
  for (const id of nextCheck.keys()) if (!ids.has(id)) nextCheck.delete(id);

  const queue = pending.filter((p) => (nextCheck.get(p.id) ?? 0) <= Date.now()).slice(0, RECONCILE_BATCH);
  const worker = async () => {
    for (let payment = queue.shift(); payment; payment = queue.shift()) {
      try {
        await confirmPayment(payment, log);
      } catch (err: any) {
        log.warn({ paymentId: payment.id, reason: err?.message }, 'Reconciliação: não foi possível confirmar o pagamento');
      }
      nextCheck.set(payment.id, Date.now() + reconcileDelay(payment));
    }
  };
  await Promise.all(Array.from({ length: RECONCILE_CONCURRENCY }, worker));
}

/** Roda a reconciliação ao subir (pega o que foi pago com a API fora do ar) e depois a cada minuto. */
export function startPaymentReconciler(log: FastifyBaseLogger): void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await reconcilePendingPayments(log);
    } catch (err) {
      log.error({ err }, 'Falha na reconciliação de pagamentos');
    } finally {
      running = false;
    }
  };

  void run();
  setInterval(run, RECONCILE_INTERVAL_MS).unref();
}
