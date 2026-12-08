/** Limites por IP para as rotas sensíveis (o limite geral fica no server.ts). Uso: app.post(url, { config: limits.login }, ...) */
const perIp = (max: number, timeWindow: string) => ({ rateLimit: { max, timeWindow } });

export const limits = {
  login: perIp(10, '1 minute'),
  register: perIp(10, '10 minutes'),
  forgotPassword: perIp(5, '10 minutes'),
  resetPassword: perIp(10, '10 minutes'),
  createGroup: perIp(20, '10 minutes'),
  claimGroup: perIp(20, '10 minutes'),
  createPix: perIp(10, '10 minutes'),
};
