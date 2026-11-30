import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

export type WebhookChannel = 'whatsapp' | 'sms' | 'twilio';

export type WebhookSignatureStatus =
  | 'valid'
  | 'invalid'
  | 'missing_header'
  | 'secret_not_configured';

export interface WebhookSignatureReport {
  headerName: 'x-hub-signature-256' | 'x-twilio-signature' | 'none';
  present: boolean;
  status: WebhookSignatureStatus;
  preview?: string;
}

export interface WebhookExtractedMeta {
  wamid?: string;
  messageSid?: string;
  accountSid?: string;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
  from?: string;
  to?: string;
  isDiagnostic?: boolean;
}

export interface WebhookLogEntry {
  id: string;
  receivedAt: string;
  channel: WebhookChannel;
  method: string;
  path: string;
  fullUrl: string;
  statusCode: number;
  durationMs: number;
  eventType: string;
  summary: string;
  diagnosticHint?: string;
  contentType: string;
  payloadBytes: number;
  remoteIp: string;
  sourceHint: string;
  signature: WebhookSignatureReport;
  extractedMeta?: WebhookExtractedMeta;
  headers: Record<string, string>;
  query: Record<string, string>;
  bodyPreview: string;
  rawBodyPreview: string;
}

export interface WebhookRequest extends Request {
  rawWebhookBody?: Buffer;
}

type WebhookLogListener = (entry: WebhookLogEntry) => void;

const MAX_WEBHOOK_LOGS = 100;
const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-api-key',
]);
const SENSITIVE_FIELD_PATTERN = /(token|secret|password|auth|signature_key)/i;

const webhookLogs: WebhookLogEntry[] = [];
const listeners = new Set<WebhookLogListener>();

export function isLoggedWebhookPath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '') || '/';
  return (
    normalized === '/api/whatsapp/webhook' ||
    normalized === '/api/sms/webhook' ||
    normalized === '/api/twilio/webhook'
  );
}

export function resolveWebhookChannel(path: string): WebhookChannel {
  const normalized = path.replace(/\/+$/, '');
  if (normalized === '/api/whatsapp/webhook') return 'whatsapp';
  if (normalized === '/api/sms/webhook') return 'sms';
  return 'twilio';
}

export function captureWebhookRawBody(
  req: WebhookRequest,
  _res: Response,
  buf: Buffer
): void {
  if (buf && buf.length > 0) {
    req.rawWebhookBody = Buffer.from(buf);
  }
}

function resolveRemoteIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 80);
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return String(forwarded[0]).split(',')[0].trim().slice(0, 80);
  }
  return String(req.ip || req.socket?.remoteAddress || 'inconnu').slice(0, 80);
}

export function sanitizeHeaders(headers: Request['headers']): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    if (rawVal === undefined) continue;
    if (SENSITIVE_HEADER_KEYS.has(key)) {
      result[key] = '[masqué]';
      continue;
    }
    const strVal = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
    result[key] = strVal.slice(0, 400);
  }
  return result;
}

export function sanitizeQuery(query: Request['query']): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(query || {})) {
    if (rawVal === undefined) continue;
    const strVal = Array.isArray(rawVal)
      ? rawVal.map(String).join(', ')
      : typeof rawVal === 'object'
      ? JSON.stringify(rawVal)
      : String(rawVal);
    if (key === 'hub.verify_token' || SENSITIVE_FIELD_PATTERN.test(key)) {
      result[key] = strVal ? `[masqué · ${strVal.length} car.]` : '[vide]';
    } else {
      result[key] = strVal.slice(0, 300);
    }
  }
  return result;
}

function sanitizeBodyValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[tronqué]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.slice(0, 800);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeBodyValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_PATTERN.test(k)) {
        out[k] = '[masqué]';
      } else {
        out[k] = sanitizeBodyValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 200);
}

export function formatBodyPreview(body: unknown): string {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body.slice(0, 4000);
  if (typeof body === 'object' && Object.keys(body as Record<string, unknown>).length === 0) {
    return '';
  }
  try {
    return JSON.stringify(sanitizeBodyValue(body), null, 2).slice(0, 4000);
  } catch {
    return String(body).slice(0, 1200);
  }
}

function formatRawBodyPreview(rawBuf?: Buffer, parsedBody?: unknown): string {
  if (rawBuf && rawBuf.length > 0) {
    const text = rawBuf.toString('utf8', 0, Math.min(rawBuf.length, 4000));
    try {
      const parsed = JSON.parse(text);
      return JSON.stringify(sanitizeBodyValue(parsed), null, 2).slice(0, 4000);
    } catch {
      return text.replace(
        /(token|secret|password|auth|signature_key)=([^&\s]+)/gi,
        '$1=[masqué]'
      );
    }
  }
  if (typeof parsedBody === 'string') {
    return parsedBody.slice(0, 4000);
  }
  return '';
}

function safeTimingEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function computeTwilioFullUrl(req: Request): string {
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https');
  const proto = protoHeader.split(',')[0].trim();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const host = hostHeader.split(',')[0].trim();
  if (!host) return req.originalUrl;
  return `${proto}://${host}${req.originalUrl}`;
}

export function verifyWebhookSignature(
  req: WebhookRequest,
  channel: WebhookChannel
): WebhookSignatureReport {
  if (req.method === 'GET' || req.method === 'OPTIONS') {
    return {
      headerName: 'none',
      present: false,
      status: 'missing_header',
    };
  }

  if (channel === 'whatsapp') {
    const rawHeader = req.headers['x-hub-signature-256'];
    const headerVal = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    const appSecret = (
      process.env.WHATSAPP_APP_SECRET ||
      process.env.META_APP_SECRET ||
      ''
    ).trim();

    if (!headerVal) {
      return {
        headerName: 'x-hub-signature-256',
        present: false,
        status: appSecret ? 'missing_header' : 'secret_not_configured',
      };
    }

    const preview = headerVal.slice(0, 24) + (headerVal.length > 24 ? '…' : '');
    if (!appSecret) {
      return {
        headerName: 'x-hub-signature-256',
        present: true,
        status: 'secret_not_configured',
        preview,
      };
    }

    if (!req.rawWebhookBody || req.rawWebhookBody.length === 0) {
      return {
        headerName: 'x-hub-signature-256',
        present: true,
        status: 'invalid',
        preview,
      };
    }

    const expected = `sha256=${crypto
      .createHmac('sha256', appSecret)
      .update(req.rawWebhookBody)
      .digest('hex')}`;

    return {
      headerName: 'x-hub-signature-256',
      present: true,
      status: safeTimingEqualStrings(headerVal, expected) ? 'valid' : 'invalid',
      preview,
    };
  }

  const rawHeader = req.headers['x-twilio-signature'];
  const headerVal = typeof rawHeader === 'string' ? rawHeader.trim() : '';
  const twilioAuthToken = (process.env.TWILIO_AUTH_TOKEN || '').trim();

  if (!headerVal) {
    return {
      headerName: 'x-twilio-signature',
      present: false,
      status: twilioAuthToken ? 'missing_header' : 'secret_not_configured',
    };
  }

  const preview = headerVal.slice(0, 20) + (headerVal.length > 20 ? '…' : '');
  if (!twilioAuthToken) {
    return {
      headerName: 'x-twilio-signature',
      present: true,
      status: 'secret_not_configured',
      preview,
    };
  }

  const baseUrl = computeTwilioFullUrl(req);
  let dataToSign = baseUrl;
  if (
    req.is('application/x-www-form-urlencoded') &&
    req.body &&
    typeof req.body === 'object'
  ) {
    const formObj = req.body as Record<string, unknown>;
    const sortedKeys = Object.keys(formObj).sort();
    for (const key of sortedKeys) {
      dataToSign += key + String(formObj[key] ?? '');
    }
  } else if (req.rawWebhookBody && req.rawWebhookBody.length > 0 && baseUrl.includes('bodySHA256=')) {
    // Twilio JSON callbacks with bodySHA256 sign only the URL
    dataToSign = baseUrl;
  }

  const expected = crypto
    .createHmac('sha1', twilioAuthToken)
    .update(Buffer.from(dataToSign, 'utf8'))
    .digest('base64');

  return {
    headerName: 'x-twilio-signature',
    present: true,
    status: safeTimingEqualStrings(headerVal, expected) ? 'valid' : 'invalid',
    preview,
  };
}

function extractWebhookMeta(
  req: Request,
  channel: WebhookChannel
): WebhookExtractedMeta | undefined {
  if (req.method !== 'POST') return undefined;
  const body = (req.body && typeof req.body === 'object' ? req.body : null) as Record<
    string,
    unknown
  > | null;
  if (!body) return undefined;

  if (channel === 'whatsapp') {
    const entry = Array.isArray(body.entry) ? body.entry : [];
    const firstChange = (
      entry[0] as { changes?: Array<{ value?: Record<string, unknown> }> } | undefined
    )?.changes?.[0]?.value;
    const statuses = Array.isArray(firstChange?.statuses)
      ? (firstChange.statuses as Array<Record<string, unknown>>)
      : [];
    const messages = Array.isArray(firstChange?.messages)
      ? (firstChange.messages as Array<Record<string, unknown>>)
      : [];
    const errors = Array.isArray(firstChange?.errors)
      ? (firstChange.errors as Array<Record<string, unknown>>)
      : [];

    const firstStatus = statuses[0];
    const firstMessage = messages[0];
    const firstError =
      errors[0] ||
      (Array.isArray(firstStatus?.errors)
        ? (firstStatus.errors[0] as Record<string, unknown> | undefined)
        : undefined);

    const wamid =
      typeof firstStatus?.id === 'string'
        ? firstStatus.id
        : typeof firstMessage?.id === 'string'
        ? firstMessage.id
        : undefined;
    const status = typeof firstStatus?.status === 'string' ? firstStatus.status : undefined;
    const from = typeof firstMessage?.from === 'string' ? firstMessage.from : undefined;
    const to =
      typeof firstStatus?.recipient_id === 'string'
        ? firstStatus.recipient_id
        : undefined;
    const errorCode =
      firstError?.code !== undefined ? String(firstError.code) : undefined;
    const errorMessage =
      typeof firstError?.title === 'string'
        ? firstError.title
        : typeof firstError?.message === 'string'
        ? firstError.message
        : undefined;

    const meta: WebhookExtractedMeta = {
      ...(wamid ? { wamid } : {}),
      ...(status ? { status } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(errorMessage ? { errorMessage } : {}),
      ...(body.diagnosticTest === true ? { isDiagnostic: true } : {}),
    };
    return Object.keys(meta).length > 0 ? meta : undefined;
  }

  const messageSid =
    typeof body.MessageSid === 'string'
      ? body.MessageSid
      : typeof body.SmsSid === 'string'
      ? body.SmsSid
      : undefined;
  const accountSid =
    typeof body.AccountSid === 'string' ? body.AccountSid : undefined;
  const status =
    typeof body.MessageStatus === 'string'
      ? body.MessageStatus
      : typeof body.SmsStatus === 'string'
      ? body.SmsStatus
      : undefined;
  const errorCode =
    body.ErrorCode !== undefined && body.ErrorCode !== ''
      ? String(body.ErrorCode)
      : undefined;
  const errorMessage =
    typeof body.ErrorMessage === 'string' ? body.ErrorMessage : undefined;
  const from = typeof body.From === 'string' ? body.From : undefined;
  const to = typeof body.To === 'string' ? body.To : undefined;
  const isDiagnostic = body.DiagnosticTest === 'true' || body.diagnosticTest === true;

  const meta: WebhookExtractedMeta = {
    ...(messageSid ? { messageSid } : {}),
    ...(accountSid ? { accountSid } : {}),
    ...(status ? { status } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(isDiagnostic ? { isDiagnostic: true } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function buildDiagnosticSummary(
  req: Request,
  statusCode: number,
  channel: WebhookChannel,
  signature: WebhookSignatureReport,
  extractedMeta?: WebhookExtractedMeta,
  explicitHint?: string
): { eventType: string; summary: string; diagnosticHint?: string } {
  if (req.method === 'OPTIONS') {
    return {
      eventType: 'cors_preflight',
      summary: `Pré-requête CORS OPTIONS sur ${req.path}.`,
    };
  }

  if (channel === 'whatsapp' && req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === undefined && token === undefined && challenge === undefined) {
      return {
        eventType: 'readiness_ping',
        summary: 'Vérification HTTP GET du point de terminaison Meta WhatsApp.',
      };
    }

    if (statusCode >= 200 && statusCode < 300) {
      return {
        eventType: 'meta_verify_challenge_ok',
        summary: 'Challenge Meta hub.mode=subscribe validé avec succès.',
      };
    }

    const verifyTokenConfigured = Boolean((process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim());
    const hint =
      explicitHint ||
      (!verifyTokenConfigured
        ? 'WHATSAPP_WEBHOOK_VERIFY_TOKEN est absent dans les Secrets serveur.'
        : mode !== 'subscribe'
        ? `hub.mode reçu = "${String(mode ?? '')}" (attendu "subscribe").`
        : typeof challenge !== 'string' || !challenge
        ? 'Paramètre hub.challenge absent ou invalide.'
        : 'hub.verify_token reçu différent de WHATSAPP_WEBHOOK_VERIFY_TOKEN.');
    return {
      eventType: 'meta_verify_challenge_rejected',
      summary: `Validation Meta refusée (HTTP ${statusCode}).`,
      diagnosticHint: hint,
    };
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
    string,
    unknown
  >;

  const signatureWarning =
    signature.status === 'invalid'
      ? `Signature ${signature.headerName} invalide (vérifiez le secret serveur ou le proxy HTTPS).`
      : undefined;

  if (channel === 'whatsapp' && req.method === 'POST') {
    if (statusCode >= 400) {
      return {
        eventType: 'webhook_error',
        summary: `Échec traitement POST WhatsApp (HTTP ${statusCode}).`,
        diagnosticHint: explicitHint || signatureWarning || 'Payload JSON malformé ou refusé.',
      };
    }
    const entry = Array.isArray(body.entry) ? body.entry : [];
    const firstChange = (
      entry[0] as { changes?: Array<{ value?: Record<string, unknown> }> } | undefined
    )?.changes?.[0]?.value;
    const statuses = Array.isArray(firstChange?.statuses) ? firstChange.statuses : [];
    const messages = Array.isArray(firstChange?.messages) ? firstChange.messages : [];
    const errors = Array.isArray(firstChange?.errors) ? firstChange.errors : [];
    const isDiagnostic = Boolean(body.diagnosticTest);

    const hint =
      explicitHint ||
      signatureWarning ||
      (errors.length > 0
        ? `Erreur signalée par Meta dans payload.errors (${errors.length} entrée(s)).`
        : statuses.some((s) => (s as { status?: string })?.status === 'failed')
        ? `Un ou plusieurs statuts Meta signalent status="failed"${
            extractedMeta?.errorCode ? ` (code ${extractedMeta.errorCode})` : ''
          }.`
        : undefined);

    return {
      eventType: isDiagnostic
        ? 'diagnostic_post'
        : errors.length > 0
        ? 'meta_error_callback'
        : statuses.length > 0
        ? 'delivery_status'
        : messages.length > 0
        ? 'inbound_message'
        : 'webhook_event',
      summary: isDiagnostic
        ? 'Requête POST de test diagnostique Meta reçue et acquittée.'
        : `Événement Meta reçu (${statuses.length} statut(s), ${messages.length} message(s)).`,
      diagnosticHint: hint,
    };
  }

  if (req.method === 'GET') {
    return {
      eventType: 'readiness_ping',
      summary: `Vérification HTTP GET du webhook ${channel.toUpperCase()}.`,
      diagnosticHint: explicitHint,
    };
  }

  const messageStatus =
    typeof body.MessageStatus === 'string'
      ? body.MessageStatus
      : typeof body.SmsStatus === 'string'
      ? body.SmsStatus
      : 'received';
  const errorCode =
    typeof body.ErrorCode === 'string' || typeof body.ErrorCode === 'number'
      ? String(body.ErrorCode)
      : '';
  const errorMessage = typeof body.ErrorMessage === 'string' ? body.ErrorMessage : '';
  const hasSid = typeof body.MessageSid === 'string' || typeof body.SmsSid === 'string';
  const isDiagnostic = body.DiagnosticTest === 'true' || body.diagnosticTest === true;

  const twilioFailureHint =
    errorCode || messageStatus === 'failed' || messageStatus === 'undelivered'
      ? `Twilio signale statut="${messageStatus}"${
          errorCode ? ` (ErrorCode ${errorCode})` : ''
        }${errorMessage ? ` : ${errorMessage}` : ''}.`
      : statusCode >= 400
      ? explicitHint || `Erreur HTTP ${statusCode} lors du callback Twilio.`
      : signatureWarning;

  return {
    eventType: isDiagnostic
      ? 'diagnostic_post'
      : statusCode >= 400
      ? 'webhook_error'
      : `twilio_${messageStatus.toLowerCase()}`,
    summary: isDiagnostic
      ? `Requête POST de test ${channel.toUpperCase()} reçue et acquittée.`
      : `Callback ${channel.toUpperCase()} reçu · statut=${messageStatus}${
          hasSid ? ' · MessageSid présent' : ''
        }.`,
    diagnosticHint: explicitHint || twilioFailureHint,
  };
}

export function pushWebhookLog(
  entry: Omit<WebhookLogEntry, 'id' | 'receivedAt'>
): WebhookLogEntry {
  const full: WebhookLogEntry = {
    id: `wh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    receivedAt: new Date().toISOString(),
    ...entry,
  };
  webhookLogs.unshift(full);
  if (webhookLogs.length > MAX_WEBHOOK_LOGS) {
    webhookLogs.length = MAX_WEBHOOK_LOGS;
  }

  const logPayload = {
    id: full.id,
    channel: full.channel,
    method: full.method,
    path: full.path,
    statusCode: full.statusCode,
    durationMs: full.durationMs,
    remoteIp: full.remoteIp,
    eventType: full.eventType,
    diagnosticHint: full.diagnosticHint,
    contentType: full.contentType,
    payloadBytes: full.payloadBytes,
    signature: full.signature,
    extractedMeta: full.extractedMeta,
    query: full.query,
    headers: full.headers,
  };

  if (full.statusCode >= 400 || full.diagnosticHint) {
    console.warn('[WebhookLogger]', JSON.stringify(logPayload));
  } else {
    console.info('[WebhookLogger]', JSON.stringify(logPayload));
  }

  for (const listener of listeners) {
    try {
      listener(full);
    } catch {
      // Ne jamais bloquer le pipeline HTTP sur un auditeur
    }
  }
  return full;
}

export function getWebhookLogs(channel?: WebhookChannel): WebhookLogEntry[] {
  if (!channel) return webhookLogs;
  return webhookLogs.filter((entry) => entry.channel === channel);
}

export function clearWebhookLogs(): number {
  const count = webhookLogs.length;
  webhookLogs.length = 0;
  return count;
}

export function subscribeWebhookLogs(listener: WebhookLogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function webhookLoggingMiddleware(
  req: WebhookRequest,
  res: Response,
  next: NextFunction
): void {
  if (!isLoggedWebhookPath(req.path)) {
    next();
    return;
  }

  const startedAt = Date.now();
  const channel = resolveWebhookChannel(req.path);
  let recorded = false;

  const finalize = () => {
    if (recorded) return;
    recorded = true;
    const statusCode = res.statusCode || 200;
    const explicitHint =
      typeof res.locals.webhookDiagnosticHint === 'string'
        ? res.locals.webhookDiagnosticHint
        : undefined;
    const signature = verifyWebhookSignature(req, channel);
    const extractedMeta = extractWebhookMeta(req, channel);
    const meta = buildDiagnosticSummary(
      req,
      statusCode,
      channel,
      signature,
      extractedMeta,
      explicitHint
    );
    const bodyPreview = formatBodyPreview(req.body);
    const rawBodyPreview = formatRawBodyPreview(req.rawWebhookBody, req.body);
    const payloadBytes = req.rawWebhookBody
      ? req.rawWebhookBody.length
      : Buffer.byteLength(bodyPreview || '', 'utf8');

    pushWebhookLog({
      channel,
      method: req.method,
      path: req.path,
      fullUrl: req.originalUrl,
      statusCode,
      durationMs: Math.max(1, Date.now() - startedAt),
      eventType: meta.eventType,
      summary: meta.summary,
      diagnosticHint: meta.diagnosticHint,
      contentType: String(req.headers['content-type'] || '').slice(0, 80),
      payloadBytes,
      remoteIp: resolveRemoteIp(req),
      sourceHint: String(req.headers['user-agent'] || 'webhook-client').slice(0, 80),
      signature,
      ...(extractedMeta ? { extractedMeta } : {}),
      headers: sanitizeHeaders(req.headers),
      query: sanitizeQuery(req.query),
      bodyPreview,
      rawBodyPreview,
    });
  };

  res.on('finish', finalize);
  next();
}

export function webhookParseErrorMiddleware(
  err: unknown,
  req: WebhookRequest,
  res: Response,
  next: NextFunction
): void {
  if (!isLoggedWebhookPath(req.path)) {
    next(err);
    return;
  }

  const errMsg = err instanceof Error ? err.message : 'Corps de requête invalide.';
  const channel = resolveWebhookChannel(req.path);
  res.locals.webhookDiagnosticHint = `Erreur de parsing du corps (${
    req.headers['content-type'] || 'inconnu'
  }) : ${errMsg}`;

  res.status(400).json({
    ok: false,
    error: `Corps de requête Webhook invalide : ${errMsg}`,
  });

  // Fallback au cas où webhookLoggingMiddleware n'était pas déjà attaché sur res.on('finish')
  if (!res.headersSent) {
    const rawBodyPreview = formatRawBodyPreview(req.rawWebhookBody);
    pushWebhookLog({
      channel,
      method: req.method,
      path: req.path,
      fullUrl: req.originalUrl,
      statusCode: 400,
      durationMs: 1,
      eventType: 'payload_parse_error',
      summary: `Corps de requête rejeté avant traitement : ${errMsg}`,
      diagnosticHint: String(res.locals.webhookDiagnosticHint),
      contentType: String(req.headers['content-type'] || '').slice(0, 80),
      payloadBytes: req.rawWebhookBody?.length || 0,
      remoteIp: resolveRemoteIp(req),
      sourceHint: String(req.headers['user-agent'] || 'webhook-client').slice(0, 80),
      signature: verifyWebhookSignature(req, channel),
      headers: sanitizeHeaders(req.headers),
      query: sanitizeQuery(req.query),
      bodyPreview: '',
      rawBodyPreview,
    });
  }
}
