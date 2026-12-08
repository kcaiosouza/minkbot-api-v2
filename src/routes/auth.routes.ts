import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import bcrypt from 'bcrypt';
import { prisma, getCurrentPeriod } from '../lib/prisma.js';
import { createResetToken, findUserByResetToken } from '../lib/passwordReset.js';
import { publicPaymentSelect } from '../lib/payments.js';
import { limits } from '../lib/rateLimit.js';
import { isEmailConfigured, sendEmail } from '../services/email.service.js';
import { allowLoginAttempt, clearLoginAttempts } from '../lib/loginGuard.js';
import { sessionClaims } from '../lib/session.js';
import { emailField, passwordField, text } from '../lib/validation.js';
import { verifyJwt } from '../middlewares/auth.js';

const registerSchema = z.object({
  name: text(2, 100),
  email: emailField,
  phone: text(0, 30).optional(),
  password: passwordField,
});

const loginSchema = z.object({
  email: emailField,
  password: z.string().max(128),
});

/** Hash de uma senha qualquer: compara mesmo sem usuário, para o tempo de resposta não revelar quais e-mails existem. */
const DUMMY_HASH = bcrypt.hashSync('minkbot', 10);

/** Contas antigas podem ter maiúsculas no e-mail; as novas são salvas em minúsculas. */
function findUserByEmail(email: string) {
  return prisma.user.findFirst({ where: { email: { in: [email, email.toLowerCase()] } } });
}

const forgotPasswordSchema = z.object({
  email: emailField,
});

const resetPasswordSchema = z.object({
  token: z.string().min(1).max(300),
  password: passwordField,
});

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/register', { config: limits.register }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { name, phone, password } = parsed.data;
    const email = parsed.data.email.toLowerCase();

    const existingUser = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (existingUser) {
      return reply.status(409).send({ error: 'E-mail já cadastrado' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const user = await prisma.user.create({
      data: {
        name,
        email,
        phone,
        password_hash: passwordHash,
      },
    });

    const token = app.jwt.sign(sessionClaims(user), { expiresIn: '7d' });

    return reply.status(201).send({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      token,
    });
  });

  app.post('/auth/login', { config: limits.login }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos', details: parsed.error.format() });
    }

    const { email, password } = parsed.data;

    if (!allowLoginAttempt(email)) {
      return reply.status(429).send({ error: 'Muitas tentativas nesta conta. Aguarde 15 minutos ou use "Esqueci minha senha".' });
    }

    const user = await findUserByEmail(email);
    const passwordMatch = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !passwordMatch) {
      return reply.status(401).send({ error: 'Credenciais inválidas' });
    }
    clearLoginAttempts(email);

    const token = app.jwt.sign(sessionClaims(user), { expiresIn: '7d' });

    return reply.send({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      token,
    });
  });

  app.post('/auth/forgot-password', { config: limits.forgotPassword }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = forgotPasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Informe um e-mail válido.' });
    }
    if (!isEmailConfigured()) {
      request.log.error('SMTP não configurado — recuperação de senha indisponível.');
      return reply.status(503).send({ error: 'A recuperação de senha está indisponível no momento.' });
    }

    const user = await findUserByEmail(parsed.data.email);
    if (user) {
      const site = process.env.FRONTEND_URL || 'https://www.minkbot.com.br';
      const link = `${site}/redefinir-senha?token=${createResetToken(user)}`;
      // Sem await: o tempo de resposta não pode revelar se o e-mail existe.
      sendEmail(
        user.email,
        'Redefinir sua senha do MinkBot',
        `Oi, ${user.name}!\n\nPara criar uma nova senha, acesse o link abaixo em até 1 hora:\n\n${link}\n\nSe não foi você que pediu, ignore este e-mail.`
      ).catch((err) => request.log.error({ reason: err?.message }, 'Falha ao enviar e-mail de recuperação'));
    }

    return reply.send({ message: 'Se houver uma conta com esse e-mail, enviamos um link para redefinir a senha.' });
  });

  app.post('/auth/reset-password', { config: limits.resetPassword }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = resetPasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'A senha precisa ter pelo menos 6 caracteres.' });
    }

    const user = await findUserByResetToken(parsed.data.token);
    // O password_hash no filtro garante uso único mesmo com duas chamadas ao mesmo tempo.
    const updated = user && (await prisma.user.updateMany({
      where: { id: user.id, password_hash: user.password_hash },
      data: { password_hash: await bcrypt.hash(parsed.data.password, 10) },
    }));
    if (!updated?.count) {
      return reply.status(400).send({ error: 'Link inválido ou vencido. Peça um novo.' });
    }

    clearLoginAttempts(user!.email);

    return reply.send({ message: 'Senha alterada com sucesso.' });
  });

  app.get('/auth/me', { preHandler: [verifyJwt] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = (request.user as any).sub;
    const period = getCurrentPeriod();

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        groups: {
          include: {
            features: {
              include: {
                feature: true,
              },
            },
            usages: {
              where: {
                period,
              },
            },
            payments: {
              select: publicPaymentSelect,
              orderBy: { created_at: 'desc' },
              take: 5,
            },
          },
        },
      },
    });

    if (!user) {
      return reply.status(404).send({ error: 'Usuário não encontrado' });
    }

    return reply.send({ user });
  });
}
