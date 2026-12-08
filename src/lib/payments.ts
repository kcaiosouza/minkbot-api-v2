import { Prisma } from '@prisma/client';

/**
 * Campos de pagamento que podem sair para o painel.
 * Nunca inclua payer_name, payer_document, pix_copy_paste, raw_response ou error_* (detalhes técnicos): quem paga pelo link do
 * -comprar não é necessariamente o dono do grupo, e esses campos têm o CPF e o nome do pagador.
 */
export const publicPaymentSelect = {
  id: true,
  group_id: true,
  plan_type: true,
  amount: true,
  gateway: true,
  status: true,
  paid_at: true,
  created_at: true,
} satisfies Prisma.PaymentSelect;
