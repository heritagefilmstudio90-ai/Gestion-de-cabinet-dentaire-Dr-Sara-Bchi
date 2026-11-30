export interface CapacitorPluginListenerHandle {
  remove?: () => Promise<void> | void;
}

interface CapacitorPluginsMap {
  SplashScreen?: {
    hide?: (options?: { fadeOutDuration?: number }) => Promise<void>;
  };
  StatusBar?: {
    setStyle?: (options: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }) => Promise<void>;
    setBackgroundColor?: (options: { color: string }) => Promise<void>;
    setOverlaysWebView?: (options: { overlay: boolean }) => Promise<void>;
  };
  App?: {
    addListener?: (
      eventName: 'backButton' | 'appStateChange',
      listenerFunc: (data: { canGoBack?: boolean; isActive?: boolean }) => void
    ) => Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
    minimizeApp?: () => Promise<void>;
  };
  Network?: {
    getStatus?: () => Promise<{ connected: boolean; connectionType: string }>;
    addListener?: (
      eventName: 'networkStatusChange',
      listenerFunc: (status: { connected: boolean; connectionType: string }) => void
    ) => Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
  };
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => 'ios' | 'android' | 'web';
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: CapacitorPluginsMap;
}

export interface MobileRuntimeDiagnostics {
  isNativeCapacitor: boolean;
  platform: 'ios' | 'android' | 'web';
  isStandalonePwa: boolean;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  safeAreaInsets: {
    top: string;
    bottom: string;
    left: string;
    right: string;
  };
  plugins: {
    splashScreen: boolean;
    statusBar: boolean;
    app: boolean;
    network: boolean;
  };
  networkType: string | null;
  initialized: boolean;
}

let bridgeInitialized = false;
let latestNetworkType: string | null = null;
let themeObserver: MutationObserver | null = null;

function getCapacitorGlobal(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor || null;
}

export function detectNativeCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = getCapacitorGlobal();
  if (cap?.isNativePlatform) {
    try {
      return Boolean(cap.isNativePlatform());
    } catch {
      return false;
    }
  }
  return window.location.protocol === 'capacitor:' || Boolean(cap);
}

export function getCapacitorPlatform(): 'ios' | 'android' | 'web' {
  const cap = getCapacitorGlobal();
  if (cap?.getPlatform) {
    try {
      const platform = cap.getPlatform();
      if (platform === 'ios' || platform === 'android') return platform;
    } catch {
      // Fallback below
    }
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'capacitor:') {
    return 'ios';
  }
  return 'web';
}

async function syncCapacitorStatusBarTheme(): Promise<void> {
  const cap = getCapacitorGlobal();
  const statusBar = cap?.Plugins?.StatusBar;
  if (!statusBar) return;

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const platform = getCapacitorPlatform();

  try {
    if (platform === 'android' && statusBar.setOverlaysWebView) {
      await statusBar.setOverlaysWebView({ overlay: false });
    }
    if (statusBar.setStyle) {
      // DARK = light icons on dark background; LIGHT = dark icons on light background
      await statusBar.setStyle({ style: isDark ? 'DARK' : 'LIGHT' });
    }
    if (platform === 'android' && statusBar.setBackgroundColor) {
      await statusBar.setBackgroundColor({ color: isDark ? '#020617' : '#FFFFFF' });
    }
  } catch {
    // Ignore unsupported StatusBar calls in hybrid environments
  }
}

export async function initCapacitorPlugins(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (bridgeInitialized) return;
  bridgeInitialized = true;

  const isNative = detectNativeCapacitor();
  const platform = getCapacitorPlatform();

  document.documentElement.dataset.mobilePlatform = platform;
  if (isNative) {
    document.documentElement.classList.add('capacitor-native', `capacitor-${platform}`);
  }

  const cap = getCapacitorGlobal();
  const plugins = cap?.Plugins;
  if (!isNative || !plugins) {
    return;
  }

  await syncCapacitorStatusBarTheme();

  if (!themeObserver) {
    themeObserver = new MutationObserver(() => {
      void syncCapacitorStatusBarTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  if (plugins.App?.addListener) {
    try {
      await plugins.App.addListener('backButton', ({ canGoBack }) => {
        const backEvent = new CustomEvent('dentaflow:android-back', { cancelable: true });
        const notCancelled = window.dispatchEvent(backEvent);
        if (!notCancelled) return;
        if (canGoBack || window.history.length > 1) {
          window.history.back();
        } else if (plugins.App?.minimizeApp) {
          void plugins.App.minimizeApp();
        }
      });
    } catch {
      // Ignore listener setup error on unsupported shells
    }

    try {
      await plugins.App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          window.dispatchEvent(new CustomEvent('dentaflow:app-resume'));
        }
      });
    } catch {
      // Ignore listener setup error
    }
  }

  if (plugins.Network) {
    try {
      const initial = await plugins.Network.getStatus?.();
      if (initial) {
        latestNetworkType = initial.connectionType;
      }
      await plugins.Network.addListener?.('networkStatusChange', (status) => {
        latestNetworkType = status.connectionType;
        window.dispatchEvent(new Event(status.connected ? 'online' : 'offline'));
      });
    } catch {
      // Ignore network listener errors
    }
  }

  if (plugins.SplashScreen?.hide) {
    window.requestAnimationFrame(() => {
      void plugins.SplashScreen?.hide?.({ fadeOutDuration: 220 }).catch(() => {
        // Ignore SplashScreen hide errors
      });
    });
  }
}

export function getMobileRuntimeDiagnostics(): MobileRuntimeDiagnostics {
  const cap = getCapacitorGlobal();
  const isNative = detectNativeCapacitor();
  const platform = getCapacitorPlatform();
  const isStandalonePwa =
    typeof window !== 'undefined' &&
    Boolean(
      window.matchMedia?.('(display-mode: standalone)').matches ||
        (window.navigator as { standalone?: boolean }).standalone
    );

  let safeTop = '0px';
  let safeBottom = '0px';
  let safeLeft = '0px';
  let safeRight = '0px';
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const style = getComputedStyle(document.documentElement);
    safeTop = style.getPropertyValue('--sat').trim() || '0px';
    safeBottom = style.getPropertyValue('--sab').trim() || '0px';
    safeLeft = style.getPropertyValue('--sal').trim() || '0px';
    safeRight = style.getPropertyValue('--sar').trim() || '0px';
  }

  const hasPlugin = (name: keyof CapacitorPluginsMap) =>
    Boolean(cap?.isPluginAvailable?.(name) || cap?.Plugins?.[name]);

  return {
    isNativeCapacitor: isNative,
    platform,
    isStandalonePwa,
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
    viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    safeAreaInsets: {
      top: safeTop,
      bottom: safeBottom,
      left: safeLeft,
      right: safeRight,
    },
    plugins: {
      splashScreen: hasPlugin('SplashScreen'),
      statusBar: hasPlugin('StatusBar'),
      app: hasPlugin('App'),
      network: hasPlugin('Network'),
    },
    networkType: latestNetworkType,
    initialized: bridgeInitialized,
  };
}
