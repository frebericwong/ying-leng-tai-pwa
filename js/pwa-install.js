const APP_URL = 'https://frebericwong.github.io/ying-leng-tai-pwa/';
const TOTAL_AI_ASSETS = 6;

export function getInstallEnvironment() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;

  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (platform === 'MacIntel' && maxTouchPoints > 1);

  const isAndroid = /Android/i.test(ua);

  const isSafari =
    /Safari/i.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Chromium|Android/i.test(ua);

  const isStandalone = Boolean(
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches)) ||
      (typeof navigator !== 'undefined' && navigator.standalone === true)
  );

  return {
    isIOS,
    isAndroid,
    isSafari,
    isStandalone,
    appUrl: APP_URL
  };
}

export async function initPwaAndOffline({ onOfflineStatus } = {}) {
  const env = getInstallEnvironment();
  const emit = (status) => {
    if (typeof onOfflineStatus === 'function') {
      try {
        onOfflineStatus(status);
      } catch (err) {
        console.error('[pwa-install] onOfflineStatus callback error:', err);
      }
    }
  };

  emit({
    state: 'checking',
    cachedCount: 0,
    totalCount: TOTAL_AI_ASSETS,
    label: '正在檢查離線 AI 模型快取…'
  });

  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    emit({
      state: 'error',
      cachedCount: 0,
      totalCount: TOTAL_AI_ASSETS,
      label: '此瀏覽器暫不支援離線快取'
    });
    return { swRegistered: false, isStandalone: env.isStandalone };
  }

  let receivedProgress = false;

  const handleMessage = (event) => {
    const data = event.data;
    if (!data || data.type !== 'OFFLINE_CACHE_PROGRESS') return;
    receivedProgress = true;

    const cachedCount = typeof data.cached === 'number' ? data.cached : 0;
    const totalCount = typeof data.total === 'number' ? data.total : TOTAL_AI_ASSETS;
    const ready = Boolean(data.ready) && cachedCount >= totalCount;

    if (data.error) {
      emit({
        state: 'error',
        cachedCount,
        totalCount,
        label: `離線模型下載中斷（${cachedCount}/${totalCount}）`
      });
      return;
    }

    if (ready) {
      emit({
        state: 'ready',
        cachedCount,
        totalCount,
        label: '✓ 離線 AI 模型就緒'
      });
    } else {
      emit({
        state: 'caching',
        cachedCount,
        totalCount,
        label: `正在準備離線 AI 模型（${cachedCount}/${totalCount}）…`
      });
    }
  };

  navigator.serviceWorker.addEventListener('message', handleMessage);

  const postWarmMessage = (worker) => {
    if (!worker) return false;
    try {
      worker.postMessage({ type: 'WARM_AI_ASSETS' });
      return true;
    } catch (_) {
      return false;
    }
  };

  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloadingForUpdate = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!receivedProgress && navigator.serviceWorker.controller) {
        postWarmMessage(navigator.serviceWorker.controller);
      }

      if (hadController && !reloadingForUpdate && typeof window !== 'undefined') {
        let alreadyReloaded = false;
        try {
          alreadyReloaded = sessionStorage.getItem('ylt_sw_reloaded_v32') === '1';
        } catch (_) {
          alreadyReloaded = true;
        }
        if (!alreadyReloaded) {
          reloadingForUpdate = true;
          try {
            sessionStorage.setItem('ylt_sw_reloaded_v32', '1');
          } catch (_) {}
          window.location.reload();
        }
      }
    });

    const registration = await navigator.serviceWorker.register('./sw.js', {
      scope: './'
    });
    registration.update().catch(() => {});

    const immediateWorker =
      navigator.serviceWorker.controller ||
      registration.active ||
      registration.waiting ||
      registration.installing;

    postWarmMessage(immediateWorker);

    navigator.serviceWorker.ready
      .then((readyReg) => {
        if (!receivedProgress && readyReg && readyReg.active) {
          postWarmMessage(readyReg.active);
        }
      })
      .catch(() => {});

    return {
      swRegistered: true,
      isStandalone: env.isStandalone
    };
  } catch (err) {
    console.error('[pwa-install] Service Worker registration failed:', err);
    emit({
      state: 'error',
      cachedCount: 0,
      totalCount: TOTAL_AI_ASSETS,
      label: '無法註冊離線 Service Worker'
    });
    return {
      swRegistered: false,
      isStandalone: env.isStandalone
    };
  }
}
