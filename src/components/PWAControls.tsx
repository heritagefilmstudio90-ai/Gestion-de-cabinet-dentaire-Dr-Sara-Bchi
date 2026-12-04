import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  Download,
  WifiOff,
  RefreshCw,
  X,
  Monitor,
  Smartphone,
  Tablet,
  ExternalLink,
  Copy,
  Check,
  CheckCircle2,
  FolderArchive,
  Laptop,
  Puzzle,
  QrCode,
  AlertTriangle,
  Share2,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  downloadBrowserExtensionPackage,
  downloadMacAppPackage,
  downloadWindowsAppPackage,
} from '../lib/macInstaller';
import {
  DEFAULT_STANDALONE_HOSTING_URL,
  getRuntimeIndependenceInfo,
} from '../lib/smsGateway';
import {
  classifyTargetUrlStatus,
  copyTextWithFallback,
  DeploymentStatusResponse,
  resolveQrAndInstallTarget,
} from '../lib/pwaInstallHelpers';
import {
  applySWUpdate,
  dismissSWOfflineReady,
  dismissSWUpdatePrompt,
  getSWLifecycleState,
  subscribeSWLifecycle,
  SWLifecycleState,
} from '../lib/swUpdateStore';

export const PWAInstallButton: React.FC<{
  variant?: 'sidebar' | 'header';
  alwaysShow?: boolean;
  openModalOnClick?: boolean;
}> = ({ variant = 'header', alwaysShow = false, openModalOnClick = false }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, isMac, isWindows, isInIframe, install } =
    usePWAInstall();
  const PUBLIC_URL_STORAGE_KEY = 'dentaflow_install_public_url';

  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copyWarning, setCopyWarning] = useState<string | null>(null);
  const [copiedDeployCmd, setCopiedDeployCmd] = useState(false);
  const [downloadingWin, setDownloadingWin] = useState(false);
  const [downloadingMac, setDownloadingMac] = useState(false);
  const [downloadingExt, setDownloadingExt] = useState(false);
  const [packageStatus, setPackageStatus] = useState<string | null>(null);
  const [targetUrlInput, setTargetUrlInput] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      const saved = window.localStorage.getItem('dentaflow_install_public_url') || '';
      if (saved.startsWith('http')) return saved;
    } catch {
      // Ignore storage error
    }
    return window.location.origin;
  });
  const [hasEditedUrl, setHasEditedUrl] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const saved = window.localStorage.getItem('dentaflow_install_public_url') || '';
      return saved.startsWith('http');
    } catch {
      return false;
    }
  });
  const [deployStatus, setDeployStatus] = useState<DeploymentStatusResponse | null>(null);
  const [checkingDeploy, setCheckingDeploy] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const targetUrlInputRef = useRef<HTMLInputElement | null>(null);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const runtimeInfo = useMemo(() => getRuntimeIndependenceInfo(), []);
  const firebaseDeployCommand =
    'npx firebase-tools login && npm run build && npx firebase-tools deploy --only hosting,firestore:rules';

  const resolvedTargetUrl = useMemo(
    () =>
      resolveQrAndInstallTarget({
        currentOrigin,
        userInput: targetUrlInput,
        hasEditedUrl,
        isStandaloneHost: runtimeInfo.isStandaloneHost,
        deployStatus,
      }),
    [currentOrigin, targetUrlInput, hasEditedUrl, runtimeInfo.isStandaloneHost, deployStatus]
  );

  const targetClassification = useMemo(
    () =>
      classifyTargetUrlStatus({
        targetUrl: resolvedTargetUrl,
        deployStatus,
        checking: checkingDeploy,
        isStandaloneHost: runtimeInfo.isStandaloneHost,
        currentOrigin,
      }),
    [resolvedTargetUrl, deployStatus, checkingDeploy, runtimeInfo.isStandaloneHost, currentOrigin]
  );

  const isTargetVerifiedLive = targetClassification === 'verified_live';
  const isDevPreviewUrl = resolvedTargetUrl.includes('://ais-dev-');

  const refreshDeploymentStatus = React.useCallback(
    async (explicitTargetUrl?: string) => {
      if (runtimeInfo.isEmbeddedNative) {
        setDeployStatus(null);
        return;
      }
      setCheckingDeploy(true);
      try {
        const probeTarget = (explicitTargetUrl ?? resolvedTargetUrl).trim();
        const qs = probeTarget
          ? `?targetUrl=${encodeURIComponent(probeTarget)}`
          : '';
        const res = await fetch(`/api/deployment-status${qs}`);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const data: DeploymentStatusResponse | null =
          res.ok && ct.includes('application/json') ? await res.json() : null;
        if (!data) return;
        setDeployStatus(data);
        if (!hasEditedUrl) {
          if (runtimeInfo.isStandaloneHost && currentOrigin.startsWith('http')) {
            setTargetUrlInput(currentOrigin);
          } else if (data.isFirebaseHostingLive && data.firebaseHostingUrl) {
            setTargetUrlInput(data.firebaseHostingUrl);
          } else if (data.isSharedLive && data.sharedUrl) {
            setTargetUrlInput(data.sharedUrl);
          } else if (currentOrigin.startsWith('http')) {
            setTargetUrlInput(currentOrigin);
          }
        }
      } catch {
        setDeployStatus(null);
      } finally {
        setCheckingDeploy(false);
      }
    },
    [
      hasEditedUrl,
      currentOrigin,
      resolvedTargetUrl,
      runtimeInfo.isEmbeddedNative,
      runtimeInfo.isStandaloneHost,
    ]
  );

  useEffect(() => {
    if (!showInstallGuide) return;
    const timer = window.setTimeout(() => {
      void refreshDeploymentStatus(resolvedTargetUrl);
    }, hasEditedUrl ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [showInstallGuide, resolvedTargetUrl, hasEditedUrl, refreshDeploymentStatus]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (
      isTargetVerifiedLive &&
      !resolvedTargetUrl.includes('://ais-dev-') &&
      !resolvedTargetUrl.includes('://ais-pre-')
    ) {
      try {
        window.localStorage.setItem(PUBLIC_URL_STORAGE_KEY, resolvedTargetUrl);
      } catch {
        // Ignore storage error
      }
    }
  }, [isTargetVerifiedLive, resolvedTargetUrl]);

  useEffect(() => {
    if (!showInstallGuide || !resolvedTargetUrl) return;
    let cancelled = false;
    void QRCode.toDataURL(resolvedTargetUrl, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0B2239',
        light: '#FFFFFF',
      },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [showInstallGuide, resolvedTargetUrl]);

  if (isInstalled) {
    if (!alwaysShow) return null;
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>Application installée</span>
      </span>
    );
  }

  const handleClick = async () => {
    if (!openModalOnClick && isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setPackageStatus(null);
    setCopyWarning(null);
    setShowInstallGuide(true);
  };

  const handleDirectPWAInstall = async () => {
    const accepted = await install();
    if (accepted) {
      setShowInstallGuide(false);
    }
  };

  const handleCopyUrl = async () => {
    setCopyWarning(null);
    const ok = await copyTextWithFallback(resolvedTargetUrl, targetUrlInputRef.current);
    if (ok) {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } else {
      setCopyWarning(
        'Votre navigateur bloque la copie automatique ici : le lien ci-dessus a été sélectionné, appuyez sur Cmd+C / Ctrl+C.'
      );
    }
  };

  const handleShareUrl = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Gestion de cabinet dentaire Dr. Sara Bchi',
          text: "Ouvrez ce lien dans Safari (iPhone/iPad) ou Chrome (Android) pour installer l'application du cabinet :",
          url: resolvedTargetUrl,
        });
        return;
      } catch {
        // User cancelled share or share not allowed in iframe; fallback to copy
      }
    }
    await handleCopyUrl();
  };

  const handleCopyDeployCmd = async () => {
    const ok = await copyTextWithFallback(firebaseDeployCommand);
    if (ok) {
      setCopiedDeployCmd(true);
      setTimeout(() => setCopiedDeployCmd(false), 2500);
    }
  };

  const handleDownloadWindowsApp = async () => {
    setDownloadingWin(true);
    setPackageStatus(null);
    try {
      await downloadWindowsAppPackage(resolvedTargetUrl);
      setPackageStatus(
        'Paquet Windows Cabinet-Dr-Sara-Bchi-Windows.zip téléchargé ! Extrayez tout le ZIP (Clic droit → Extraire tout…) puis double-cliquez sur « Installer sur Windows.bat ».'
      );
    } catch {
      setPackageStatus('Impossible de générer le paquet Windows. Réessayez dans un instant.');
    } finally {
      setDownloadingWin(false);
    }
  };

  const handleDownloadMacApp = async () => {
    setDownloadingMac(true);
    setPackageStatus(null);
    try {
      await downloadMacAppPackage(resolvedTargetUrl);
      setPackageStatus(
        'Fichier Cabinet-Dr-Sara-Bchi-Mac.zip téléchargé ! Décompressez-le puis lancez « Installer sur Mac.command » (ou via Terminal si macOS bloque le fichier).'
      );
    } catch {
      setPackageStatus('Impossible de générer le paquet Mac. Réessayez dans un instant.');
    } finally {
      setDownloadingMac(false);
    }
  };

  const handleDownloadExtension = async () => {
    setDownloadingExt(true);
    setPackageStatus(null);
    try {
      await downloadBrowserExtensionPackage(resolvedTargetUrl);
      setPackageStatus(
        'Extension Cabinet-Dr-Sara-Bchi-Extension.zip téléchargée ! Décompressez-la puis chargez le dossier dans chrome://extensions ou edge://extensions.'
      );
    } catch {
      setPackageStatus("Impossible de générer l'extension navigateur. Réessayez dans un instant.");
    } finally {
      setDownloadingExt(false);
    }
  };

  const buttonLabel = isIOS && !isInstallable ? 'Installer (iOS)' : 'Installer Desktop / Mobile';
  const currentUrl = resolvedTargetUrl;

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={
          variant === 'sidebar'
            ? 'flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0'
            : 'flex items-center gap-1.5 max-[400px]:gap-1 rounded-full border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-3 max-[400px]:px-2.5 py-1.5 text-xs font-medium text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors whitespace-nowrap shrink-0'
        }
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span className={variant === 'header' && !alwaysShow ? 'hidden 2xl:inline' : ''}>
          {buttonLabel}
        </span>
        {variant === 'header' && !alwaysShow && <span className="2xl:hidden">Installer</span>}
      </button>

      {showInstallGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-start sm:items-center justify-center overflow-y-auto bg-slate-900/50 dark:bg-black/75 p-3 sm:p-4 pt-safe pb-safe"
            onClick={() => setShowInstallGuide(false)}
          >
            <div
              className="my-auto w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Installer Gestion de cabinet dentaire Dr. Sara Bchi — iPhone, Android, Mac &amp; Windows
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Créez une application autonome avec icône sur le Bureau ou l’écran d’accueil, sans barre Chrome.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInstallGuide(false)}
                  aria-label="Fermer"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {targetClassification === 'verified_live' && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-[11px] text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>Lien public vérifié (HTTP 200) — iOS, Android, Mac &amp; Windows :</strong> le QR Code et le lien d’installation fonctionnent directement sur téléphone même si Google AI Studio est fermé.
                  </span>
                </div>
              )}

              {targetClassification !== 'verified_live' && targetClassification !== 'checking' && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 p-3.5 space-y-2.5 text-xs text-amber-950 dark:text-amber-100">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>
                        {targetClassification === 'aistudio_dev_blocked'
                          ? 'Publication requise avant de scanner sur iPhone / Android'
                          : targetClassification === 'aistudio_cookie_gate'
                          ? 'Lien aperçu AI Studio bloqué sur iOS / Safari'
                          : targetClassification === 'firebase_not_deployed'
                          ? 'Domaine Firebase pas encore mis en ligne (HTTP 404)'
                          : 'Adresse cible inaccessible depuis un téléphone'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void refreshDeploymentStatus(resolvedTargetUrl)}
                      disabled={checkingDeploy}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-200 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3 w-3 ${checkingDeploy ? 'animate-spin' : ''}`} />
                      <span>Revérifier</span>
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
                    {targetClassification === 'firebase_not_deployed' ? (
                      <>
                        L’adresse <code>{resolvedTargetUrl}</code> répond actuellement <strong>HTTP {deployStatus?.firebaseHttpStatus ?? 404}</strong>.
                      </>
                    ) : targetClassification === 'aistudio_cookie_gate' ? (
                      <>
                        L’URL d’aperçu Google AI Studio exige une validation de cookies Google incompatible avec iOS Safari / Android PWA.
                      </>
                    ) : (
                      <>
                        Vous êtes actuellement dans l’aperçu privé Google AI Studio : votre iPhone ou téléphone Android ne peut pas ouvrir ce lien privé tant que l’application n’est pas publiée.
                      </>
                    )}
                  </p>
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-white/90 dark:bg-slate-900 p-2.5 space-y-1.5 text-[11px] text-slate-700 dark:text-slate-200">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      Comment activer le QR Code &amp; le lien iOS / Android en 1 minute :
                    </p>
                    <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                      <li>
                        <strong>Sur votre iPhone / Android dès maintenant :</strong> scannez le QR Code ci-dessous et connectez-vous dans Safari / Chrome avec le <strong>même compte Google</strong> que Google AI Studio (ou utilisez « Partager » dans Google AI Studio en haut à droite).
                      </li>
                      <li>
                        <strong>Lien public permanent sans compte Google (recommandé) :</strong> cliquez sur <strong>Deploy (Cloud Run)</strong> en haut à droite de Google AI Studio, puis collez l’URL <code>https://...run.app</code> créée dans le champ ci-dessous.
                      </li>
                      <li>
                        <strong>Ou sur Firebase Hosting (<code>{DEFAULT_STANDALONE_HOSTING_URL}</code>) :</strong> téléchargez le projet puis exécutez sur votre ordinateur :
                      </li>
                    </ol>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                      <code className="flex-1 text-[10px] font-mono bg-slate-100 dark:bg-slate-800 rounded px-2 py-1 text-slate-800 dark:text-slate-100 break-all select-all">
                        {firebaseDeployCommand}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyDeployCmd()}
                        className="inline-flex items-center justify-center gap-1 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-100/80 dark:bg-amber-900/50 px-2.5 py-1 text-[11px] font-semibold text-amber-950 dark:text-amber-100 hover:bg-amber-200/80 whitespace-nowrap shrink-0"
                      >
                        {copiedDeployCmd ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            <span>Commande copiée</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copier</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {isInIframe && (
                <div className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/50 p-3.5 text-xs text-sky-950 dark:text-sky-100 space-y-2">
                  <p className="font-semibold">
                    Étape recommandée sur PC Windows / Mac : ouvrez hors aperçu pour installer en 1 clic
                  </p>
                  <p className="text-[11px] leading-relaxed text-sky-900 dark:text-sky-200">
                    L’aperçu intégré bloque l’installation directe du navigateur. Ouvrez l’application dans un onglet Chrome ou Microsoft Edge autonome : le bouton <strong>Installer</strong> apparaîtra immédiatement.
                  </p>
                  <a
                    href={currentOrigin || resolvedTargetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1598C7] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1082AC] transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Ouvrir dans un onglet autonome</span>
                  </a>
                </div>
              )}

              {isInstallable && (
                <div className="rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50/90 dark:bg-emerald-950/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-emerald-950 dark:text-emerald-100 space-y-0.5">
                    <p className="font-semibold">
                      {isAndroid
                        ? 'Installation directe prête sur cet appareil Android'
                        : isWindows
                        ? 'Installation directe prête sur ce PC Windows'
                        : 'Installation directe prête sur cet appareil'}
                    </p>
                    <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                      Installe l’application en fenêtre autonome (icône Bureau + Menu Démarrer, sans barre Chrome).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDirectPWAInstall}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Installer maintenant</span>
                  </button>
                </div>
              )}

              {/* URL de connexion cible pour les exports bureau & QR Code mobile */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-200">
                    Adresse du cabinet liée à l’icône Bureau &amp; au QR Code
                  </label>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {resolvedTargetUrl !== DEFAULT_STANDALONE_HOSTING_URL && (
                      <button
                        type="button"
                        onClick={() => {
                          setHasEditedUrl(true);
                          setCopyWarning(null);
                          setTargetUrlInput(DEFAULT_STANDALONE_HOSTING_URL);
                        }}
                        className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
                      >
                        URL Firebase autonome
                      </button>
                    )}
                    {currentOrigin.startsWith('http') &&
                      resolvedTargetUrl !== currentOrigin && (
                        <button
                          type="button"
                          onClick={() => {
                            setHasEditedUrl(false);
                            setCopyWarning(null);
                            try {
                              window.localStorage.removeItem(PUBLIC_URL_STORAGE_KEY);
                            } catch {
                              // Ignore storage error
                            }
                            setTargetUrlInput(currentOrigin);
                          }}
                          className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:underline whitespace-nowrap"
                        >
                          Lien actuel
                        </button>
                      )}
                    {deployStatus?.sharedUrl &&
                      resolvedTargetUrl !== deployStatus.sharedUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setHasEditedUrl(true);
                            setCopyWarning(null);
                            setTargetUrlInput(deployStatus.sharedUrl);
                          }}
                          className="text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                        >
                          URL publiée AI Studio
                        </button>
                      )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    ref={targetUrlInputRef}
                    type="url"
                    value={targetUrlInput}
                    onChange={(e) => {
                      setHasEditedUrl(true);
                      setCopyWarning(null);
                      setTargetUrlInput(e.target.value);
                    }}
                    placeholder={DEFAULT_STANDALONE_HOSTING_URL}
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    title="Copier le lien"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    {copiedUrl ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedUrl ? 'Copié' : 'Copier'}</span>
                  </button>
                </div>
                {copyWarning && (
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    {copyWarning}
                  </p>
                )}
                {isTargetVerifiedLive ? (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                    Vérifié en ligne : prêt pour Safari (iPhone/iPad), Chrome (Android), Mac &amp; Windows.
                  </p>
                ) : isDevPreviewUrl ? (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300">
                    Aperçu privé AI Studio : basculez sur <strong>URL Firebase autonome</strong> après déploiement (ou collez votre URL publique HTTPS).
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {checkingDeploy
                      ? 'Vérification de disponibilité sur mobile en cours...'
                      : 'Utilisez une adresse HTTPS publique sans page de connexion Google pour installer sur iOS et Android.'}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-4">
                {/* Mobile Remote Tracking: QR Code + iOS & Android Instructions */}
                <div
                  className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3 text-xs ${
                    isIOS || isAndroid ? 'order-1' : 'order-2'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                      <QrCode className="h-4 w-4 text-[#1598C7] shrink-0" />
                      <span>Installation sur Portable (iOS &amp; Android)</span>
                    </div>
                    {isTargetVerifiedLive ? (
                      <span className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-200">
                        Actif sur iOS &amp; Android
                      </span>
                    ) : (
                      <span className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                        {targetClassification === 'firebase_not_deployed'
                          ? 'Firebase non déployé (404)'
                          : targetClassification === 'checking'
                          ? 'Vérification...'
                          : 'Lien privé — publication requise'}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    {qrDataUrl && (
                      <div className="flex flex-col items-center gap-1.5 shrink-0">
                        <div
                          className={`rounded-xl border bg-white p-2.5 shadow-xs ${
                            isTargetVerifiedLive
                              ? 'border-emerald-300 dark:border-emerald-700'
                              : 'border-amber-300 dark:border-amber-700'
                          }`}
                        >
                          <img
                            src={qrDataUrl}
                            alt="QR Code d'installation mobile — Gestion de cabinet dentaire Dr. Sara Bchi"
                            width={136}
                            height={136}
                            className="h-32 w-32"
                          />
                        </div>
                        <a
                          href={qrDataUrl}
                          download="QR-Cabinet-Dr-Sara-Bchi.png"
                          className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-700 dark:text-sky-400 hover:underline"
                        >
                          <Download className="h-3 w-3" />
                          <span>Télécharger QR (PNG)</span>
                        </a>
                      </div>
                    )}

                    <div className="space-y-2.5 flex-1 min-w-0 w-full">
                      <div
                        className={`rounded-lg border p-2.5 ${
                          isIOS
                            ? 'border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-sky-950/30'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                          <Tablet className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                          <span>iPhone &amp; iPad (iOS / iPadOS)</span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          Ouvrez l’adresse publique dans <strong>Safari</strong> (pas WhatsApp), touchez <strong>Partager</strong> puis <strong>Sur l’écran d’accueil</strong>.
                        </p>
                      </div>

                      <div
                        className={`rounded-lg border p-2.5 ${
                          isAndroid
                            ? 'border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-sky-950/30'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                          <Smartphone className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                          <span>Android (Smartphone &amp; Tablette)</span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          Ouvrez l’adresse publique dans <strong>Chrome</strong> puis sélectionnez <strong>⋮ → Installer l’application</strong> (ou « Ajouter à l’écran d’accueil »).
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Direct Downloadable Windows + Mac App + Browser Extension */}
                <div
                  className={`rounded-xl border p-4 space-y-3 ${
                    isIOS || isAndroid ? 'order-2' : 'order-1'
                  } ${
                    isMac || (!isIOS && !isAndroid)
                      ? 'border-sky-300 dark:border-sky-700 bg-sky-50/80 dark:bg-sky-950/35'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                      <Monitor className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span>Installeurs Bureau 1-Clic — PC Windows &amp; Mac</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    Téléchargez le paquet adapté à votre ordinateur : un double-clic crée l’icône <strong>Dr. Sara Bchi</strong> sur votre Bureau et ouvre le logiciel en fenêtre dédiée, sans barre Chrome en haut.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={downloadingWin}
                      onClick={handleDownloadWindowsApp}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1598C7] hover:bg-[#1082AC] px-3 py-2.5 text-xs font-semibold text-white disabled:opacity-60 transition-colors"
                    >
                      <Laptop className="h-4 w-4 shrink-0" />
                      <span>{downloadingWin ? 'Préparation...' : 'PC Windows (.zip)'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={downloadingMac}
                      onClick={handleDownloadMacApp}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#163B63] dark:bg-sky-700 px-3 py-2.5 text-xs font-semibold text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-600 disabled:opacity-60 transition-colors"
                    >
                      <FolderArchive className="h-4 w-4 shrink-0" />
                      <span>{downloadingMac ? 'Préparation...' : 'Mac (.zip)'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={downloadingExt}
                      onClick={handleDownloadExtension}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 transition-colors"
                    >
                      <Puzzle className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span>{downloadingExt ? 'Préparation...' : 'Extension (.zip)'}</span>
                    </button>
                  </div>

                  {packageStatus && (
                    <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-2 text-[11px] text-emerald-900 dark:text-emerald-200 leading-relaxed">
                      {packageStatus}
                    </div>
                  )}

                  <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-300 space-y-2">
                    <div
                      className={`rounded-md border px-2.5 py-2 ${
                        isWindows
                          ? 'border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-sky-950/35'
                          : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50'
                      }`}
                    >
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        Windows 10 / 11 — Méthode directe sans fichier ZIP (Recommandée, zéro blocage Windows) :
                      </p>
                      <ol className="mt-1 list-decimal list-inside space-y-0.5 leading-relaxed">
                        <li>
                          Ouvrez l’adresse ci-dessus dans <strong>Google Chrome</strong> ou <strong>Microsoft Edge</strong> (via « Ouvrir dans un onglet autonome »).
                        </li>
                        <li>
                          Cliquez sur l’icône <strong>Installer</strong> dans la barre d’adresse en haut à droite, ou dans le menu : <strong>⋮ → Caster, enregistrer et partager → Installer la page en tant qu’application…</strong> (Edge : <strong>⋯ → Applications → Installer ce site en tant qu’application</strong>).
                        </li>
                      </ol>
                    </div>
                    <p>
                      <strong>PC Windows 10/11 (via ZIP) :</strong> faites clic droit → <strong>Extraire tout…</strong> sur <code>Cabinet-Dr-Sara-Bchi-Windows.zip</code>, puis double-cliquez uniquement sur <code>Installer sur Windows.bat</code> (si SmartScreen s’affiche : <em>Informations complémentaires → Exécuter quand même</em> ; le sous-dossier <code>ressources</code> contient uniquement les fichiers techniques).
                    </p>
                    <p>
                      <strong>Mac version M (M1/M2/M3/M4) &amp; Intel — Safari direct :</strong> copiez le lien ci-dessous, ouvrez-le dans <strong>Safari</strong> puis cliquez en haut sur <strong>Fichier → Ajouter au Dock…</strong> (zéro Chrome requis). Pour un binaire natif Apple Silicon <code>.app</code>/<code>.dmg</code>, utilisez <code>npm run native:desktop:mac-m</code>.
                    </p>
                    <p>
                      <strong>Mac (paquet .app ZIP) :</strong> extrayez <code>Cabinet-Dr-Sara-Bchi-Mac.zip</code> puis ouvrez <code>Installer sur Mac.command</code> (si macOS le bloque, glissez-le dans Terminal après <code>bash </code>).
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    title={currentUrl}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Lien copié !</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copier le lien d'installation</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareUrl()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                  >
                    <Share2 className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Partager (iOS / Android)</span>
                  </button>

                  <a
                    href={resolvedTargetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Tester le lien</span>
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInstallGuide(false)}
                  className="rounded-lg bg-slate-900 dark:bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-sky-500 transition-colors whitespace-nowrap ml-auto"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

export const SWUpdateNotification: React.FC = () => {
  const [swState, setSwState] = useState<SWLifecycleState>(() => getSWLifecycleState());

  useEffect(() => {
    return subscribeSWLifecycle(setSwState);
  }, []);

  const showUpdateCard = swState.needRefresh && !swState.dismissed;
  const showOfflineReady = swState.offlineReady && !showUpdateCard;

  if (!showUpdateCard && !showOfflineReady) return null;

  if (showUpdateCard) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="w-full max-w-sm rounded-2xl border border-sky-200 dark:border-sky-800 bg-white dark:bg-slate-900 p-4 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-50 dark:bg-sky-950/70 text-[#1598C7] dark:text-sky-400">
            <RefreshCw className={`h-4 w-4 ${swState.isUpdating ? 'animate-spin' : ''}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">
                Mise à jour disponible
              </p>
              <button
                type="button"
                onClick={dismissSWUpdatePrompt}
                disabled={swState.isUpdating}
                aria-label="Fermer la notification de mise à jour"
                className="rounded-md p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
              Une nouvelle version de l’application a été téléchargée en arrière-plan.
            </p>
            {swState.updateError && (
              <p className="mt-1.5 text-[11px] font-medium text-red-600 dark:text-red-400">
                {swState.updateError}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={swState.isUpdating}
                onClick={() => void applySWUpdate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1598C7] hover:bg-[#1082AC] px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`h-3 w-3 ${swState.isUpdating ? 'animate-spin' : ''}`} />
                <span>{swState.isUpdating ? 'Actualisation...' : 'Rafraîchir maintenant'}</span>
              </button>
              <button
                type="button"
                disabled={swState.isUpdating}
                onClick={dismissSWUpdatePrompt}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                Plus tard
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/90 px-3.5 py-2 text-xs font-medium text-emerald-900 dark:text-emerald-200 shadow-md"
    >
      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
      <span>Application prête pour l’utilisation hors ligne</span>
      <button
        type="button"
        onClick={dismissSWOfflineReady}
        aria-label="Fermer"
        className="ml-1 rounded p-0.5 text-emerald-700/70 dark:text-emerald-300/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
};

export const OfflineIndicator: React.FC<{ hasPendingSync?: boolean }> = ({ hasPendingSync }) => {
  const isOnline = useOnlineStatus();
  const [swState, setSwState] = useState<SWLifecycleState>(() => getSWLifecycleState());

  useEffect(() => {
    return subscribeSWLifecycle(setSwState);
  }, []);

  const hasSwNotice = (swState.needRefresh && !swState.dismissed) || swState.offlineReady;
  const hasNetworkNotice = !isOnline || Boolean(hasPendingSync);

  if (!hasSwNotice && !hasNetworkNotice) return null;

  return (
    <div className="no-print fixed bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] lg:bottom-4 right-3 lg:right-4 z-40 flex flex-col items-end gap-2 max-w-[calc(100vw-1.5rem)] sm:max-w-[calc(100vw-2rem)]">
      <SWUpdateNotification />

      {hasNetworkNotice && (
        <div
          className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium shadow-md border ${
            !isOnline
              ? 'bg-amber-50 dark:bg-amber-950/90 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
              : 'bg-sky-50 dark:bg-sky-950/90 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
          }`}
        >
          {!isOnline ? (
            <>
              <WifiOff className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>Mode hors ligne — Données locales actives, synchronisation automatique au retour du réseau</span>
            </>
          ) : (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-700 dark:text-sky-400 shrink-0" />
              <span>Synchronisation multi-utilisateurs en cours...</span>
            </>
          )}
        </div>
      )}
    </div>
  );
};
