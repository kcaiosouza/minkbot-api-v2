import { timingSafeEqual } from 'crypto';

/** Compara segredos sem revelar, pelo tempo de resposta, quantos caracteres estavam certos. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
