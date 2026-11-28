import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

export function getCurrentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export function generateClaimCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = 'MINK-';
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}
