import fs from 'fs';
import https from 'https';
import axios from 'axios';

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let cachedAgent: https.Agent | null = null;

export interface PixChargeParams {
  amount: number;
  cpf: string;
  fullName: string;
  description: string;
}

function getBaseURL() {
  const isSandbox = process.env.EFI_SANDBOX === 'true';
  return isSandbox ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';
}

function getAgent(): https.Agent {
  if (cachedAgent) return cachedAgent;

  const certPath = process.env.EFI_CERT_PATH || './cert/producao-747176-MinkBot-PROD.p12';
  let certificado: Buffer;
  try {
    certificado = fs.readFileSync(certPath);
  } catch (err) {
    throw new Error(`Certificado Efí não encontrado em ${certPath}`);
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

  const clientId = process.env.EFI_CLIENT_ID || '';
  const clientSecret = process.env.EFI_CLIENT_SECRET || '';
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const response = await axios.post(
    `${getBaseURL()}/oauth/token`,
    { grant_type: 'client_credentials' },
    {
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/json',
      },
      httpsAgent: getAgent(),
    }
  );

  cachedToken = response.data.access_token;
  // Expire 1 minute early
  tokenExpiresAt = Date.now() + (response.data.expires_in - 60) * 1000;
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
    chave: process.env.EFI_PIX_KEY || '',
    solicitacaoPagador: params.description,
  };

  const response = await axios.post(`${getBaseURL()}/v2/cob`, body, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    httpsAgent: getAgent(),
  });

  const data = response.data;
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
  const response = await axios.get(`${getBaseURL()}/v2/cob/${encodeURIComponent(txid)}`, {
    headers: { Authorization: `Bearer ${token}` },
    httpsAgent: getAgent(),
  });

  const data = response.data;
  return {
    txid: data.txid as string,
    status: data.status as string, // ATIVA | CONCLUIDA | REMOVIDA_PELO_USUARIO_RECEBEDOR | REMOVIDA_PELO_PSP
    amount: Number(data?.valor?.original ?? 0),
    raw: data,
  };
}
