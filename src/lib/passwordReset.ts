import { createHmac } from 'crypto';
import { User } from '@prisma/client';
import { prisma } from './prisma.js';
import { safeEqual } from './safeEqual.js';

const RESET_TTL_MS = 60 * 60 * 1000;

/**
 * Token "userId.vencimento.assinatura". A assinatura inclui o hash da senha atual, então o link vale uma vez só
 * (trocar a senha o invalida) e não precisa de tabela no banco. Não é um JWT: não serve para entrar no painel.
 */
function sign(user: User, expires: string): string {
  return createHmac('sha256', process.env.JWT_SECRET!)
    .update(`password-reset:${user.id}:${expires}:${user.password_hash}`)
    .digest('base64url');
}

export function createResetToken(user: User): string {
  const expires = String(Date.now() + RESET_TTL_MS);
  return `${user.id}.${expires}.${sign(user, expires)}`;
}

/** Devolve o usuário do token, ou null se for inválido, vencido ou já usado. */
export async function findUserByResetToken(token: string): Promise<User | null> {
  const [userId, expires, signature] = token.split('.');
  if (!userId || !signature || !(Number(expires) > Date.now())) return null;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  return user && safeEqual(signature, sign(user, expires)) ? user : null;
}
