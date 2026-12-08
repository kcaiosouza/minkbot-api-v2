import { Group } from '@prisma/client';
import { prisma } from './prisma.js';

/** Busca o grupo pelo WID do WhatsApp; cria (FREE) se não existir e atualiza o nome se mudou. */
export async function findOrCreateGroupByWid(group_wid: string, group_name?: string): Promise<Group> {
  let group = await prisma.group.findUnique({ where: { group_wid } });

  if (!group) {
    // skipDuplicates: dois comandos juntos num grupo novo tentam criar ao mesmo tempo.
    await prisma.group.createMany({ data: [{ group_wid, name: group_name || group_wid }], skipDuplicates: true });
    group = await prisma.group.findUniqueOrThrow({ where: { group_wid } });
  } else if (group_name && group.name !== group_name) {
    group = await prisma.group.update({
      where: { id: group.id },
      data: { name: group_name },
    });
  }

  return expirePlanIfNeeded(group);
}

/** Plano pago que venceu: cai para CUSTOM se ainda houver módulo avulso pago, senão para FREE. */
export async function expirePlanIfNeeded(group: Group): Promise<Group> {
  const now = new Date();
  if (group.plan_type === 'FREE' || !group.plan_expires_at || group.plan_expires_at >= now) return group;

  const { _max } = await prisma.groupFeature.aggregate({
    where: { group_id: group.id, paid_until: { gt: now } },
    _max: { paid_until: true },
  });
  // O filtro por vencimento evita desfazer uma renovação aprovada neste mesmo instante.
  await prisma.group.updateMany({
    where: { id: group.id, plan_expires_at: { lt: now } },
    data: _max.paid_until
      ? { plan_type: 'CUSTOM', plan_expires_at: _max.paid_until }
      : { plan_type: 'FREE', plan_expires_at: null },
  });
  return prisma.group.findUniqueOrThrow({ where: { id: group.id } });
}

export function planIdOf(planType: Group['plan_type']): number {
  if (planType === 'FULL') return 2;
  if (planType === 'CUSTOM') return 1;
  return 0;
}
