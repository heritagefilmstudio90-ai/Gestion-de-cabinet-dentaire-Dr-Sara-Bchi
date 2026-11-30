import { auth } from './firebase';

export interface SmsGatewayStatus {
  configured: boolean;
  provider: 'twilio' | 'webhook' | 'simulation';
  senderLabel: string;
  envChecklist?: {
    accountSid: boolean;
    authToken: boolean;
    senderNumberOrService: boolean;
    webhookUrl: boolean;
  };
}

export interface WhatsAppGatewayStatus {
  configured: boolean;
  provider: 'whatsapp_cloud_api' | 'webhook' | 'fallback_link';
  senderLabel: string;
  graphVersion?: string;
  templateMode?: boolean;
  templateName?: string | null;
  templateLang?: string;
  templateNoParams?: boolean;
  phoneNumberId?: string | null;
  maskedToken?: string | null;
  tokenSource?: 'runtime' | 'env' | 'none';
  phoneIdSource?: 'runtime' | 'env' | 'none';
  envChecklist?: {
    accessToken: boolean;
    phoneNumberId: boolean;
    templateName: boolean;
    webhookVerifyToken: boolean;
    webhookUrl: boolean;
  };
}

export interface SystemHealthReport {
  ok: boolean;
  mode: string;
  firebase: {
    configured: boolean;
    projectId: string | null;
    firestoreDatabaseId: string;
  };
  smsGateway: SmsGatewayStatus;
  whatsappGateway?: WhatsAppGatewayStatus;
  serverTime: string;
}

export interface GatewayVerificationReport {
  ok: boolean;
  twilio: {
    configured: boolean;
    reachable: boolean;
    accountName?: string;
    accountStatus?: string;
    accountType?: string;
    error?: string;
  };
  metaWhatsApp: {
    configured: boolean;
    reachable: boolean;
    verifiedName?: string;
    displayPhoneNumber?: string;
    qualityRating?: string;
    error?: string;
  };
  smsGateway: SmsGatewayStatus;
  whatsappGateway: WhatsAppGatewayStatus;
  checkedAt: string;
}

export interface DeploymentStatusReport {
  currentUrl: string;
  sharedUrl: string;
  isSharedLive: boolean;
  sharedHttpStatus: number | null;
  redirectedToAuth?: boolean;
  redirectLocation?: string | null;
}

export interface WebhookSignatureReport {
  headerName: 'x-hub-signature-256' | 'x-twilio-signature' | 'none';
  present: boolean;
  status: 'valid' | 'invalid' | 'missing_header' | 'secret_not_configured';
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

export interface WebhookReceiptEvent {
  id: string;
  receivedAt: string;
  channel: 'whatsapp' | 'sms' | 'twilio';
  method: string;
  path: string;
  fullUrl?: string;
  statusCode: number;
  durationMs?: number;
  eventType: string;
  summary: string;
  diagnosticHint?: string;
  contentType: string;
  payloadBytes?: number;
  remoteIp?: string;
  sourceHint: string;
  signature?: WebhookSignatureReport;
  extractedMeta?: WebhookExtractedMeta;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  bodyPreview?: string;
  rawBodyPreview?: string;
}

export interface WebhookDiagnosticsResponse {
  ok: boolean;
  serverTime: string;
  currentAppUrl: string;
  sharedPublicUrl: string;
  verifyTokenConfigured: boolean;
  signatureSecretsConfigured?: {
    metaAppSecret: boolean;
    twilioAuthToken: boolean;
  };
  totalCaptured?: number;
  routes: {
    whatsapp: string;
    sms: string;
    twilio: string;
  };
  recentEvents: WebhookReceiptEvent[];
}

export interface WebhookTestResult {
  ok: boolean;
  testedUrl: string;
  isInternalDirect: boolean;
  method: 'GET' | 'POST';
  status: number;
  latencyMs: number;
  redirectedToAuth: boolean;
  redirectLocation: string | null;
  corsAllowOrigin: string | null;
  contentType: string | null;
  challengeMatched: boolean | null;
  responsePreview: string;
  error?: string;
  recentEvents?: WebhookReceiptEvent[];
}

export interface SmsSendResult {
  ok: boolean;
  delivered: boolean;
  mode: 'twilio' | 'webhook' | 'simulation' | 'offline';
  providerId?: string | null;
  smsUri?: string | null;
  detail?: string;
  error?: string;
}

export interface WhatsAppSendResult {
  ok: boolean;
  delivered: boolean;
  mode: 'whatsapp_cloud_api' | 'webhook' | 'fallback_link' | 'offline';
  providerId?: string | null;
  waUrl?: string | null;
  detail?: string;
  error?: string;
}

function resolveApiUrl(path: string): string {
  const configuredBase = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (configuredBase) {
    return `${configuredBase}${path}`;
  }
  return path;
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchSystemHealth(): Promise<SystemHealthReport | null> {
  try {
    const res = await fetchWithTimeout(resolveApiUrl('/api/health'), { cache: 'no-store' }, 8000);
    if (!res.ok) return null;
    return (await res.json()) as SystemHealthReport;
  } catch {
    return null;
  }
}

export async function fetchSystemHealthWithLatency(): Promise<{
  health: SystemHealthReport | null;
  latencyMs: number;
  httpStatus: number | null;
  error?: string;
}> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const res = await fetchWithTimeout(resolveApiUrl('/api/health'), { cache: 'no-store' }, 8000);
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    if (!res.ok) {
      return {
        health: null,
        latencyMs,
        httpStatus: res.status,
        error: `HTTP ${res.status}`,
      };
    }
    const health = (await res.json()) as SystemHealthReport;
    return { health, latencyMs, httpStatus: res.status };
  } catch (err) {
    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    return {
      health: null,
      latencyMs,
      httpStatus: null,
      error: err instanceof Error ? err.message : 'Serveur API inaccessible',
    };
  }
}

export async function fetchDeploymentStatus(): Promise<DeploymentStatusReport | null> {
  try {
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/deployment-status'),
      { cache: 'no-store' },
      8000
    );
    if (!res.ok) return null;
    return (await res.json()) as DeploymentStatusReport;
  } catch {
    return null;
  }
}

export async function fetchWebhookDiagnostics(
  channel?: 'whatsapp' | 'sms' | 'twilio'
): Promise<WebhookDiagnosticsResponse | null> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return null;
    const querySuffix = channel ? `?channel=${encodeURIComponent(channel)}` : '';
    const res = await fetchWithTimeout(
      resolveApiUrl(`/api/diagnostics/webhooks${querySuffix}`),
      {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      },
      8000
    );
    if (!res.ok) return null;
    return (await res.json()) as WebhookDiagnosticsResponse;
  } catch {
    return null;
  }
}

export async function clearWebhookDiagnostics(): Promise<boolean> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return false;
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/diagnostics/webhooks'),
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      },
      8000
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function testWebhookEndpoint(payload: {
  targetUrl: string;
  channel: 'whatsapp' | 'sms' | 'twilio';
  mode: 'get_challenge' | 'post_sample';
  verifyTokenOverride?: string;
}): Promise<WebhookTestResult | null> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return null;
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/diagnostics/test-webhook'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      },
      12000
    );
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        testedUrl: payload.targetUrl,
        isInternalDirect: false,
        method: payload.mode === 'get_challenge' ? 'GET' : 'POST',
        status: res.status,
        latencyMs: 0,
        redirectedToAuth: false,
        redirectLocation: null,
        corsAllowOrigin: null,
        contentType: null,
        challengeMatched: false,
        responsePreview: '',
        error: errData.error || `HTTP ${res.status}`,
      };
    }
    return (await res.json()) as WebhookTestResult;
  } catch (err) {
    return {
      ok: false,
      testedUrl: payload.targetUrl,
      isInternalDirect: false,
      method: payload.mode === 'get_challenge' ? 'GET' : 'POST',
      status: 0,
      latencyMs: 0,
      redirectedToAuth: false,
      redirectLocation: null,
      corsAllowOrigin: null,
      contentType: null,
      challengeMatched: false,
      responsePreview: '',
      error: err instanceof Error ? err.message : 'Erreur réseau lors du test webhook.',
    };
  }
}

export async function verifyMessagingGateways(): Promise<GatewayVerificationReport | null> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return null;
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/gateways/verify'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      },
      12000
    );
    if (!res.ok) return null;
    return (await res.json()) as GatewayVerificationReport;
  } catch {
    return null;
  }
}

export async function fetchSmsGatewayStatus(): Promise<SmsGatewayStatus> {
  try {
    const res = await fetchWithTimeout(resolveApiUrl('/api/sms/status'), { cache: 'no-store' }, 8000);
    if (!res.ok) {
      throw new Error('Statut indisponible');
    }
    return (await res.json()) as SmsGatewayStatus;
  } catch {
    return {
      configured: false,
      provider: 'simulation',
      senderLabel: 'Serveur SMS hors ligne ou non configuré (Mode Test)',
    };
  }
}

export async function fetchWhatsAppGatewayStatus(): Promise<WhatsAppGatewayStatus> {
  try {
    const res = await fetchWithTimeout(resolveApiUrl('/api/whatsapp/status'), { cache: 'no-store' }, 8000);
    if (!res.ok) {
      throw new Error('Statut WhatsApp indisponible');
    }
    return (await res.json()) as WhatsAppGatewayStatus;
  } catch {
    return {
      configured: false,
      provider: 'fallback_link',
      senderLabel: 'Lien direct WhatsApp (serveur API hors ligne)',
    };
  }
}

export async function saveWhatsAppServerConfig(payload: {
  accessToken?: string;
  phoneNumberId?: string;
  graphVersion?: string;
  templateMode?: 'text' | 'template';
  templateName?: string;
  templateLang?: string;
  templateNoParams?: boolean;
}): Promise<{ ok: boolean; status?: WhatsAppGatewayStatus; error?: string }> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
      return {
        ok: false,
        error: 'Session authentifiée requise pour enregistrer la configuration WhatsApp.',
      };
    }
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/whatsapp/config'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      },
      10000
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: WhatsAppGatewayStatus;
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || `Erreur serveur (${res.status}).`,
      };
    }
    return {
      ok: Boolean(data.ok ?? true),
      status: data.status,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erreur réseau vers /api/whatsapp/config.',
    };
  }
}

export async function clearWhatsAppServerConfig(): Promise<{
  ok: boolean;
  status?: WhatsAppGatewayStatus;
  error?: string;
}> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
      return {
        ok: false,
        error: 'Session authentifiée requise.',
      };
    }
    const res = await fetchWithTimeout(
      resolveApiUrl('/api/whatsapp/config'),
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      },
      10000
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: WhatsAppGatewayStatus;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error || `Erreur serveur (${res.status}).` };
    }
    return { ok: Boolean(data.ok ?? true), status: data.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erreur réseau lors de la réinitialisation.',
    };
  }
}

export async function sendSmsViaGateway(payload: {
  to: string;
  message: string;
  patientName?: string;
  appointmentId?: string;
  clinicName?: string;
}): Promise<SmsSendResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: true,
      delivered: false,
      mode: 'offline',
      detail: 'Mode hors ligne : enregistrement conservé localement.',
    };
  }

  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
      return {
        ok: false,
        delivered: false,
        mode: 'simulation',
        error: 'Session authentifiée requise pour appeler la passerelle SMS.',
      };
    }

    const res = await fetchWithTimeout(
      resolveApiUrl('/api/sms/send'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      },
      15000
    );

    const data = (await res.json().catch(() => ({}))) as Partial<SmsSendResult>;
    if (!res.ok) {
      return {
        ok: false,
        delivered: false,
        mode: (data.mode as SmsSendResult['mode']) || 'simulation',
        error: data.error || `Erreur serveur SMS (${res.status}).`,
      };
    }

    return {
      ok: Boolean(data.ok ?? true),
      delivered: Boolean(data.delivered),
      mode: (data.mode as SmsSendResult['mode']) || 'simulation',
      providerId: data.providerId ?? null,
      smsUri: data.smsUri ?? null,
      detail: data.detail,
    };
  } catch (err) {
    return {
      ok: false,
      delivered: false,
      mode: 'simulation',
      error: err instanceof Error ? err.message : 'Erreur réseau vers /api/sms/send.',
    };
  }
}

export async function sendWhatsAppViaGateway(payload: {
  to: string;
  message: string;
  patientName?: string;
  appointmentId?: string;
  appointmentDate?: string;
  appointmentTime?: string;
  actType?: string;
  clinicName?: string;
  templateMode?: 'text' | 'template';
  templateName?: string;
  templateLang?: string;
  templateNoParams?: boolean;
}): Promise<WhatsAppSendResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: true,
      delivered: false,
      mode: 'offline',
      detail: 'Mode hors ligne : rappel WhatsApp enregistré localement.',
    };
  }

  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
      return {
        ok: false,
        delivered: false,
        mode: 'fallback_link',
        error: 'Session authentifiée requise pour appeler la passerelle WhatsApp Business.',
      };
    }

    const res = await fetchWithTimeout(
      resolveApiUrl('/api/whatsapp/send'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      },
      15000
    );

    const data = (await res.json().catch(() => ({}))) as Partial<WhatsAppSendResult>;
    if (!res.ok) {
      return {
        ok: false,
        delivered: false,
        mode: (data.mode as WhatsAppSendResult['mode']) || 'whatsapp_cloud_api',
        waUrl: data.waUrl ?? null,
        error: data.error || `Erreur serveur WhatsApp Business (${res.status}).`,
      };
    }

    return {
      ok: Boolean(data.ok ?? true),
      delivered: Boolean(data.delivered),
      mode: (data.mode as WhatsAppSendResult['mode']) || 'fallback_link',
      providerId: data.providerId ?? null,
      waUrl: data.waUrl ?? null,
      detail: data.detail,
    };
  } catch (err) {
    return {
      ok: false,
      delivered: false,
      mode: 'fallback_link',
      error: err instanceof Error ? err.message : 'Erreur réseau vers /api/whatsapp/send.',
    };
  }
}

export interface WhatsAppMessageStatusRecord {
  wamid: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  recipientId?: string;
  updatedAt: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  errorCode?: string;
  errorMessage?: string;
  source?: 'api_send' | 'meta_webhook';
}

export interface WhatsAppMessageStatusesResponse {
  ok: boolean;
  webhookStatus: {
    webhookConfigured: boolean;
    verifyTokenConfigured: boolean;
    appSecretConfigured: boolean;
    lastWebhookAt: string | null;
    totalStatusCallbacks: number;
  };
  statuses: Record<string, WhatsAppMessageStatusRecord>;
}

export async function fetchWhatsAppMessageStatuses(
  ids: string[]
): Promise<WhatsAppMessageStatusesResponse | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return null;

    const cleanIds = Array.from(
      new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0 && id.length <= 140))
    ).slice(0, 100);
    const qs = cleanIds.length > 0 ? `?ids=${encodeURIComponent(cleanIds.join(','))}` : '';

    const res = await fetchWithTimeout(
      resolveApiUrl(`/api/whatsapp/message-statuses${qs}`),
      {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      },
      8000
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<WhatsAppMessageStatusesResponse>;
    if (!data?.ok || !data.webhookStatus) return null;
    return {
      ok: true,
      webhookStatus: data.webhookStatus,
      statuses: data.statuses || {},
    };
  } catch {
    return null;
  }
}

