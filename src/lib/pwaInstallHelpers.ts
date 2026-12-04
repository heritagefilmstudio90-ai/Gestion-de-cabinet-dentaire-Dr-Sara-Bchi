import { DEFAULT_STANDALONE_HOSTING_URL } from './smsGateway';

export interface TargetUrlProbeResult {
  url: string;
  reachable: boolean;
  status: number | null;
  redirectedToAuth: boolean;
  cookieCheckRequired: boolean;
  hasManifest: boolean;
}

export interface DeploymentStatusResponse {
  currentUrl: string;
  sharedUrl: string;
  isSharedLive: boolean;
  sharedHttpStatus: number | null;
  redirectedToAuth?: boolean;
  cookieCheckRequired?: boolean;
  redirectLocation?: string | null;
  firebaseHostingUrl?: string;
  isFirebaseHostingLive?: boolean;
  firebaseHttpStatus?: number | null;
  targetCheck?: TargetUrlProbeResult | null;
}

export type TargetUrlClassification =
  | 'checking'
  | 'verified_live'
  | 'aistudio_dev_blocked'
  | 'aistudio_cookie_gate'
  | 'firebase_not_deployed'
  | 'unreachable';

export function normalizeInstallOrigin(rawUrl: string, fallbackOrigin: string): string {
  const fallback =
    fallbackOrigin && fallbackOrigin.startsWith('http')
      ? fallbackOrigin
      : DEFAULT_STANDALONE_HOSTING_URL;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallback;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // Invalid URL falls back
  }
  return fallback;
}

export function resolveQrAndInstallTarget(params: {
  currentOrigin: string;
  userInput: string;
  hasEditedUrl: boolean;
  isStandaloneHost: boolean;
  deployStatus: DeploymentStatusResponse | null;
}): string {
  const { currentOrigin, userInput, hasEditedUrl, isStandaloneHost, deployStatus } = params;

  if (hasEditedUrl) {
    return normalizeInstallOrigin(userInput, currentOrigin);
  }

  if (isStandaloneHost && currentOrigin.startsWith('http')) {
    return currentOrigin;
  }

  if (deployStatus?.isFirebaseHostingLive && deployStatus.firebaseHostingUrl) {
    return deployStatus.firebaseHostingUrl;
  }

  if (deployStatus?.isSharedLive && deployStatus.sharedUrl) {
    return deployStatus.sharedUrl;
  }

  return normalizeInstallOrigin(userInput, currentOrigin);
}

export function classifyTargetUrlStatus(params: {
  targetUrl: string;
  deployStatus: DeploymentStatusResponse | null;
  checking: boolean;
  isStandaloneHost: boolean;
  currentOrigin: string;
}): TargetUrlClassification {
  const { targetUrl, deployStatus, checking, isStandaloneHost, currentOrigin } = params;

  let host = '';
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return 'unreachable';
  }

  if (host.startsWith('ais-dev-')) {
    return 'aistudio_dev_blocked';
  }

  if (host.startsWith('ais-pre-')) {
    if (checking && !deployStatus) return 'checking';
    if (
      deployStatus?.isSharedLive &&
      !deployStatus.redirectedToAuth &&
      !deployStatus.cookieCheckRequired
    ) {
      return 'verified_live';
    }
    return 'aistudio_cookie_gate';
  }

  if (host.endsWith('.web.app') || host.endsWith('.firebaseapp.com')) {
    if (checking && !deployStatus) return 'checking';
    const isDefaultFirebase =
      deployStatus?.firebaseHostingUrl &&
      targetUrl.replace(/\/+$/, '') === deployStatus.firebaseHostingUrl.replace(/\/+$/, '');

    if (isDefaultFirebase) {
      if (deployStatus.isFirebaseHostingLive) return 'verified_live';
      if (deployStatus.firebaseHttpStatus === 404 || deployStatus.firebaseHttpStatus !== null) {
        return 'firebase_not_deployed';
      }
    }

    if (deployStatus?.targetCheck && deployStatus.targetCheck.url === targetUrl) {
      if (deployStatus.targetCheck.reachable) return 'verified_live';
      if (deployStatus.targetCheck.status === 404) return 'firebase_not_deployed';
      return 'unreachable';
    }

    if (isStandaloneHost && currentOrigin === targetUrl) {
      return 'verified_live';
    }
    return checking ? 'checking' : 'firebase_not_deployed';
  }

  if (isStandaloneHost && currentOrigin === targetUrl) {
    return 'verified_live';
  }

  if (checking && !deployStatus?.targetCheck) return 'checking';

  if (deployStatus?.targetCheck && deployStatus.targetCheck.url === targetUrl) {
    if (deployStatus.targetCheck.reachable && !deployStatus.targetCheck.redirectedToAuth) {
      return 'verified_live';
    }
    return 'unreachable';
  }

  return 'checking';
}

export async function copyTextWithFallback(
  text: string,
  fallbackInputEl?: HTMLInputElement | null
): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Blocked in cross-origin iframe or restricted WebView; continue to execCommand fallback
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (copied) return true;
    } catch {
      // Ignore execCommand failure
    }

    if (fallbackInputEl) {
      try {
        fallbackInputEl.focus();
        fallbackInputEl.select();
        fallbackInputEl.setSelectionRange(0, text.length);
      } catch {
        // Ignore selection error
      }
    }
  }

  return false;
}
