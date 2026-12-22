import { Feature } from '@prisma/client';
import { FULL_PLAN_PRICE } from './pricing.js';

const brl = (value: number) => `R$ ${value.toFixed(2).replace('.', ',')}`;

/** Link de pagamento do grupo. Com `slug`, a página já abre com aquele módulo escolhido. */
function paymentLink(groupId: string, slug?: string): string {
  const site = (process.env.FRONTEND_URL || 'https://www.minkbot.com.br').replace(/\/+$/, '');
  return `${site}/payment/${groupId}${slug ? `?modulo=${encodeURIComponent(slug)}` : ''}`;
}

/** Oferta com preço e link: o módulo que a pessoa acabou de tentar usar ou, se ele não é vendido avulso, o Full. */
function offer(groupId: string, feature: Feature): string {
  if (feature.addon_price <= 0) {
    return `Libera *tudo* pro grupo inteiro por *${brl(FULL_PLAN_PRICE)}/mês*:\n${paymentLink(groupId)}`;
  }
  return `Libera sem limite mensal pro grupo inteiro por *${brl(feature.addon_price)}/mês*:\n${paymentLink(groupId, feature.slug)}`;
}

export function limitReachedMessage(groupId: string, feature: Feature, limit: number): string {
  const usos = limit === 1 ? 'O uso grátis' : `Os ${limit} usos grátis`;
  return `😭 ${usos} de *${feature.name}* deste mês ${limit === 1 ? 'acabou' : 'acabaram'}!\n\n${offer(groupId, feature)}`;
}

export function planRequiredMessage(groupId: string, feature: Feature): string {
  return `🔒 *${feature.name}* é só para grupos assinantes.\n\n${offer(groupId, feature)}`;
}
