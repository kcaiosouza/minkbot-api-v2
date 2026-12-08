import fs from 'fs';
import https from 'https';
import axios, { AxiosRequestConfig } from 'axios';

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let cachedAgent: https.Agent | null = null;

export interface PixChargeParams {
  amount: number;
  cpf: string;
  fullName: string;
  description: string;
}

/**
 * Erro da Efí sem o `config` do axios, que carrega credenciais, token e certificado
 * e acabaria nos logs. Mantém `response.status`/`response.data`.
 */
export class EfiError extends Error {
  constructor(message: string, public response?: { status: number; data: any }) {
    super(message);
    this.name = 'EfiError';
  }
}

/** Remove espaços e aspas em volta: nem todo jeito de carregar o .env (ex.: docker run --env-file) tira as aspas. */
function readEnv(key: string): string {
  return (process.env[key] ?? '').trim().replace(/^["']|["']$/g, '').trim();
}

function requireEnv(key: string): string {
  const value = readEnv(key);
  if (!value) throw new EfiError(`Variável ${key} não configurada`);
  return value;
}

function isSandbox() {
  return readEnv('EFI_SANDBOX') === 'true';
}

async function efiRequest(step: string, config: AxiosRequestConfig): Promise<any> {
  const httpsAgent = getAgent();
  try {
    const response = await axios({ baseURL: getBaseURL(), httpsAgent, timeout: 15_000, ...config });
    return response.data;
  } catch (err: any) {
    const status: number | undefined = err?.response?.status;
    if (status === 401) cachedToken = null;

    const data = err?.response?.data;
    const reason = data?.mensagem || data?.error_description || data?.message || err?.code || err?.message;
    throw new EfiError(
      `Efí (${isSandbox() ? 'homologação' : 'produção'}) falhou em "${step}"${status ? ` [${status}]` : ''}: ${reason}`,
      status ? { status, data } : undefined
    );
  }
}

function getBaseURL() {
  return isSandbox() ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';
}

function getAgent(): https.Agent {
  if (cachedAgent) return cachedAgent;

  const certPath = readEnv('EFI_CERT_PATH') || './cert/producao-747176-MinkBot-PROD.p12';
  let certificado: Buffer;
  try {
    certificado = fs.readFileSync(certPath);
  } catch (err) {
    throw new EfiError(`Certificado Efí não encontrado em ${certPath}`);
  }

  cachedAgent = new https.Agent({
    pfx: certificado,
    passphrase: '',
  });
  return cachedAgent;
}

export async function getEfiToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const clientId = requireEnv('EFI_CLIENT_ID');
  const clientSecret = requireEnv('EFI_CLIENT_SECRET');
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const data = await efiRequest('autenticação', {
    method: 'POST',
    url: '/oauth/token',
    data: { grant_type: 'client_credentials' },
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/json',
    },
  });

  cachedToken = data.access_token;
  // Expire 1 minute early
  tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;
  return cachedToken!;
}

export async function createPixCharge(params: PixChargeParams) {
  const token = await getEfiToken();

  const body = {
    calendario: { expiracao: 3600 },
    devedor: {
      cpf: params.cpf.replace(/\D/g, ''),
      nome: params.fullName,
    },
    valor: {
      original: params.amount.toFixed(2),
    },
    chave: requireEnv('EFI_PIX_KEY'),
    solicitacaoPagador: params.description,
  };

  const data = await efiRequest('criar cobrança', {
    method: 'POST',
    url: '/v2/cob',
    data: body,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });

  return {
    txid: data.txid as string,
    status: data.status as string,
    pixCopyPaste: data.pixCopiaECola as string,
    raw: data,
  };
}

/**
 * Consulta a cobrança diretamente na Efí. Usado para confirmar pagamentos:
 * o corpo do webhook nunca é tomado como verdade.
 */
export async function getPixCharge(txid: string) {
  const token = await getEfiToken();
  const data = await efiRequest('consultar cobrança', {
    method: 'GET',
    url: `/v2/cob/${encodeURIComponent(txid)}`,
    headers: { Authorization: `Bearer ${token}` },
  });

  return {
    txid: data.txid as string,
    status: data.status as string, // ATIVA | CONCLUIDA | REMOVIDA_PELO_USUARIO_RECEBEDOR | REMOVIDA_PELO_PSP
    amount: Number(data?.valor?.original ?? 0),
    raw: data,
  };
}
