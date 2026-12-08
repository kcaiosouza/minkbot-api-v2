/**
 * Limite de tentativas de senha por conta. O limite por IP não basta: um ataque vindo de muitos IPs passaria por ele.
 * Vale também para e-mails não cadastrados, para não revelar quais existem.
 */
const MAX_ATTEMPTS = 20;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10_000;

const attempts = new Map<string, { count: number; resetAt: number }>();

/** Conta mais uma tentativa e diz se ela pode seguir. Chame ANTES de conferir a senha. */
export function allowLoginAttempt(email: string): boolean {
  const key = email.toLowerCase();
  const now = Date.now();
  let entry = attempts.get(key);
  if (!entry || entry.resetAt < now) {
    entry = { count: 0, resetAt: now + WINDOW_MS };
    attempts.delete(key);
    attempts.set(key, entry);
    // O Map guarda a ordem de inserção: o primeiro é sempre o mais antigo.
    if (attempts.size > MAX_TRACKED) attempts.delete(attempts.keys().next().value!);
  }
  return ++entry.count <= MAX_ATTEMPTS;
}

/** Senha certa ou redefinida por e-mail. */
export function clearLoginAttempts(email: string): void {
  attempts.delete(email.toLowerCase());
}
