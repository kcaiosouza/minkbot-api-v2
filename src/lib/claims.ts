import { Group, Prisma } from '@prisma/client';
import { prisma, generateClaimCode } from './prisma.js';
import { findOrCreateGroupByWid } from './groups.js';

/** Erro de vínculo com o status HTTP que a rota deve devolver. */
export class ClaimError extends Error {
  constructor(public status: 404 | 409, message: string) {
    super(message);
    this.name = 'ClaimError';
  }
}

const invalidCode = () => new ClaimError(404, 'Código de vinculação inválido ou já utilizado.');
const alreadyOwned = () => new ClaimError(409, 'Este grupo já está vinculado a outra conta.');

/** Grupos criados no painel têm um WID provisório ("pending_..."); os do WhatsApp são só dígitos e hífen. */
export function isRealGroupWid(wid: string): boolean {
  return /^\d[\d-]*@g\.us$/.test(wid);
}

function isPlanActive(group: Group): boolean {
  return group.plan_type !== 'FREE' && (!group.plan_expires_at || group.plan_expires_at > new Date());
}

/** O plano do placeholder só substitui o do grupo real se for melhor (FULL > CUSTOM, depois vencimento maior). */
function shouldTakePlan(placeholder: Group, real: Group): boolean {
  if (!isPlanActive(placeholder)) return false;
  if (!isPlanActive(real)) return true;
  if (placeholder.plan_type !== real.plan_type) return placeholder.plan_type === 'FULL';
  const expiry = (g: Group) => g.plan_expires_at?.getTime() ?? Infinity;
  return expiry(placeholder) > expiry(real);
}

/**
 * `-vincular` sem código: gera um código novo para o admin colar no painel.
 * Sempre troca o código, invalidando os que já circularam. Grupo com dono não recebe código.
 */
export async function issueClaimCode(group_wid: string, group_name?: string): Promise<string> {
  const group = await findOrCreateGroupByWid(group_wid, group_name);
  const claim_code = generateClaimCode();
  const { count } = await prisma.group.updateMany({
    where: { id: group.id, owner_id: null },
    data: { claim_code },
  });
  if (count === 0) throw new ClaimError(409, 'Este grupo já está vinculado a uma conta.');
  return claim_code;
}

/**
 * `-recuperar`: tira o dono atual e gera um código para o admin que vai assumir.
 * O bot só chama isto depois que os admins do grupo confirmaram. Plano, módulos e pagamentos ficam no grupo.
 */
export async function recoverGroup(group_wid: string, group_name?: string) {
  const group = await findOrCreateGroupByWid(group_wid, group_name);
  const claim_code = generateClaimCode();
  await prisma.group.update({ where: { id: group.id }, data: { owner_id: null, claim_code } });
  return { claim_code, group_id: group.id, previous_owner_id: group.owner_id };
}

/** Painel: o usuário informa o código recebido do bot e vira dono, desde que o grupo não tenha dono. */
export async function claimUnownedGroup(code: string, userId: string): Promise<string> {
  const group = await prisma.group.findUnique({ where: { claim_code: code } });
  if (!group) throw invalidCode();
  if (group.owner_id === userId) return group.id;

  const { count } = await prisma.group.updateMany({
    where: { id: group.id, claim_code: code, owner_id: null },
    data: { owner_id: userId, claim_code: null },
  });
  if (count === 0) throw alreadyOwned();
  return group.id;
}

/**
 * `-vincular CODIGO`: liga um grupo criado no painel (placeholder) ao grupo real do WhatsApp.
 * Só aceita códigos de placeholder: o código de um grupo real nunca pode mover plano ou cadastro.
 */
export async function linkPlaceholderToGroup(code: string, group_wid: string, group_name?: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const placeholder = await tx.group.findUnique({ where: { claim_code: code } });
    if (!placeholder?.owner_id || isRealGroupWid(placeholder.group_wid)) throw invalidCode();
    const owner_id = placeholder.owner_id;

    // Consome o código (uso único). Se algo abaixo falhar, a transação devolve.
    const consumed = await tx.group.updateMany({
      where: { id: placeholder.id, claim_code: code },
      data: { claim_code: null },
    });
    if (consumed.count === 0) throw invalidCode();

    const real = await tx.group.findUnique({ where: { group_wid } });
    if (!real) {
      await tx.group.update({
        where: { id: placeholder.id },
        data: { group_wid, name: group_name || placeholder.name },
      });
      return;
    }

    const data: Prisma.GroupUncheckedUpdateManyInput = { owner_id, claim_code: null };
    if (group_name) data.name = group_name;
    if (shouldTakePlan(placeholder, real)) {
      data.plan_type = placeholder.plan_type;
      data.plan_expires_at = placeholder.plan_expires_at;
    }
    const taken = await tx.group.updateMany({
      where: { id: real.id, OR: [{ owner_id: null }, { owner_id }] },
      data,
    });
    if (taken.count === 0) throw alreadyOwned();

    // Leva histórico e módulos antes de apagar o placeholder (o delete é em cascata).
    await tx.payment.updateMany({ where: { group_id: placeholder.id }, data: { group_id: real.id } });
    const existing = await tx.groupFeature.findMany({ where: { group_id: real.id } });
    for (const feature of await tx.groupFeature.findMany({ where: { group_id: placeholder.id } })) {
      const same = existing.find((f) => f.feature_slug === feature.feature_slug);
      if (!same) {
        await tx.groupFeature.update({ where: { id: feature.id }, data: { group_id: real.id } });
      } else if (feature.paid_until && (!same.paid_until || feature.paid_until > same.paid_until)) {
        await tx.groupFeature.update({ where: { id: same.id }, data: { paid_until: feature.paid_until } });
      }
    }
    await tx.group.delete({ where: { id: placeholder.id } });
  });
}
