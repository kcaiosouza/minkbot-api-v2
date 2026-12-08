-- Módulos antigos que hoje fazem parte dos pacotes "adedonha" e "ytaudio".
-- Preserva os que algum grupo tenha configurado ou comprado.
DELETE FROM "features" f
WHERE f."slug" IN ('apt', 'tpa', 'removerbg', 'caracoroa', 'eununca', 'gaydometro', 'match')
  AND NOT EXISTS (SELECT 1 FROM "group_features" gf WHERE gf."feature_slug" = f."slug");
