import { useEffect, useState } from 'react';
import { detectNativeCapacitor } from '../lib/capacitorBridge';
import { detectNativeTauri } from '../lib/smsGateway';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [isWindows, setIsWindows] = useState(false);
  const [isInIframe, setIsInIframe] = useState(false);

  useEffect(() => {
    const checkStandalone = () =>
      detectNativeCapacitor() ||
      detectNativeTauri() ||
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    setIsInstalled(checkStandalone());

    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIPadOS =
      (window.navigator.platform === 'MacIntel' || /macintosh/.test(userAgent)) &&
      window.navigator.maxTouchPoints > 1;
    const iosDetected = /iphone|ipad|ipod/.test(userAgent) || isIPadOS;
    const androidDetected = /android/.test(userAgent);
    const macDetected =
      !iosDetected &&
      (/macintosh|mac os x/.test(userAgent) || window.navigator.platform === 'MacIntel');
    const windowsDetected =
      !iosDetected &&
      !androidDetected &&
      (/windows|win32|win64/.test(userAgent) ||
        window.navigator.platform.toLowerCase().includes('win'));

    setIsIOS(iosDetected);
    setIsAndroid(androidDetected);
    setIsMac(macDetected);
    setIsWindows(windowsDetected);

    try {
      setIsInIframe(window.self !== window.top);
    } catch {
      setIsInIframe(true);
    }

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayChange = () => setIsInstalled(checkStandalone());

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    mediaQuery.addEventListener?.('change', handleDisplayChange);
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      mediaQuery.removeEventListener?.('change', handleDisplayChange);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    isAndroid,
    isMac,
    isWindows,
    isInIframe,
    install,
  };
}
