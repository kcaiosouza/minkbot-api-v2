-- Até quando o módulo está PAGO no plano CUSTOM. Separado de is_enabled, que é só o liga/desliga do painel.
ALTER TABLE "group_features" ADD COLUMN "paid_until" TIMESTAMP(3);

-- Quem já tem plano CUSTOM mantém só os módulos que constam em pagamentos aprovados.
UPDATE "group_features" gf
SET "paid_until" = COALESCE(g."plan_expires_at", TIMESTAMP '9999-12-31')
FROM "groups" g
WHERE g."id" = gf."group_id"
  AND g."plan_type" = 'CUSTOM'
  AND EXISTS (
    SELECT 1 FROM "payments" p
    WHERE p."group_id" = g."id"
      AND p."status" = 'APPROVED'
      AND p."selected_features" @> to_jsonb(gf."feature_slug")
  );
