// Semgrep rule self-test fixture: nothing in this file may be reported by semgrep/prisma-security.yml.
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Fixed role whitelist of literal statements (never built by interpolation or concatenation).
const ROLE_SQL = {
  app_user: 'SET LOCAL ROLE app_user',
  app_auth: 'SET LOCAL ROLE app_auth',
} as const;

export async function allowed(userId: string, role: keyof typeof ROLE_SQL) {
  await prisma.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
  const rows = await prisma.$queryRaw`SELECT id, name FROM accounts WHERE user_id = ${userId}::uuid`;
  const columns = Prisma.raw('id, name');
  const selected = Prisma.sql`SELECT ${columns} FROM accounts WHERE user_id = ${userId}::uuid`;
  const statement = ROLE_SQL[role];
  return { rows, selected, statement };
}
