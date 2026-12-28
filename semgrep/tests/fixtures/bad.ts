// Semgrep rule self-test fixture: every statement below MUST be reported by semgrep/prisma-security.yml.
// This file is excluded from the CI scan (CI scans apps/ and db/ only).
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export async function forbidden(role: string, userId: string, table: string): Promise<string> {
  await prisma.$queryRawUnsafe(`SELECT * FROM ${table}`);
  await prisma.$executeRawUnsafe(`DELETE FROM ${table}`);
  await prisma.$queryRaw`SELECT ${Prisma.raw(table)} FROM accounts`;
  await prisma.$executeRaw`SELECT ${Prisma.raw('id')} FROM accounts`;
  await prisma.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
  await prisma.$executeRawUnsafe('SET LOCAL ROLE ' + role);
  await prisma.$executeRawUnsafe("SET ROLE " + role);
  await prisma.$executeRawUnsafe(`SET app.user_id = '${userId}'`);
  await prisma.$executeRawUnsafe('SET LOCAL app.user_id = ' + userId);
  const sql = `SET LOCAL ROLE ${role}`;
  return sql;
}

export function rawWithVariable(input: string) {
  return Prisma.raw(input);
}
