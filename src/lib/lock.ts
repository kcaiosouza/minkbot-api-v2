const queues = new Map<string, Promise<unknown>>();

/** Executa uma de cada vez as operações com a mesma chave. */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.then(fn, fn);
  const settled = current.catch(() => {});
  queues.set(key, settled);
  try {
    return await current;
  } finally {
    if (queues.get(key) === settled) queues.delete(key);
  }
}
