import { createHmac } from 'crypto';
import { FastifyRequest } from 'fastify';
import { prisma } from './prisma.js';
import { safeEqual } from './safeEqual.js';

/** Muda quando a senha muda: é o que derruba as sessões antigas depois de uma troca de senha. */
function passwordVersion(passwordHash: string): string {
  return createHmac('sha256', process.env.JWT_SECRET!).update(`session:${passwordHash}`).digest('base64url');
}

/** Conteúdo do token de login. */
export function sessionClaims(user: { id: string; password_hash: string }) {
  return { sub: user.id, pv: passwordVersion(user.password_hash) };
}

/** Id do usuário logado, ou null se o token for inválido, vencido ou anterior à última troca de senha. */
export async function findSessionUserId(request: FastifyRequest): Promise<string | null> {
  try {
    await request.jwtVerify();
  } catch {
    return null;
  }
  const { sub, pv } = request.user as { sub?: unknown; pv?: unknown };
  if (typeof sub !== 'string' || typeof pv !== 'string') return null;

  const user = await prisma.user.findUnique({ where: { id: sub }, select: { password_hash: true } });
  return user && safeEqual(pv, passwordVersion(user.password_hash)) ? sub : null;
}
