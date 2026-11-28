import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const features = [
  // Figurinhas & Audio
  { slug: "figurinha", name: "Criar Figurinhas", category: "sticker", is_free_by_default: false, free_monthly_limit: 10, addon_price: 4.90 },
  { slug: "figurinhasom", name: "Figurinha com Som", category: "sticker", is_free_by_default: false, free_monthly_limit: 3, addon_price: 7.90 },

  // Jogos & Basic Utilities (Free by default, addon_price: 0)
  { slug: "adedonha", name: "Adedonha", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "caracoroa", name: "Cara ou Coroa", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "eununca", name: "Eu Nunca", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "gaydometro", name: "Gaydômetro", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "match", name: "Match Amoroso", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "depressao", name: "Medidor de Depressão", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "whatwatch", name: "WhatWatch (Quiz/Filmes)", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "tomarnocu", name: "Tomar No Cu", category: "games", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "cep", name: "Consulta CEP", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "cotacao", name: "Cotação de Moedas", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "feriados", name: "Feriados Nacionais", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "rachar", name: "Rachar Conta", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "boasvindas", name: "Boas Vindas Customizadas", category: "moderation", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "gcpf", name: "Gerador de CPF", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },
  { slug: "vcpf", name: "Validador de CPF", category: "utility", is_free_by_default: true, free_monthly_limit: null, addon_price: 0 },

  // Intermediate Utilities / Moderation / Stickers
  { slug: "cnpj", name: "Consulta CNPJ", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 3.90 },
  { slug: "fipe", name: "Tabela FIPE", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 3.90 },
  { slug: "infoplaca", name: "Consulta Placa Veículo", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 5.90 },
  { slug: "infouser", name: "Informações de Usuário", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "lembrete", name: "Lembretes", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "sorteio", name: "Sorteio no Grupo", category: "moderation", is_free_by_default: false, free_monthly_limit: 3, addon_price: 2.90 },
  { slug: "marcartodos", name: "Marcar Todos", category: "utility", is_free_by_default: false, free_monthly_limit: 5, addon_price: 2.90 },
  { slug: "antilink", name: "Antilink", category: "moderation", is_free_by_default: false, free_monthly_limit: 3, addon_price: 4.90 },
  { slug: "roletarussa", name: "Roleta Russa", category: "moderation", is_free_by_default: false, free_monthly_limit: 3, addon_price: 3.90 },

  // Heavy AI, Audio & Image processing
  { slug: "mink", name: "Assistente IA Mink", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 12.90 },
  { slug: "resumo", name: "Resumo de Texto/Áudio", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 11.90 },
  { slug: "imagine", name: "Gerar Imagem IA", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 9.90 },
  { slug: "mehumilhe", name: "Me Humilhe (IA)", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 8.90 },
  { slug: "removerbg", name: "Remover Fundo de Imagem", category: "ai", is_free_by_default: false, free_monthly_limit: 2, addon_price: 7.90 },
  { slug: "ytaudio", name: "Baixar Áudio do YouTube", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 6.90 },
  { slug: "apt", name: "Áudio APT", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 6.90 },
  { slug: "tpa", name: "Áudio TPA", category: "media", is_free_by_default: false, free_monthly_limit: 2, addon_price: 6.90 },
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
