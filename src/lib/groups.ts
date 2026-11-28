import { Group } from '@prisma/client';
import { prisma, generateClaimCode } from './prisma.js';

/** Busca o grupo pelo WID do WhatsApp; cria (FREE) se não existir e atualiza o nome se mudou. */
export async function findOrCreateGroupByWid(group_wid: string, group_name?: string): Promise<Group> {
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

  return expirePlanIfNeeded(group);
}

/** Rebaixa para FREE um plano pago que já venceu. */
export async function expirePlanIfNeeded(group: Group): Promise<Group> {
  if (group.plan_type !== 'FREE' && group.plan_expires_at && group.plan_expires_at < new Date()) {
    return prisma.group.update({
      where: { id: group.id },
      data: { plan_type: 'FREE', plan_expires_at: null },
    });
  }
  return group;
}

export function planIdOf(planType: Group['plan_type']): number {
  if (planType === 'FULL') return 2;
  if (planType === 'CUSTOM') return 1;
  return 0;
}
