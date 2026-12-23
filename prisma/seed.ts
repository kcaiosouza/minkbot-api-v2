import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// IMPORTANTE: slugs, limites e preços devem bater com CATALOG_FALLBACK em minkbot-next/src/services/api.ts
// e com os slugs usados pelo bot em MinkBot/src/commands.js.
const features = [
  // Figurinhas
  { slug: "figurinha", name: "Figurinha Instantânea", category: "sticker", is_free_by_default: false, free_monthly_limit: 10, addon_price: 4.90 },
  { slug: "figurinhasom", name: "Figurinha com Som", category: "sticker", is_free_by_default: false, free_monthly_limit: 3, addon_price: 7.90 },

  // Jogos & utilidades básicas (grátis e ilimitados)
  // "adedonha" é o pacote de jogos: -adedonha, -eununca, -cc, -gaydometro, -match
  { slug: "adedonha", name: "Adedonha & Jogos", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "depressao", name: "Mensagens Desmotivacionais", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "whatwatch", name: "WhatWatch (Quiz/Filmes)", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "tomarnocu", name: "Tomar No Cu", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "cep", name: "Busca CEP Instantânea", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "cotacao", name: "Cotações & Cripto", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "feriados", name: "Calendário de Feriados", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "rachar", name: "Rachar Conta do Rolê", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "boasvindas", name: "Boas-vindas Automáticas", category: "moderation", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "gcpf", name: "Gerador de CPF", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "vcpf", name: "Validador de CPF", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },

  // Utilidades intermediárias / moderação
  { slug: "cnpj", name: "Consulta CNPJ Receita", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 3.90 },
  { slug: "fipe", name: "Tabela FIPE Veículos", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 3.90 },
  { slug: "infoplaca", name: "Consulta Placa Veicular", category: "utility", is_free_by_default: false, free_monthly_limit: 2, addon_price: 5.90 },
  { slug: "infouser", name: "Informações de Usuário", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "lembrete", name: "Lembretes Inteligentes", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "sorteio", name: "Sorteio no Grupo", category: "moderation", is_free_by_default: false, free_monthly_limit: 3, addon_price: 2.90 },
  { slug: "marcartodos", name: "Marcar Todos", category: "moderation", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "antilink", name: "Proteção Anti-Link", category: "moderation", is_free_by_default: false, free_monthly_limit: 0, addon_price: 4.90 },
  { slug: "roletarussa", name: "Roleta Russa", category: "moderation", is_free_by_default: false, free_monthly_limit: 3, addon_price: 3.90 },

  // IA e processamento pesado
  { slug: "mink", name: "Mink AI", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 12.90 },
  { slug: "resumo", name: "Resumo Inteligente com IA", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 11.90 },
  { slug: "imagine", name: "Gerador de Imagens IA", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 9.90 },
  { slug: "mehumilhe", name: "Roast / Stand-up IA", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 8.90 },
  { slug: "piorfinal", name: "Pior Final", category: "games", is_free_by_default: false, free_monthly_limit: 2, addon_price: 7.90 },
  // "ytaudio" é o pacote: -yta, -apt, -tpa, -removerbg
  { slug: "ytaudio", name: "YouTube, Voz & Memes", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 8.90 },
  { slug: "vozfina", name: "Modificador de Voz (Fina)", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 4.90 },
  { slug: "estourar", name: "Estourar Áudio", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 4.90 },
  { slug: "bolsonaro", name: "Frases Bolsonaro", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 4.90 },
  { slug: "lula", name: "Frases Lula", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 4.90 },
  { slug: "jooj", name: "Efeitos Especiais Jooj", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 4.90 },
];

async function main() {
  console.log("Seeding features...");
  for (const feature of features) {
    await prisma.feature.upsert({
      where: { slug: feature.slug },
      update: {
        name: feature.name,
        category: feature.category,
        is_free_by_default: feature.is_free_by_default,
        free_monthly_limit: feature.free_monthly_limit,
        addon_price: feature.addon_price,
      },
      create: feature,
    });
  }
  console.log("Seeding completed successfully.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
