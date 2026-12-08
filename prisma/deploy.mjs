/**
 * Prepara o banco antes de a API subir: aplica as migrations e sincroniza o catálogo (seed).
 * Pode rodar quantas vezes quiser. Docker: roda sozinho. Fora do Docker: npm run prisma:deploy
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const require = createRequire(import.meta.url);
const ROOT = path.join(import.meta.dirname, '..');
const BASELINE = '0_init';

function run(bin, ...args) {
  const { status } = spawnSync(process.execPath, [require.resolve(bin), ...args], { cwd: ROOT, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

/**
 * Bancos criados com `prisma db push` já têm as tabelas da 0_init, mas não o histórico de migrations.
 * Sem registrar a 0_init como aplicada, o `migrate deploy` falha (P3005) e a API não sobe.
 */
async function needsBaseline() {
  const prisma = new PrismaClient();
  try {
    const [{ tables, history }] = await prisma.$queryRaw`
      SELECT to_regclass('groups') IS NOT NULL AS tables, to_regclass('_prisma_migrations') IS NOT NULL AS history`;
    if (!tables) return false;
    if (!history) return true;
    const applied = await prisma.$queryRaw`
      SELECT 1 FROM _prisma_migrations
      WHERE migration_name = ${BASELINE} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    return applied.length === 0;
  } finally {
    await prisma.$disconnect();
  }
}

if (await needsBaseline()) {
  console.log(`Banco já existente: registrando a migration ${BASELINE} como aplicada.`);
  run('prisma/build/index.js', 'migrate', 'resolve', '--applied', BASELINE);
}
run('prisma/build/index.js', 'migrate', 'deploy');
run('tsx/cli', 'prisma/seed.ts');
