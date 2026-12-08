import { FastifyRequest } from 'fastify';
import { safeEqual } from './safeEqual.js';

/**
 * ORIGIN_SECRET é um segredo que só o Cloudflare conhece: uma regra dele acrescenta o header x-origin-secret em
 * toda requisição. Com ele definido, quem tenta acessar o servidor direto pelo IP (fugindo do Cloudflare) é recusado.
 */
export function isCloudflareRequired(): boolean {
  return Boolean(process.env.ORIGIN_SECRET);
}

export function cameThroughCloudflare(request: FastifyRequest): boolean {
  const secret = process.env.ORIGIN_SECRET;
  const provided = request.headers['x-origin-secret'];
  return Boolean(secret) && typeof provided === 'string' && safeEqual(provided, secret!);
}

/**
 * IP do visitante, usado nos limites por IP. Atrás do Cloudflare o request.ip seria o IP do próprio Cloudflare,
 * igual para todo mundo. O cf-connecting-ip só é confiável quando a requisição comprovadamente passou por ele.
 */
export function clientIp(request: FastifyRequest): string {
  const cfIp = request.headers['cf-connecting-ip'];
  return cameThroughCloudflare(request) && typeof cfIp === 'string' ? cfIp : request.ip;
}
