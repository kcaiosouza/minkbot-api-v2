import fs from 'fs';
import https from 'https';
import axios from 'axios';

let cachedToken: string | null = null;
let tokenExpiresAt = 0;

export interface PixChargeParams {
  amount: number;
  cpf: string;
  fullName: string;
  description: string;
}

export async function getEfiToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const certPath = process.env.EFI_CERT_PATH || './cert/producao-747176-MinkBot-PROD.p12';
  let certificado: Buffer;
  try {
    certificado = fs.readFileSync(certPath);
  } catch (err) {
    // If cert file doesn't exist locally yet, fallback or throw clearly
    throw new Error(`Certificado Efí não encontrado em ${certPath}`);
  }

  const agent = new https.Agent({
    pfx: certificado,
    passphrase: '',
  });

  const clientId = process.env.EFI_CLIENT_ID || '';
  const clientSecret = process.env.EFI_CLIENT_SECRET || '';
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const isSandbox = process.env.EFI_SANDBOX === 'true';
  const baseURL = isSandbox ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';

  const response = await axios.post(
    `${baseURL}/oauth/token`,
    { grant_type: 'client_credentials' },
    {
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/json',
      },
      httpsAgent: agent,
    }
  );

  cachedToken = response.data.access_token;
  // Expire 1 minute early
  tokenExpiresAt = Date.now() + (response.data.expires_in - 60) * 1000;
  return cachedToken!;
}

export async function createPixCharge(params: PixChargeParams) {
  const token = await getEfiToken();
  const certPath = process.env.EFI_CERT_PATH || './cert/producao-747176-MinkBot-PROD.p12';
  const certificado = fs.readFileSync(certPath);
  const agent = new https.Agent({
    pfx: certificado,
    passphrase: '',
  });

  const isSandbox = process.env.EFI_SANDBOX === 'true';
  const baseURL = isSandbox ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';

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

  const response = await axios.post(`${baseURL}/v2/cob`, body, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    httpsAgent: agent,
  });

  const data = response.data;
  return {
    txid: data.txid,
    status: data.status,
    pixCopyPaste: data.pixCopiaECola,
    raw: data,
  };
}
