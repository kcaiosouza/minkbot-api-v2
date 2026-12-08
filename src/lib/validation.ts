import { z } from 'zod';

/** Texto vindo do cliente, sempre com tamanho máximo. O \0 é recusado porque o Postgres não o aceita. */
export function text(min: number, max: number) {
  return z.string().trim().min(min).max(max).refine((value) => !value.includes('\0'));
}

export const emailField = z.string().trim().email().max(254);
export const passwordField = z.string().min(6).max(128);
export const featureSlug = z.string().min(1).max(50);

/** Confere os dígitos verificadores, para não gastar uma chamada à Efí com CPF inventado. */
export function isValidCpf(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;
  const digit = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(cpf[i]) * (length + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]);
}

export const cpfField = z
  .string()
  .max(20)
  .transform((value) => value.replace(/\D/g, ''))
  .refine(isValidCpf);
