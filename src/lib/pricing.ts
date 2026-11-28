import { prisma } from './prisma.js';

/** Preço mensal do plano FULL (ilimitado). Fonte única de verdade para cobranças. */
export const FULL_PLAN_PRICE = 39.9;

/** Duração de um plano pago após aprovação do pagamento. */
export const PLAN_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

export type PaidPlan = 'CUSTOM' | 'FULL';

/**
 * Calcula o valor da cobrança no servidor — o valor enviado pelo cliente nunca é usado.
 * CUSTOM = soma dos add-ons selecionados (limitada ao preço do FULL).
 */
export async function computePlanAmount(planType: PaidPlan, selectedFeatures: string[] = []) {
  if (planType === 'FULL') {
    return { amount: FULL_PLAN_PRICE, planType: 'FULL' as PaidPlan, features: [] as string[] };
  }

  const slugs = [...new Set(selectedFeatures)];
  const features = await prisma.feature.findMany({ where: { slug: { in: slugs } } });
  const paidFeatures = features.filter((f) => f.addon_price > 0);

  if (paidFeatures.length === 0) {
    throw new Error('Selecione ao menos um módulo pago para o plano personalizado.');
  }

  const subtotal = paidFeatures.reduce((sum, f) => sum + f.addon_price, 0);
  if (subtotal >= FULL_PLAN_PRICE) {
    // Mais barato levar o FULL: cobra o FULL e libera tudo.
    return { amount: FULL_PLAN_PRICE, planType: 'FULL' as PaidPlan, features: [] as string[] };
  }

  return {
    amount: Math.round(subtotal * 100) / 100,
    planType: 'CUSTOM' as PaidPlan,
    features: paidFeatures.map((f) => f.slug),
  };
}
