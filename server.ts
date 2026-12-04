import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'node:dns/promises';
import net from 'node:net';
import dotenv from 'dotenv';
import {
  captureWebhookRawBody,
  clearWebhookLogs,
  getWebhookLogs,
  verifyWebhookSignature,
  webhookLoggingMiddleware,
  webhookParseErrorMiddleware,
  type WebhookChannel,
  type WebhookRequest,
} from './webhookLogger.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8');
    return JSON.parse(raw) as FirebaseAppletConfig;
  } catch {
    return {};
  }
}

const firebaseConfig = loadFirebaseConfig();

function getSmsGatewayStatus() {
  const twilioSid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const twilioToken = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  const twilioFrom = (process.env.TWILIO_FROM_NUMBER || '').trim();
  const twilioMessagingServiceSid = (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim();
  const webhookUrl = (process.env.SMS_WEBHOOK_URL || '').trim();

  const envChecklist = {
    accountSid: Boolean(twilioSid),
    authToken: Boolean(twilioToken),
    senderNumberOrService: Boolean(twilioFrom || twilioMessagingServiceSid),
    webhookUrl: Boolean(webhookUrl),
  };

  if (twilioSid && twilioToken && (twilioFrom || twilioMessagingServiceSid)) {
    const senderRaw = twilioFrom || twilioMessagingServiceSid;
    const maskedFrom =
      senderRaw.length > 6
        ? `${senderRaw.slice(0, 4)}••••${senderRaw.slice(-3)}`
        : senderRaw;
    return {
      configured: true,
      provider: 'twilio' as const,
      senderLabel: `Twilio (${maskedFrom})`,
      envChecklist,
    };
  }

  if (webhookUrl) {
    let hostLabel = 'Webhook HTTPS';
    try {
      hostLabel = new URL(webhookUrl).hostname;
    } catch {
      // Keep fallback label
    }
    return {
      configured: true,
      provider: 'webhook' as const,
      senderLabel: `Passerelle HTTP (${hostLabel})`,
      envChecklist,
    };
  }

  return {
    configured: false,
    provider: 'simulation' as const,
    senderLabel: 'Mode Test / Simulation (configurez TWILIO_* dans Secrets)',
    envChecklist,
  };
}

const BOOTSTRAP_ADMIN_EMAIL = 'heritagefilmstudio90@gmail.com';

interface RuntimeWhatsAppConfig {
  accessToken?: string;
  phoneNumberId?: string;
  graphVersion?: string;
  templateMode?: 'text' | 'template';
  templateName?: string;
  templateLang?: string;
  templateNoParams?: boolean;
}

const runtimeWhatsAppConfig: RuntimeWhatsAppConfig = {};

function maskSecretToken(token: string): string {
  const cleaned = token.trim();
  if (!cleaned) return '';
  if (cleaned.length <= 8) return '••••••••';
  return `${cleaned.slice(0, 4)}••••${cleaned.slice(-4)}`;
}

function isLikelyPhoneNumberInsteadOfMetaId(rawId: string): boolean {
  const trimmed = (rawId || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('+') || trimmed.startsWith('00')) return true;
  if (!/^\d+$/.test(trimmed)) return true;
  if (/^(0[567]\d{8}|212[5-9]\d{8})$/.test(trimmed)) return true;
  return false;
}

function resolveEffectiveWhatsAppConfig() {
  const envToken = (
    process.env.WHATSAPP_BUSINESS_TOKEN ||
    process.env.WHATSAPP_CLOUD_ACCESS_TOKEN ||
    ''
  ).trim();
  const runtimeToken = (runtimeWhatsAppConfig.accessToken || '').trim();
  const accessToken = runtimeToken || envToken;
  const tokenSource: 'runtime' | 'env' | 'none' = runtimeToken
    ? 'runtime'
    : envToken
    ? 'env'
    : 'none';

  const envPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const runtimePhoneId = (runtimeWhatsAppConfig.phoneNumberId || '').trim();
  const phoneNumberId = runtimePhoneId || envPhoneId;
  const phoneIdSource: 'runtime' | 'env' | 'none' = runtimePhoneId
    ? 'runtime'
    : envPhoneId
    ? 'env'
    : 'none';

  const graphVersion =
    (runtimeWhatsAppConfig.graphVersion || process.env.WHATSAPP_GRAPH_VERSION || 'v25.0').trim() ||
    'v25.0';

  const envTemplateName = (process.env.WHATSAPP_TEMPLATE_NAME || '').trim();
  const templateName =
    runtimeWhatsAppConfig.templateName !== undefined
      ? runtimeWhatsAppConfig.templateName.trim()
      : envTemplateName;

  const templateLang =
    (
      runtimeWhatsAppConfig.templateLang ||
      process.env.WHATSAPP_TEMPLATE_LANG ||
      (templateName.toLowerCase() === 'hello_world' ? 'en_US' : 'fr')
    ).trim() || 'fr';

  const templateNoParams =
    runtimeWhatsAppConfig.templateNoParams !== undefined
      ? runtimeWhatsAppConfig.templateNoParams
      : templateName.toLowerCase() === 'hello_world' ||
        process.env.WHATSAPP_TEMPLATE_NO_PARAMS === 'true';

  const templateMode: 'text' | 'template' =
    runtimeWhatsAppConfig.templateMode !== undefined
      ? runtimeWhatsAppConfig.templateMode
      : templateName
      ? 'template'
      : 'text';

  return {
    accessToken,
    tokenSource,
    maskedToken: accessToken ? maskSecretToken(accessToken) : null,
    phoneNumberId,
    phoneIdSource,
    graphVersion,
    templateMode,
    templateName,
    templateLang,
    templateNoParams,
    webhookVerifyToken: (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim(),
    webhookUrl: (process.env.WHATSAPP_WEBHOOK_URL || '').trim(),
  };
}

function getWhatsAppGatewayStatus() {
  const cfg = resolveEffectiveWhatsAppConfig();

  const envChecklist = {
    accessToken: Boolean(cfg.accessToken),
    phoneNumberId: Boolean(cfg.phoneNumberId),
    templateName: Boolean(cfg.templateName),
    webhookVerifyToken: Boolean(cfg.webhookVerifyToken),
    webhookUrl: Boolean(cfg.webhookUrl),
  };

  if (cfg.accessToken && cfg.phoneNumberId) {
    const maskedId =
      cfg.phoneNumberId.length > 6
        ? `${cfg.phoneNumberId.slice(0, 3)}••••${cfg.phoneNumberId.slice(-3)}`
        : cfg.phoneNumberId;
    return {
      configured: true,
      provider: 'whatsapp_cloud_api' as const,
      senderLabel: `Meta WhatsApp Cloud API (ID ${maskedId})`,
      graphVersion: cfg.graphVersion,
      templateMode: cfg.templateMode === 'template' && Boolean(cfg.templateName),
      templateName: cfg.templateName || null,
      templateLang: cfg.templateLang,
      templateNoParams: cfg.templateNoParams,
      phoneNumberId: cfg.phoneNumberId,
      maskedToken: cfg.maskedToken,
      tokenSource: cfg.tokenSource,
      phoneIdSource: cfg.phoneIdSource,
      envChecklist,
    };
  }

  if (cfg.webhookUrl) {
    let hostLabel = 'Webhook WhatsApp HTTPS';
    try {
      hostLabel = new URL(cfg.webhookUrl).hostname;
    } catch {
      // Keep fallback label
    }
    return {
      configured: true,
      provider: 'webhook' as const,
      senderLabel: `Passerelle WhatsApp (${hostLabel})`,
      graphVersion: cfg.graphVersion,
      templateMode: false,
      templateName: cfg.templateName || null,
      templateLang: cfg.templateLang,
      templateNoParams: cfg.templateNoParams,
      phoneNumberId: cfg.phoneNumberId || null,
      maskedToken: cfg.maskedToken,
      tokenSource: cfg.tokenSource,
      phoneIdSource: cfg.phoneIdSource,
      envChecklist,
    };
  }

  return {
    configured: false,
    provider: 'fallback_link' as const,
    senderLabel:
      'Lien direct WhatsApp Business (configurez votre jeton & Phone ID dans Paramètres → Messagerie)',
    graphVersion: cfg.graphVersion,
    templateMode: cfg.templateMode === 'template' && Boolean(cfg.templateName),
    templateName: cfg.templateName || null,
    templateLang: cfg.templateLang,
    templateNoParams: cfg.templateNoParams,
    phoneNumberId: cfg.phoneNumberId || null,
    maskedToken: cfg.maskedToken,
    tokenSource: cfg.tokenSource,
    phoneIdSource: cfg.phoneIdSource,
    envChecklist,
  };
}

async function verifyFirebaseBearerToken(authHeader?: string): Promise<{
  uid: string;
  email?: string;
  emailVerified?: boolean;
} | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || !firebaseConfig.apiKey) {
    return null;
  }

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId) return null;
    return {
      uid: user.localId,
      email: user.email,
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}

type ClinicStaffRole = 'titulaire' | 'collaborateur' | 'secretaire' | 'assistant';

type RoleAuthResult =
  | { ok: true; user: { uid: string; email?: string; role: ClinicStaffRole } }
  | { ok: false; status: 401 | 403; error: string };

async function resolveClinicStaffRole(authHeader?: string): Promise<RoleAuthResult> {
  const authUser = await verifyFirebaseBearerToken(authHeader);
  if (!authUser) {
    return {
      ok: false,
      status: 401,
      error: 'Authentification Firebase requise.',
    };
  }

  const idToken = authHeader!.slice('Bearer '.length).trim();
  if (!firebaseConfig.projectId) {
    if ((authUser.email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
      return { ok: true, user: { uid: authUser.uid, email: authUser.email, role: 'titulaire' } };
    }
    return {
      ok: false,
      status: 403,
      error: 'Accès réservé au personnel actif du cabinet.',
    };
  }

  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const staffUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/staff/${encodeURIComponent(authUser.uid)}`;
    const resp = await fetch(staffUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (resp.ok) {
      const docJson = (await resp.json()) as {
        fields?: {
          role?: { stringValue?: string };
          active?: { booleanValue?: boolean };
        };
      };
      const role = docJson.fields?.role?.stringValue || '';
      const active = docJson.fields?.active?.booleanValue === true;
      if (
        active &&
        (role === 'titulaire' || role === 'collaborateur' || role === 'secretaire' || role === 'assistant')
      ) {
        return { ok: true, user: { uid: authUser.uid, email: authUser.email, role } };
      }
      return {
        ok: false,
        status: 403,
        error: 'Compte personnel inactif ou rôle non autorisé.',
      };
    }
  } catch {
    // Fall back to bootstrap admin check only when verified email matches
  }

  if (authUser.emailVerified && (authUser.email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
    return { ok: true, user: { uid: authUser.uid, email: authUser.email, role: 'titulaire' } };
  }
  return {
    ok: false,
    status: 403,
    error: 'Accès réservé au personnel actif du cabinet.',
  };
}

async function requireClinicRole(
  authHeader: string | undefined,
  allowedRoles: ClinicStaffRole[],
  forbiddenMessage: string
): Promise<RoleAuthResult> {
  const res = await resolveClinicStaffRole(authHeader);
  if (!res.ok) {
    return res;
  }
  if (!allowedRoles.includes(res.user.role)) {
    return {
      ok: false,
      status: 403,
      error: forbiddenMessage,
    };
  }
  return res;
}

async function verifyClinicSettingsWriter(authHeader?: string): Promise<{
  uid: string;
  email?: string;
  role: string;
} | null> {
  const res = await requireClinicRole(
    authHeader,
    ['titulaire'],
    'Accès réservé au Praticien Titulaire authentifié.'
  );
  return res.ok ? res.user : null;
}

function isDisallowedIpAddress(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;

  if (ip.startsWith('::ffff:')) {
    return isDisallowedIpAddress(ip.slice('::ffff:'.length));
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true; // Current network, RFC1918, Loopback
    if (a === 169 && b === 254) return true; // Link-local & Cloud Metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC6598
    if (a === 192 && b === 0) return true; // IETF protocol assignments
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a >= 224) return true; // Multicast & Reserved
    return false;
  }

  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // Link-local fe80::/10
    if (ip.startsWith('ff')) return true; // Multicast ff00::/8
    if (ip.startsWith('2001:db8:')) return true; // Documentation
    return false;
  }

  return true;
}

async function validateExternalWebhookTarget(url: URL): Promise<string | null> {
  const hostname = url.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return 'Nom d’hôte manquant dans l’URL du webhook.';
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata'
  ) {
    return "Adresse interne / locale non autorisée : utilisez un chemin /api/... ou une URL HTTPS publique.";
  }

  if (net.isIP(hostname) !== 0) {
    if (isDisallowedIpAddress(hostname)) {
      return "Adresse IP privée, locale ou réservée non autorisée pour les tests externes.";
    }
    return null;
  }

  // Reject hex/octal/integer encoded IP tricks (e.g. http://2130706433 or http://0x7f000001)
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(hostname)) {
    return "Format d'adresse numérique non autorisé.";
  }

  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      return `Impossible de résoudre le nom de domaine « ${hostname} ».`;
    }
    for (const rec of records) {
      if (isDisallowedIpAddress(rec.address)) {
        return `Le domaine « ${hostname} » pointe vers une adresse IP privée ou réservée non autorisée.`;
      }
    }
    return null;
  } catch {
    return `Résolution DNS impossible pour « ${hostname} ».`;
  }
}

type WhatsAppDeliveryState = 'sent' | 'delivered' | 'read' | 'failed';

interface WhatsAppMessageStatusRecord {
  wamid: string;
  status: WhatsAppDeliveryState;
  recipientId?: string;
  updatedAt: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  errorCode?: string;
  errorMessage?: string;
  source: 'api_send' | 'meta_webhook';
}

const MAX_WHATSAPP_STATUS_RECORDS = 2000;
const whatsappMessageStatuses = new Map<string, WhatsAppMessageStatusRecord>();
const whatsappWebhookTelemetry = {
  lastCallbackAt: null as string | null,
  totalStatusCallbacks: 0,
};

const WHATSAPP_STATUS_RANK: Record<WhatsAppDeliveryState, number> = {
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

function mapMetaTimestampToIso(rawTs: unknown): string {
  if (typeof rawTs === 'string' && /^\d{9,13}$/.test(rawTs.trim())) {
    const num = Number(rawTs.trim());
    const ms = rawTs.trim().length <= 10 ? num * 1000 : num;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    const ms = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function recordWhatsAppMessageStatus(
  rawWamid: string,
  nextState: WhatsAppDeliveryState,
  opts?: {
    recipientId?: string;
    timestampIso?: string;
    errorCode?: string;
    errorMessage?: string;
    source?: 'api_send' | 'meta_webhook';
  }
): void {
  const wamid = rawWamid.trim().slice(0, 140);
  if (!wamid) return;
  const nowIso = opts?.timestampIso || new Date().toISOString();
  const existing = whatsappMessageStatuses.get(wamid);
  const currentRank = existing ? WHATSAPP_STATUS_RANK[existing.status] : 0;
  const incomingRank = WHATSAPP_STATUS_RANK[nextState];

  // Ne pas rétrograder un message déjà Délivré/Lu si un callback "sent" arrive en retard
  const effectiveStatus: WhatsAppDeliveryState =
    existing && existing.status === 'read' && (nextState === 'sent' || nextState === 'delivered')
      ? 'read'
      : existing && existing.status === 'delivered' && nextState === 'sent'
      ? 'delivered'
      : incomingRank >= currentRank
      ? nextState
      : existing?.status || nextState;

  const updated: WhatsAppMessageStatusRecord = {
    wamid,
    status: effectiveStatus,
    recipientId: opts?.recipientId || existing?.recipientId,
    updatedAt: nowIso,
    sentAt: nextState === 'sent' ? nowIso : existing?.sentAt,
    deliveredAt: nextState === 'delivered' ? nowIso : existing?.deliveredAt,
    readAt: nextState === 'read' ? nowIso : existing?.readAt,
    failedAt: nextState === 'failed' ? nowIso : existing?.failedAt,
    errorCode: opts?.errorCode || existing?.errorCode,
    errorMessage: opts?.errorMessage || existing?.errorMessage,
    source: opts?.source || existing?.source || 'meta_webhook',
  };

  if (whatsappMessageStatuses.has(wamid)) {
    whatsappMessageStatuses.delete(wamid);
  }
  whatsappMessageStatuses.set(wamid, updated);
  while (whatsappMessageStatuses.size > MAX_WHATSAPP_STATUS_RECORDS) {
    const oldestKey = whatsappMessageStatuses.keys().next().value;
    if (!oldestKey) break;
    whatsappMessageStatuses.delete(oldestKey);
  }
}

function normalizePhoneForSms(rawPhone: string): string {
  const trimmed = rawPhone.trim().replace(/[\s().-]/g, '');
  if (trimmed.startsWith('00')) {
    return `+${trimmed.slice(2)}`;
  }
  if (/^0[567]\d{8}$/.test(trimmed)) {
    return `+212${trimmed.slice(1)}`;
  }
  if (/^212[5-9]\d{8}$/.test(trimmed)) {
    return `+${trimmed}`;
  }
  return trimmed;
}

function normalizePhoneDigitsForWhatsApp(rawPhone: string): string {
  const trimmed = (rawPhone || '').trim().replace(/[\s().-]/g, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    return trimmed.slice(1).replace(/\D/g, '');
  }
  if (trimmed.startsWith('00')) {
    return trimmed.slice(2).replace(/\D/g, '');
  }
  const digits = trimmed.replace(/\D/g, '');
  if (/^0[567]\d{8}$/.test(digits)) {
    return `212${digits.slice(1)}`;
  }
  return digits;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');

  const allowedNativeOrigins = new Set<string>([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'capacitor://localhost',
    'https://localhost',
    'http://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
  const appUrlOrigin = (() => {
    try {
      return process.env.APP_URL ? new URL(process.env.APP_URL).origin : '';
    } catch {
      return '';
    }
  })();
  if (appUrlOrigin) {
    allowedNativeOrigins.add(appUrlOrigin);
  }
  if (appUrlOrigin.includes('://ais-dev-')) {
    allowedNativeOrigins.add(appUrlOrigin.replace('://ais-dev-', '://ais-pre-'));
  }

  const publicWebhookPaths = new Set<string>([
    '/api/whatsapp/webhook',
    '/api/whatsapp/webhook/',
    '/api/sms/webhook',
    '/api/sms/webhook/',
    '/api/twilio/webhook',
    '/api/twilio/webhook/',
  ]);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    if (isProd) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      const origin = req.headers.origin;
      const requestHostOrigin = req.headers.host ? `https://${req.headers.host}` : '';
      const requestHttpHostOrigin = req.headers.host ? `http://${req.headers.host}` : '';

      if (publicWebhookPaths.has(req.path)) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Hub-Signature-256, X-Twilio-Signature'
        );
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Cache-Control', 'no-store');
      } else if (
        origin &&
        (allowedNativeOrigins.has(origin) ||
          origin === requestHostOrigin ||
          origin === requestHttpHostOrigin)
      ) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(webhookLoggingMiddleware);

  const webhookRoutes = ['/api/whatsapp/webhook', '/api/sms/webhook', '/api/twilio/webhook'];
  app.use(
    webhookRoutes,
    express.json({ limit: '512kb', verify: captureWebhookRawBody }),
    express.urlencoded({ extended: false, limit: '256kb', verify: captureWebhookRawBody }),
    express.text({
      type: ['text/*', 'application/xml', 'text/xml'],
      limit: '256kb',
      verify: captureWebhookRawBody,
    }),
    webhookParseErrorMiddleware
  );

  app.use(express.json({ limit: '512kb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(webhookParseErrorMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: isProd ? 'production' : 'development',
      firebase: {
        configured: Boolean(firebaseConfig.projectId && firebaseConfig.apiKey),
        projectId: firebaseConfig.projectId || null,
        firestoreDatabaseId: firebaseConfig.firestoreDatabaseId || '(default)',
      },
      smsGateway: getSmsGatewayStatus(),
      whatsappGateway: getWhatsAppGatewayStatus(),
      serverTime: new Date().toISOString(),
    });
  });

  function isCookieCheckRedirect(status: number, location: string | null): boolean {
    if (status < 300 || status >= 400) return false;
    return (location || '').toLowerCase().includes('__cookie_check');
  }

  function isAuthProxyRedirect(status: number, location: string | null): boolean {
    if (status < 300 || status >= 400) return false;
    const normalized = (location || '').toLowerCase();
    return (
      normalized.includes('__cookie_check') ||
      normalized.includes('accounts.google.com') ||
      normalized.includes('servicelogin') ||
      normalized.includes('/signin')
    );
  }

  async function probePublicPwaOrigin(originUrl: string): Promise<{
    url: string;
    reachable: boolean;
    status: number | null;
    redirectedToAuth: boolean;
    cookieCheckRequired: boolean;
    hasManifest: boolean;
    redirectLocation: string | null;
  }> {
    const normalizedOrigin = originUrl.replace(/\/+$/, '');
    if (normalizedOrigin.includes('://ais-dev-')) {
      return {
        url: normalizedOrigin,
        reachable: false,
        status: 401,
        redirectedToAuth: true,
        cookieCheckRequired: true,
        hasManifest: false,
        redirectLocation: null,
      };
    }

    try {
      const resp = await fetch(`${normalizedOrigin}/`, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(4000),
      });
      const redirectLocation = resp.headers.get('location') || null;
      const cookieCheckRequired = isCookieCheckRedirect(resp.status, redirectLocation);
      const redirectedToAuth = isAuthProxyRedirect(resp.status, redirectLocation);
      const htmlOk = !redirectedToAuth && resp.status >= 200 && resp.status < 300;

      let hasManifest = false;
      if (htmlOk) {
        try {
          const manifestResp = await fetch(`${normalizedOrigin}/manifest.webmanifest`, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(3000),
          });
          const ct = (manifestResp.headers.get('content-type') || '').toLowerCase();
          hasManifest =
            manifestResp.ok && (ct.includes('manifest') || ct.includes('json'));
        } catch {
          hasManifest = false;
        }
      }

      return {
        url: normalizedOrigin,
        reachable: htmlOk,
        status: resp.status,
        redirectedToAuth,
        cookieCheckRequired,
        hasManifest,
        redirectLocation,
      };
    } catch {
      return {
        url: normalizedOrigin,
        reachable: false,
        status: null,
        redirectedToAuth: false,
        cookieCheckRequired: false,
        hasManifest: false,
        redirectLocation: null,
      };
    }
  }

  app.get('/api/deployment-status', async (req, res) => {
    const currentUrl = (process.env.APP_URL || '').trim();
    const sharedUrl = currentUrl.includes('://ais-dev-')
      ? currentUrl.replace('://ais-dev-', '://ais-pre-')
      : currentUrl;
    const firebaseHostingUrl = firebaseConfig.projectId
      ? `https://${firebaseConfig.projectId}.web.app`
      : '';

    const rawTargetParam = typeof req.query.targetUrl === 'string' ? req.query.targetUrl.trim() : '';

    const [sharedProbe, firebaseProbe, targetProbe] = await Promise.all([
      (async () => {
        if (!sharedUrl) {
          return {
            isSharedLive: false,
            sharedHttpStatus: null as number | null,
            redirectedToAuth: false,
            cookieCheckRequired: false,
            redirectLocation: null as string | null,
          };
        }
        if (!currentUrl.includes('://ais-dev-') && !currentUrl.includes('://ais-pre-')) {
          return {
            isSharedLive: true,
            sharedHttpStatus: 200,
            redirectedToAuth: false,
            cookieCheckRequired: false,
            redirectLocation: null as string | null,
          };
        }
        try {
          const checkResp = await fetch(`${sharedUrl.replace(/\/+$/, '')}/api/health`, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(3500),
          });
          const redirectLocation = checkResp.headers.get('location') || null;
          const cookieCheckRequired = isCookieCheckRedirect(checkResp.status, redirectLocation);
          const redirectedToAuth = isAuthProxyRedirect(checkResp.status, redirectLocation);
          const isLive = !redirectedToAuth && checkResp.status >= 200 && checkResp.status < 300;
          return {
            isSharedLive: isLive,
            sharedHttpStatus: checkResp.status,
            redirectedToAuth,
            cookieCheckRequired,
            redirectLocation,
          };
        } catch {
          return {
            isSharedLive: false,
            sharedHttpStatus: null as number | null,
            redirectedToAuth: false,
            cookieCheckRequired: false,
            redirectLocation: null as string | null,
          };
        }
      })(),
      firebaseHostingUrl
        ? probePublicPwaOrigin(firebaseHostingUrl)
        : Promise.resolve(null),
      (async () => {
        if (!rawTargetParam) return null;
        try {
          const parsed = new URL(rawTargetParam);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
          if (
            firebaseHostingUrl &&
            parsed.origin.toLowerCase() === firebaseHostingUrl.toLowerCase()
          ) {
            return null; // Reuses firebaseProbe below
          }
          const ssrfError = await validateExternalWebhookTarget(parsed);
          if (ssrfError) return null;
          return await probePublicPwaOrigin(parsed.origin);
        } catch {
          return null;
        }
      })(),
    ]);

    const resolvedTargetCheck =
      rawTargetParam &&
      firebaseProbe &&
      rawTargetParam.replace(/\/+$/, '').toLowerCase() === firebaseHostingUrl.toLowerCase()
        ? {
            url: firebaseProbe.url,
            reachable: firebaseProbe.reachable,
            status: firebaseProbe.status,
            redirectedToAuth: firebaseProbe.redirectedToAuth,
            cookieCheckRequired: firebaseProbe.cookieCheckRequired,
            hasManifest: firebaseProbe.hasManifest,
          }
        : targetProbe
        ? {
            url: targetProbe.url,
            reachable: targetProbe.reachable,
            status: targetProbe.status,
            redirectedToAuth: targetProbe.redirectedToAuth,
            cookieCheckRequired: targetProbe.cookieCheckRequired,
            hasManifest: targetProbe.hasManifest,
          }
        : null;

    res.json({
      currentUrl,
      sharedUrl,
      isSharedLive: sharedProbe.isSharedLive,
      sharedHttpStatus: sharedProbe.sharedHttpStatus,
      redirectedToAuth: sharedProbe.redirectedToAuth,
      cookieCheckRequired: sharedProbe.cookieCheckRequired,
      redirectLocation: sharedProbe.redirectLocation,
      firebaseHostingUrl,
      isFirebaseHostingLive: Boolean(firebaseProbe?.reachable),
      firebaseHttpStatus: firebaseProbe?.status ?? null,
      targetCheck: resolvedTargetCheck,
    });
  });

  app.get('/api/sms/status', (_req, res) => {
    res.json(getSmsGatewayStatus());
  });

  app.post('/api/sms/send', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire', 'collaborateur', 'secretaire'],
      "Action non autorisée : l'envoi de rappels SMS est réservé aux praticiens et au secrétariat."
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        delivered: false,
        error: authResult.error,
      });
      return;
    }
    const authUser = authResult.user;

    const body = (req.body || {}) as {
      to?: unknown;
      message?: unknown;
      patientName?: unknown;
      appointmentId?: unknown;
      clinicName?: unknown;
    };

    const rawTo = typeof body.to === 'string' ? body.to.trim() : '';
    const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';

    if (rawTo.replace(/\D/g, '').length < 6 || !rawMessage) {
      res.status(400).json({
        ok: false,
        delivered: false,
        error: 'Numéro de téléphone et contenu du message requis.',
      });
      return;
    }

    const normalizedTo = normalizePhoneForSms(rawTo);
    const safeMessage = rawMessage.slice(0, 480);
    const status = getSmsGatewayStatus();

    if (status.provider === 'twilio') {
      try {
        const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
        const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
        const from = (process.env.TWILIO_FROM_NUMBER || '').trim();
        const messagingServiceSid = (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim();
        const credentials = Buffer.from(`${sid}:${token}`).toString('base64');

        const formParams = new URLSearchParams({
          To: normalizedTo,
          Body: safeMessage,
        });
        if (from) {
          formParams.set('From', from);
        } else if (messagingServiceSid) {
          formParams.set('MessagingServiceSid', messagingServiceSid);
        }

        const twilioRes = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${credentials}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: formParams.toString(),
            signal: AbortSignal.timeout(15000),
          }
        );

        const twilioJson = (await twilioRes.json().catch(() => ({}))) as {
          sid?: string;
          message?: string;
          status?: string;
          code?: number;
        };

        if (!twilioRes.ok) {
          const codeLabel = twilioJson.code ? ` [Code Twilio ${twilioJson.code}]` : '';
          res.status(502).json({
            ok: false,
            delivered: false,
            mode: 'twilio',
            error:
              (twilioJson.message || `Erreur opérateur Twilio (${twilioRes.status}).`) + codeLabel,
          });
          return;
        }

        res.json({
          ok: true,
          delivered: true,
          mode: 'twilio',
          providerId: twilioJson.sid || null,
          to: normalizedTo,
        });
        return;
      } catch (err) {
        res.status(502).json({
          ok: false,
          delivered: false,
          mode: 'twilio',
          error: err instanceof Error ? err.message : 'Erreur réseau vers Twilio.',
        });
        return;
      }
    }

    if (status.provider === 'webhook') {
      try {
        const webhookUrl = (process.env.SMS_WEBHOOK_URL || '').trim();
        const webhookToken = (process.env.SMS_WEBHOOK_TOKEN || '').trim();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (webhookToken) {
          headers.Authorization = `Bearer ${webhookToken}`;
        }

        const hookRes = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to: normalizedTo,
            message: safeMessage,
            patientName: typeof body.patientName === 'string' ? body.patientName : '',
            appointmentId: typeof body.appointmentId === 'string' ? body.appointmentId : '',
            clinicName: typeof body.clinicName === 'string' ? body.clinicName : 'Gestion de cabinet dentaire Dr. Sara Bchi',
            requestedByUid: authUser.uid,
            requestedByEmail: authUser.email || '',
          }),
          signal: AbortSignal.timeout(15000),
        });

        const hookJson = (await hookRes.json().catch(() => ({}))) as { id?: string; message?: string };
        if (!hookRes.ok) {
          res.status(502).json({
            ok: false,
            delivered: false,
            mode: 'webhook',
            error: hookJson.message || `Erreur passerelle SMS (${hookRes.status}).`,
          });
          return;
        }

        res.json({
          ok: true,
          delivered: true,
          mode: 'webhook',
          providerId: hookJson.id || null,
          to: normalizedTo,
        });
        return;
      } catch (err) {
        res.status(502).json({
          ok: false,
          delivered: false,
          mode: 'webhook',
          error: err instanceof Error ? err.message : 'Erreur réseau vers la passerelle SMS.',
        });
        return;
      }
    }

    const smsUri = safeMessage
      ? `sms:${normalizedTo}?body=${encodeURIComponent(safeMessage)}`
      : `sms:${normalizedTo}`;

    res.json({
      ok: true,
      delivered: false,
      mode: 'simulation',
      reason: 'PASSERELLE_NON_CONFIGURÉE',
      to: normalizedTo,
      smsUri,
      detail:
        'Passerelle SMS opérateur non configurée côté serveur (TWILIO_*). Le lien natif Messages (sms:) est prêt pour vos tests et le rappel a été journalisé.',
    });
  });

  app.get('/api/whatsapp/status', (_req, res) => {
    res.json(getWhatsAppGatewayStatus());
  });

  app.get('/api/whatsapp/config', async (req, res) => {
    const writer = await verifyClinicSettingsWriter(req.headers.authorization);
    if (!writer) {
      res.status(403).json({
        ok: false,
        error: 'Accès réservé au Praticien Titulaire authentifié.',
      });
      return;
    }
    res.json({
      ok: true,
      status: getWhatsAppGatewayStatus(),
    });
  });

  app.post('/api/whatsapp/config', async (req, res) => {
    const writer = await verifyClinicSettingsWriter(req.headers.authorization);
    if (!writer) {
      res.status(403).json({
        ok: false,
        error: 'Accès réservé au Praticien Titulaire authentifié.',
      });
      return;
    }

    const body = (req.body || {}) as {
      accessToken?: unknown;
      phoneNumberId?: unknown;
      graphVersion?: unknown;
      templateMode?: unknown;
      templateName?: unknown;
      templateLang?: unknown;
      templateNoParams?: unknown;
    };

    if (typeof body.accessToken === 'string') {
      const cleanedToken = body.accessToken.trim().replace(/\s+/g, '');
      if (cleanedToken.length > 0) {
        if (cleanedToken.length < 20 || cleanedToken.length > 1024) {
          res.status(400).json({
            ok: false,
            error: "Le jeton d'accès Meta/WhatsApp semble incomplet ou invalide.",
          });
          return;
        }
        runtimeWhatsAppConfig.accessToken = cleanedToken;
      }
    }

    if (typeof body.phoneNumberId === 'string') {
      const cleanedPhoneId = body.phoneNumberId.trim();
      if (cleanedPhoneId.length > 0) {
        if (isLikelyPhoneNumberInsteadOfMetaId(cleanedPhoneId)) {
          res.status(400).json({
            ok: false,
            error:
              "Le Phone Number ID Meta doit contenir uniquement les chiffres de l'identifiant technique (ex. 582910384726195 dans Meta Developers → API Setup), et non votre numéro de téléphone (+212... ou 06...).",
          });
          return;
        }
        runtimeWhatsAppConfig.phoneNumberId = cleanedPhoneId;
      } else {
        delete runtimeWhatsAppConfig.phoneNumberId;
      }
    }

    if (typeof body.graphVersion === 'string') {
      const cleanedVersion = body.graphVersion.trim();
      if (cleanedVersion) {
        if (!/^v\d+\.\d+$/.test(cleanedVersion)) {
          res.status(400).json({
            ok: false,
            error: 'Format de version Graph API invalide (exemple attendu : v25.0).',
          });
          return;
        }
        runtimeWhatsAppConfig.graphVersion = cleanedVersion;
      }
    }

    if (body.templateMode === 'text' || body.templateMode === 'template') {
      runtimeWhatsAppConfig.templateMode = body.templateMode;
    }

    if (typeof body.templateName === 'string') {
      const cleanedTpl = body.templateName.trim().slice(0, 120);
      if (cleanedTpl && !/^[a-z0-9_.-]+$/i.test(cleanedTpl)) {
        res.status(400).json({
          ok: false,
          error:
            'Nom de template Meta invalide (utilisez uniquement lettres, chiffres et underscores, ex. hello_world).',
        });
        return;
      }
      runtimeWhatsAppConfig.templateName = cleanedTpl;
    }

    if (typeof body.templateLang === 'string') {
      const cleanedLang = body.templateLang.trim().slice(0, 20);
      if (cleanedLang) {
        runtimeWhatsAppConfig.templateLang = cleanedLang;
      }
    }

    if (typeof body.templateNoParams === 'boolean') {
      runtimeWhatsAppConfig.templateNoParams = body.templateNoParams;
    }

    res.json({
      ok: true,
      status: getWhatsAppGatewayStatus(),
    });
  });

  app.delete('/api/whatsapp/config', async (req, res) => {
    const writer = await verifyClinicSettingsWriter(req.headers.authorization);
    if (!writer) {
      res.status(403).json({
        ok: false,
        error: 'Accès réservé au Praticien Titulaire authentifié.',
      });
      return;
    }
    delete runtimeWhatsAppConfig.accessToken;
    delete runtimeWhatsAppConfig.phoneNumberId;
    delete runtimeWhatsAppConfig.graphVersion;
    delete runtimeWhatsAppConfig.templateMode;
    delete runtimeWhatsAppConfig.templateName;
    delete runtimeWhatsAppConfig.templateLang;
    delete runtimeWhatsAppConfig.templateNoParams;

    res.json({
      ok: true,
      status: getWhatsAppGatewayStatus(),
    });
  });

  app.post('/api/whatsapp/send', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire', 'collaborateur', 'secretaire'],
      "Action non autorisée : l'envoi de rappels WhatsApp est réservé aux praticiens et au secrétariat."
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        delivered: false,
        error: authResult.error,
      });
      return;
    }
    const authUser = authResult.user;

    const body = (req.body || {}) as {
      to?: unknown;
      message?: unknown;
      patientName?: unknown;
      appointmentId?: unknown;
      appointmentDate?: unknown;
      appointmentTime?: unknown;
      actType?: unknown;
      clinicName?: unknown;
      templateMode?: unknown;
      templateName?: unknown;
      templateLang?: unknown;
      templateNoParams?: unknown;
    };

    const rawTo = typeof body.to === 'string' ? body.to.trim() : '';
    const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
    const waDigits = normalizePhoneDigitsForWhatsApp(rawTo);

    if (waDigits.length < 6 || !rawMessage) {
      res.status(400).json({
        ok: false,
        delivered: false,
        error: 'Numéro de téléphone WhatsApp valide et contenu du message requis.',
      });
      return;
    }

    const safeMessage = rawMessage.slice(0, 1000);
    const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(safeMessage)}`;
    const status = getWhatsAppGatewayStatus();
    const cfg = resolveEffectiveWhatsAppConfig();

    if (status.provider === 'whatsapp_cloud_api') {
      if (isLikelyPhoneNumberInsteadOfMetaId(cfg.phoneNumberId)) {
        res.status(400).json({
          ok: false,
          delivered: false,
          mode: 'whatsapp_cloud_api',
          waUrl,
          error: `Le Phone Number ID configuré (« ${cfg.phoneNumberId} ») ressemble à un numéro de téléphone. Dans Paramètres → Messagerie (ou Secrets), indiquez l'ID numérique technique (~15 chiffres) affiché sous votre numéro dans Meta Developers → API Setup.`,
        });
        return;
      }

      try {
        const businessToken = cfg.accessToken;
        const phoneNumberId = cfg.phoneNumberId;

        const requestedMode =
          body.templateMode === 'text' || body.templateMode === 'template'
            ? body.templateMode
            : cfg.templateMode;
        const requestedTemplateName =
          typeof body.templateName === 'string' && body.templateName.trim()
            ? body.templateName.trim()
            : cfg.templateName;
        const useTemplatePayload =
          requestedMode === 'template' && Boolean(requestedTemplateName);

        const templateName = requestedTemplateName;
        const templateLang =
          typeof body.templateLang === 'string' && body.templateLang.trim()
            ? body.templateLang.trim()
            : cfg.templateLang;

        const safePatientName =
          typeof body.patientName === 'string' && body.patientName.trim()
            ? body.patientName.trim().slice(0, 100)
            : 'Patient';
        const safeDate =
          typeof body.appointmentDate === 'string' && body.appointmentDate.trim()
            ? body.appointmentDate.trim().slice(0, 30)
            : '';
        const safeTime =
          typeof body.appointmentTime === 'string' && body.appointmentTime.trim()
            ? body.appointmentTime.trim().slice(0, 15)
            : '';
        const safeAct =
          typeof body.actType === 'string' && body.actType.trim()
            ? body.actType.trim().slice(0, 120)
            : 'Consultation';

        const noParamsTemplate =
          typeof body.templateNoParams === 'boolean'
            ? body.templateNoParams
            : templateName.toLowerCase() === 'hello_world' || cfg.templateNoParams;
        const effectiveLang =
          templateName.toLowerCase() === 'hello_world' && !body.templateLang
            ? 'en_US'
            : templateLang;

        const graphPayload = useTemplatePayload
          ? {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: waDigits,
              type: 'template',
              template: noParamsTemplate
                ? {
                    name: templateName,
                    language: { code: effectiveLang },
                  }
                : {
                    name: templateName,
                    language: { code: effectiveLang },
                    components: [
                      {
                        type: 'body',
                        parameters: [
                          { type: 'text', text: safePatientName },
                          { type: 'text', text: safeDate || 'prochainement' },
                          { type: 'text', text: safeTime || 'confirmée' },
                          { type: 'text', text: safeAct },
                        ],
                      },
                    ],
                  },
            }
          : {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: waDigits,
              type: 'text',
              text: {
                preview_url: false,
                body: safeMessage,
              },
            };

        const metaRes = await fetch(
          `https://graph.facebook.com/${encodeURIComponent(cfg.graphVersion)}/${encodeURIComponent(phoneNumberId)}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${businessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(graphPayload),
            signal: AbortSignal.timeout(15000),
          }
        );

        const metaJson = (await metaRes.json().catch(() => ({}))) as {
          messages?: Array<{ id?: string }>;
          error?: { message?: string; code?: number };
        };

        if (!metaRes.ok) {
          res.status(502).json({
            ok: false,
            delivered: false,
            mode: 'whatsapp_cloud_api',
            waUrl,
            error:
              metaJson.error?.message ||
              `Erreur API WhatsApp Business (${metaRes.status}).`,
          });
          return;
        }

        const providerId = metaJson.messages?.[0]?.id || null;
        if (providerId) {
          recordWhatsAppMessageStatus(providerId, 'sent', {
            recipientId: waDigits,
            timestampIso: new Date().toISOString(),
            source: 'api_send',
          });
        }

        res.json({
          ok: true,
          delivered: true,
          mode: 'whatsapp_cloud_api',
          providerId,
          to: `+${waDigits}`,
          waUrl,
        });
        return;
      } catch (err) {
        res.status(502).json({
          ok: false,
          delivered: false,
          mode: 'whatsapp_cloud_api',
          waUrl,
          error:
            err instanceof Error
              ? err.message
              : "Erreur réseau vers l'API WhatsApp Business.",
        });
        return;
      }
    }

    if (status.provider === 'webhook') {
      try {
        const webhookUrl = (process.env.WHATSAPP_WEBHOOK_URL || '').trim();
        const webhookToken = (process.env.WHATSAPP_WEBHOOK_TOKEN || '').trim();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (webhookToken) {
          headers.Authorization = `Bearer ${webhookToken}`;
        }

        const hookRes = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            channel: 'whatsapp',
            to: `+${waDigits}`,
            digits: waDigits,
            message: safeMessage,
            patientName: typeof body.patientName === 'string' ? body.patientName : '',
            appointmentId: typeof body.appointmentId === 'string' ? body.appointmentId : '',
            appointmentDate: typeof body.appointmentDate === 'string' ? body.appointmentDate : '',
            appointmentTime: typeof body.appointmentTime === 'string' ? body.appointmentTime : '',
            actType: typeof body.actType === 'string' ? body.actType : '',
            clinicName:
              typeof body.clinicName === 'string'
                ? body.clinicName
                : 'Gestion de cabinet dentaire Dr. Sara Bchi',
            requestedByUid: authUser.uid,
            requestedByEmail: authUser.email || '',
          }),
          signal: AbortSignal.timeout(15000),
        });

        const hookJson = (await hookRes.json().catch(() => ({}))) as {
          id?: string;
          message?: string;
        };
        if (!hookRes.ok) {
          res.status(502).json({
            ok: false,
            delivered: false,
            mode: 'webhook',
            waUrl,
            error:
              hookJson.message ||
              `Erreur passerelle WhatsApp (${hookRes.status}).`,
          });
          return;
        }

        res.json({
          ok: true,
          delivered: true,
          mode: 'webhook',
          providerId: hookJson.id || null,
          to: `+${waDigits}`,
          waUrl,
        });
        return;
      } catch (err) {
        res.status(502).json({
          ok: false,
          delivered: false,
          mode: 'webhook',
          waUrl,
          error:
            err instanceof Error
              ? err.message
              : 'Erreur réseau vers la passerelle WhatsApp.',
        });
        return;
      }
    }

    res.json({
      ok: true,
      delivered: false,
      mode: 'fallback_link',
      reason: 'WHATSAPP_API_NON_CONFIGURÉE',
      to: `+${waDigits}`,
      waUrl,
      detail:
        "API WhatsApp Business non configurée côté serveur (WHATSAPP_BUSINESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID). Ouverture de WhatsApp via lien pré-rempli.",
    });
  });

  app.get('/api/whatsapp/webhook', (req, res) => {
    const verifyToken = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === undefined && token === undefined && challenge === undefined) {
      res.status(200).json({
        ok: true,
        service: 'Meta WhatsApp Cloud API Webhook',
        verifyTokenConfigured: Boolean(verifyToken),
        message:
          "Route webhook prête. Pour la validation dans Meta Developers, publiez l'app et utilisez l'URL publique partagée (ais-pre-...) avec ?hub.mode=subscribe.",
      });
      return;
    }

    if (mode === 'subscribe' && verifyToken && token === verifyToken && typeof challenge === 'string') {
      res.status(200).type('text/plain').send(challenge);
      return;
    }

    res.locals.webhookDiagnosticHint = verifyToken
      ? 'Validation Meta refusée : hub.verify_token différent de WHATSAPP_WEBHOOK_VERIFY_TOKEN.'
      : 'WHATSAPP_WEBHOOK_VERIFY_TOKEN non configuré dans les Secrets serveur.';
    res.status(403).json({
      ok: false,
      error: String(res.locals.webhookDiagnosticHint),
    });
  });

  app.post('/api/whatsapp/webhook', (req, res) => {
    const eventId = `wa-${Date.now()}`;
    const appSecretConfigured = Boolean(
      (process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '').trim()
    );
    const sigReport = verifyWebhookSignature(req as WebhookRequest, 'whatsapp');

    if (appSecretConfigured && sigReport.status !== 'valid') {
      res.locals.webhookDiagnosticHint =
        'Signature X-Hub-Signature-256 invalide ou absente : mise à jour de statut ignorée.';
      res.status(403).json({
        ok: false,
        received: false,
        channel: 'whatsapp',
        eventId,
        error: 'Signature Meta Webhook invalide.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            statuses?: Array<{
              id?: unknown;
              status?: unknown;
              timestamp?: unknown;
              recipient_id?: unknown;
              errors?: Array<{ code?: unknown; title?: unknown; message?: unknown }>;
            }>;
          };
        }>;
      }>;
    };

    let processedStatuses = 0;
    const entries = Array.isArray(body.entry) ? body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
        for (const item of statuses) {
          const wamid = typeof item?.id === 'string' ? item.id.trim() : '';
          const rawStatus = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : '';
          if (
            !wamid ||
            (rawStatus !== 'sent' &&
              rawStatus !== 'delivered' &&
              rawStatus !== 'read' &&
              rawStatus !== 'failed')
          ) {
            continue;
          }
          const firstErr = Array.isArray(item.errors) ? item.errors[0] : undefined;
          const errorCode =
            firstErr?.code !== undefined ? String(firstErr.code).slice(0, 40) : undefined;
          const errorMessage =
            typeof firstErr?.title === 'string'
              ? firstErr.title.slice(0, 200)
              : typeof firstErr?.message === 'string'
              ? firstErr.message.slice(0, 200)
              : undefined;
          recordWhatsAppMessageStatus(wamid, rawStatus, {
            recipientId: typeof item.recipient_id === 'string' ? item.recipient_id.slice(0, 40) : undefined,
            timestampIso: mapMetaTimestampToIso(item.timestamp),
            errorCode,
            errorMessage,
            source: 'meta_webhook',
          });
          processedStatuses += 1;
        }
      }
    }

    if (processedStatuses > 0) {
      whatsappWebhookTelemetry.lastCallbackAt = new Date().toISOString();
      whatsappWebhookTelemetry.totalStatusCallbacks += processedStatuses;
    }

    res.status(200).json({
      ok: true,
      received: true,
      channel: 'whatsapp',
      eventId,
      processedStatuses,
    });
  });

  app.get('/api/whatsapp/message-statuses', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire', 'collaborateur', 'secretaire'],
      'Accès réservé aux praticiens et au secrétariat actif du cabinet.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        error: authResult.error,
      });
      return;
    }

    const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
    const requestedIds = rawIds
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 140)
      .slice(0, 100);

    const statuses: Record<string, WhatsAppMessageStatusRecord> = {};
    for (const id of requestedIds) {
      const record = whatsappMessageStatuses.get(id);
      if (record) {
        statuses[id] = record;
      }
    }

    const verifyTokenConfigured = Boolean((process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim());
    const appSecretConfigured = Boolean(
      (process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '').trim()
    );
    const hasMetaVerifyLog = getWebhookLogs('whatsapp').some(
      (entry) =>
        entry.eventType === 'meta_verify_challenge_ok' ||
        entry.eventType === 'delivery_status' ||
        entry.eventType === 'inbound_message'
    );

    res.json({
      ok: true,
      webhookStatus: {
        webhookConfigured:
          verifyTokenConfigured ||
          whatsappWebhookTelemetry.totalStatusCallbacks > 0 ||
          hasMetaVerifyLog,
        verifyTokenConfigured,
        appSecretConfigured,
        lastWebhookAt: whatsappWebhookTelemetry.lastCallbackAt,
        totalStatusCallbacks: whatsappWebhookTelemetry.totalStatusCallbacks,
      },
      statuses,
    });
  });

  const handleSmsOrTwilioGetWebhook = (_req: express.Request, res: express.Response) => {
    res.status(200).json({
      ok: true,
      service: 'Twilio SMS Status & Inbound Webhook',
      endpoints: ['/api/sms/webhook', '/api/twilio/webhook'],
      acceptedContentTypes: ['application/x-www-form-urlencoded', 'application/json'],
    });
  };

  const handleSmsOrTwilioPostWebhook = (req: express.Request, res: express.Response) => {
    if (req.is('application/x-www-form-urlencoded') || req.headers.accept?.includes('xml')) {
      res.status(200).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response/>');
      return;
    }
    res.status(200).json({
      ok: true,
      received: true,
      channel: req.path.includes('/sms/') ? 'sms' : 'twilio',
    });
  };

  app.get('/api/sms/webhook', handleSmsOrTwilioGetWebhook);
  app.post('/api/sms/webhook', handleSmsOrTwilioPostWebhook);
  app.get('/api/twilio/webhook', handleSmsOrTwilioGetWebhook);
  app.post('/api/twilio/webhook', handleSmsOrTwilioPostWebhook);

  app.get('/api/diagnostics/webhooks', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire'],
      'Diagnostics webhook réservés au Praticien Titulaire authentifié.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        error: authResult.error,
      });
      return;
    }

    const currentAppUrl = (process.env.APP_URL || '').trim();
    const sharedPublicUrl = currentAppUrl.includes('://ais-dev-')
      ? currentAppUrl.replace('://ais-dev-', '://ais-pre-')
      : currentAppUrl;

    const rawChannel = typeof req.query.channel === 'string' ? req.query.channel.trim() : '';
    const channelFilter: WebhookChannel | undefined =
      rawChannel === 'whatsapp' || rawChannel === 'sms' || rawChannel === 'twilio'
        ? rawChannel
        : undefined;

    const allLogs = getWebhookLogs();
    const filteredLogs = channelFilter ? getWebhookLogs(channelFilter) : allLogs;

    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      currentAppUrl,
      sharedPublicUrl,
      verifyTokenConfigured: Boolean((process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim()),
      signatureSecretsConfigured: {
        metaAppSecret: Boolean(
          (process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '').trim()
        ),
        twilioAuthToken: Boolean((process.env.TWILIO_AUTH_TOKEN || '').trim()),
      },
      totalCaptured: allLogs.length,
      routes: {
        whatsapp: '/api/whatsapp/webhook',
        sms: '/api/sms/webhook',
        twilio: '/api/twilio/webhook',
      },
      recentEvents: filteredLogs,
    });
  });

  app.delete('/api/diagnostics/webhooks', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire'],
      'Effacement du journal webhook réservé au Praticien Titulaire authentifié.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        error: authResult.error,
      });
      return;
    }

    const clearedCount = clearWebhookLogs();
    res.json({
      ok: true,
      clearedCount,
      recentEvents: [],
    });
  });

  app.post('/api/diagnostics/test-webhook', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire'],
      'Test de connectivité webhook réservé au Praticien Titulaire authentifié.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        error: authResult.error,
      });
      return;
    }

    const body = (req.body || {}) as {
      targetUrl?: unknown;
      channel?: unknown;
      mode?: unknown;
      verifyTokenOverride?: unknown;
    };

    const channel =
      body.channel === 'twilio' ? 'twilio' : body.channel === 'sms' ? 'sms' : 'whatsapp';
    const mode = body.mode === 'get_challenge' ? 'get_challenge' : 'post_sample';
    const rawTarget = typeof body.targetUrl === 'string' ? body.targetUrl.trim() : '';
    const verifyOverride =
      typeof body.verifyTokenOverride === 'string' ? body.verifyTokenOverride.trim() : '';

    const defaultPath =
      channel === 'sms'
        ? '/api/sms/webhook'
        : channel === 'twilio'
        ? '/api/twilio/webhook'
        : '/api/whatsapp/webhook';
    let resolvedUrl: URL;
    let isInternalDirect = false;

    try {
      if (!rawTarget || rawTarget.startsWith('/')) {
        const pathPart = rawTarget || defaultPath;
        const candidateUrl = new URL(pathPart, `http://127.0.0.1:${PORT}`);
        if (!publicWebhookPaths.has(candidateUrl.pathname)) {
          res.status(400).json({
            ok: false,
            error:
              'Chemin interne restreint aux routes webhook (/api/whatsapp/webhook, /api/sms/webhook, /api/twilio/webhook).',
          });
          return;
        }
        resolvedUrl = candidateUrl;
        isInternalDirect = true;
      } else {
        resolvedUrl = new URL(rawTarget);
      }
    } catch {
      res.status(400).json({
        ok: false,
        error: 'URL de webhook invalide. Utilisez un chemin /api/... ou une URL https://...',
      });
      return;
    }

    if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') {
      res.status(400).json({
        ok: false,
        error: 'Seuls les protocoles HTTP et HTTPS sont autorisés.',
      });
      return;
    }

    if (!isInternalDirect) {
      const hostname = resolvedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      const isSelfLocalPort =
        (hostname === '127.0.0.1' || hostname === 'localhost') &&
        (resolvedUrl.port === String(PORT) || resolvedUrl.port === '');

      if (isSelfLocalPort && (resolvedUrl.pathname === '/' || resolvedUrl.pathname === '')) {
        resolvedUrl = new URL(defaultPath, `http://127.0.0.1:${PORT}`);
        isInternalDirect = true;
      } else if (isSelfLocalPort && publicWebhookPaths.has(resolvedUrl.pathname)) {
        resolvedUrl = new URL(`${resolvedUrl.pathname}${resolvedUrl.search}`, `http://127.0.0.1:${PORT}`);
        isInternalDirect = true;
      } else {
        const ssrfError = await validateExternalWebhookTarget(resolvedUrl);
        if (ssrfError) {
          res.status(400).json({
            ok: false,
            error: ssrfError,
          });
          return;
        }
      }
    }

    const isMetaChallenge = channel === 'whatsapp' && mode === 'get_challenge';
    const challengeToken = `dentaflow_diag_${Date.now()}`;
    const effectiveVerifyToken =
      verifyOverride || (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim() || 'dentaflow-test-token';

    if (isMetaChallenge) {
      resolvedUrl.searchParams.set('hub.mode', 'subscribe');
      resolvedUrl.searchParams.set('hub.verify_token', effectiveVerifyToken);
      resolvedUrl.searchParams.set('hub.challenge', challengeToken);
    }

    const startedAt = Date.now();
    try {
      const fetchInit: RequestInit = {
        method: mode === 'get_challenge' ? 'GET' : 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      };

      if (mode === 'post_sample') {
        if (channel === 'twilio' || channel === 'sms') {
          const form = new URLSearchParams({
            MessageSid: `SM_DIAG_${Date.now()}`,
            MessageStatus: 'delivered',
            DiagnosticTest: 'true',
          });
          fetchInit.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
          fetchInit.body = form.toString();
        } else {
          fetchInit.headers = { 'Content-Type': 'application/json' };
          fetchInit.body = JSON.stringify({
            object: 'whatsapp_business_account',
            diagnosticTest: true,
            entry: [
              {
                id: 'diagnostic',
                changes: [
                  {
                    field: 'messages',
                    value: {
                      messaging_product: 'whatsapp',
                      statuses: [{ id: `wamid.diag.${Date.now()}`, status: 'delivered' }],
                    },
                  },
                ],
              },
            ],
          });
        }
      }

      const testResp = await fetch(resolvedUrl.toString(), fetchInit);
      const latencyMs = Date.now() - startedAt;
      const responseText = await testResp.text().catch(() => '');
      const redirectLocation = testResp.headers.get('location') || null;
      const redirectedToAuth = isAuthProxyRedirect(testResp.status, redirectLocation);

      res.json({
        ok: testResp.ok && (!isMetaChallenge || responseText.trim() === challengeToken),
        testedUrl: isInternalDirect ? `${resolvedUrl.pathname}${resolvedUrl.search}` : resolvedUrl.toString(),
        isInternalDirect,
        method: mode === 'get_challenge' ? 'GET' : 'POST',
        status: testResp.status,
        latencyMs,
        redirectedToAuth,
        redirectLocation,
        corsAllowOrigin: testResp.headers.get('access-control-allow-origin') || null,
        contentType: testResp.headers.get('content-type') || null,
        challengeMatched: isMetaChallenge ? responseText.trim() === challengeToken : null,
        responsePreview: responseText.slice(0, 400),
        recentEvents: getWebhookLogs(),
      });
    } catch (err) {
      res.status(200).json({
        ok: false,
        testedUrl: isInternalDirect ? resolvedUrl.pathname : resolvedUrl.toString(),
        isInternalDirect,
        method: mode === 'get_challenge' ? 'GET' : 'POST',
        status: 0,
        latencyMs: Date.now() - startedAt,
        redirectedToAuth: false,
        redirectLocation: null,
        corsAllowOrigin: null,
        contentType: null,
        challengeMatched: false,
        responsePreview: '',
        error: err instanceof Error ? err.message : 'Erreur réseau lors du test webhook.',
        recentEvents: getWebhookLogs(),
      });
    }
  });

  app.post('/api/gateways/verify', async (req, res) => {
    const authResult = await requireClinicRole(
      req.headers.authorization,
      ['titulaire'],
      'Vérification des passerelles réservée au Praticien Titulaire authentifié.'
    );
    if (!authResult.ok) {
      res.status(authResult.status).json({
        ok: false,
        error: authResult.error,
      });
      return;
    }

    const smsStatus = getSmsGatewayStatus();
    const waStatus = getWhatsAppGatewayStatus();

    const twilioResult: {
      configured: boolean;
      reachable: boolean;
      accountName?: string;
      accountStatus?: string;
      accountType?: string;
      error?: string;
    } = {
      configured: smsStatus.provider === 'twilio',
      reachable: false,
    };

    if (smsStatus.provider === 'twilio') {
      try {
        const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
        const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
        const credentials = Buffer.from(`${sid}:${token}`).toString('base64');
        const resp = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`,
          {
            headers: { Authorization: `Basic ${credentials}` },
            signal: AbortSignal.timeout(8000),
          }
        );
        const data = (await resp.json().catch(() => ({}))) as {
          friendly_name?: string;
          status?: string;
          type?: string;
          message?: string;
        };
        if (resp.ok) {
          twilioResult.reachable = true;
          twilioResult.accountName = data.friendly_name || 'Compte Twilio';
          twilioResult.accountStatus = data.status || 'active';
          twilioResult.accountType = data.type || 'Full';
        } else {
          twilioResult.error = data.message || `Erreur Twilio HTTP ${resp.status}`;
        }
      } catch (err) {
        twilioResult.error =
          err instanceof Error ? err.message : 'Impossible de joindre api.twilio.com';
      }
    }

    const metaResult: {
      configured: boolean;
      reachable: boolean;
      verifiedName?: string;
      displayPhoneNumber?: string;
      qualityRating?: string;
      error?: string;
    } = {
      configured: waStatus.provider === 'whatsapp_cloud_api',
      reachable: false,
    };

    if (waStatus.provider === 'whatsapp_cloud_api') {
      const cfg = resolveEffectiveWhatsAppConfig();
      if (isLikelyPhoneNumberInsteadOfMetaId(cfg.phoneNumberId)) {
        metaResult.error = `Valeur invalide dans WHATSAPP_PHONE_NUMBER_ID (« ${cfg.phoneNumberId} ») : vous avez saisi un numéro de téléphone. Indiquez l'ID numérique technique (~15 chiffres sans « + ») fourni par Meta Developers → WhatsApp → API Setup.`;
      } else {
        try {
          const resp = await fetch(
            `https://graph.facebook.com/${encodeURIComponent(cfg.graphVersion)}/${encodeURIComponent(cfg.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
            {
              headers: { Authorization: `Bearer ${cfg.accessToken}` },
              signal: AbortSignal.timeout(8000),
            }
          );
          const data = (await resp.json().catch(() => ({}))) as {
            display_phone_number?: string;
            verified_name?: string;
            quality_rating?: string;
            error?: { message?: string };
          };
          if (resp.ok) {
            metaResult.reachable = true;
            metaResult.verifiedName = data.verified_name || 'WhatsApp Business';
            metaResult.displayPhoneNumber = data.display_phone_number || '';
            metaResult.qualityRating = data.quality_rating || '';
          } else {
            metaResult.error =
              data.error?.message || `Erreur Meta Graph HTTP ${resp.status}`;
          }
        } catch (err) {
          metaResult.error =
            err instanceof Error ? err.message : 'Impossible de joindre graph.facebook.com';
        }
      }
    }

    res.json({
      ok: true,
      twilio: twilioResult,
      metaWhatsApp: metaResult,
      smsGateway: smsStatus,
      whatsappGateway: waStatus,
      checkedAt: new Date().toISOString(),
    });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (req.path === '/@vite/client') {
        delete req.headers['if-none-match'];
        const origEnd = res.end.bind(res);
        const chunks: Buffer[] = [];
        res.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (chunk) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          }
          const cb = typeof rest[rest.length - 1] === 'function' ? (rest[rest.length - 1] as () => void) : null;
          if (cb) cb();
          return true;
        }) as typeof res.write;
        res.end = ((chunk?: unknown, ...rest: unknown[]) => {
          if (chunk && typeof chunk !== 'function') {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          }
          const body = Buffer.concat(chunks).toString('utf8');
          const patched = body.replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR disabled: WebSocket connection skipped */'
          );
          if (res.getHeader('Content-Length') !== undefined) {
            res.setHeader('Content-Length', Buffer.byteLength(patched, 'utf8'));
          }
          res.removeHeader('ETag');
          const cb =
            typeof chunk === 'function'
              ? (chunk as () => void)
              : typeof rest[rest.length - 1] === 'function'
              ? (rest[rest.length - 1] as () => void)
              : undefined;
          return cb ? origEnd(patched, 'utf8', cb) : origEnd(patched, 'utf8');
        }) as typeof res.end;
      }
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'manifest.webmanifest' ||
            base.endsWith('.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gestion de cabinet dentaire Dr. Sara Bchi server listening on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

void startServer();
