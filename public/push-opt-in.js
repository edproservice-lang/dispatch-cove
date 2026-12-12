(function() {
  if (!('serviceWorker' in navigator) || !('PushManager' in navigator) || !('Notification' in window)) return;

  const SUB_KEY = 'push_subscribed';
  const DISMISSED_KEY = 'push_dismissed_at';
  const SITE = 'dispatch';
  const WORKER_URL = 'https://push-worker.contatoeterndigital.workers.dev';
  const VAPID_URL = `${WORKER_URL}/vapid-public-key`;
  const SUBMIT_URL = `${WORKER_URL}/subscribe`;

  function hasConsentGiven() {
    try { return localStorage.getItem('cookie_consent') !== null; } catch { return false; }
  }

  function isDismissed() {
    try { return localStorage.getItem(DISMISSED_KEY) !== null; } catch { return false; }
  }

  function isSubscribed() {
    try { return localStorage.getItem(SUB_KEY) === '1'; } catch { return false; }
  }

  function markDismissed() {
    try { localStorage.setItem(DISMISSED_KEY, Date.now()); } catch {}
  }

  function markSubscribed() {
    try { localStorage.setItem(SUB_KEY, '1'); } catch {}
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const output = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      output[i] = rawData.charCodeAt(i);
    }
    return output;
  }

  async function loadVapidKey() {
    try {
      const r = await fetch(VAPID_URL);
      if (!r.ok) throw new Error('vapid key fetch failed');
      const data = await r.json();
      return data.publicKey;
    } catch { return null; }
  }

  function positionOptInAwayFromBanner(modal) {
    const banner = document.querySelector('.cookie-banner');
    if (!banner || banner.getAttribute('hidden') === '') return;

    const bannerRect = banner.getBoundingClientRect();
    const modalRect = modal.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;

    let top, left;

    if (bannerRect.bottom + modalRect.height + 20 <= viewportHeight) {
      top = bannerRect.bottom + 20;
    } else if (bannerRect.top - modalRect.height - 20 >= 0) {
      top = bannerRect.top - modalRect.height - 20;
    } else {
      top = bannerRect.top + bannerRect.height / 2 - modalRect.height / 2;
    }

    if (bannerRect.right + modalRect.width + 20 <= viewportWidth) {
      left = bannerRect.right + 20;
    } else if (bannerRect.left - modalRect.width - 20 >= 0) {
      left = bannerRect.left - modalRect.width - 20;
    } else {
      left = viewportWidth - modalRect.width - 20;
    }

    modal.style.left = `${left}px`;
    modal.style.top = `${top}px`;
  }

  async function showPrompt() {
    if (isSubscribed() || isDismissed()) return;

    const now = Date.now();
    const dismissedAt = Number(localStorage.getItem(DISMISSED_KEY) || 0);
    if (dismissedAt && now - dismissedAt < 14 * 24 * 60 * 60 * 1000) return;

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Push notifications');
    modal.style.cssText = `
      position: fixed; right: 1rem; bottom: 1rem; z-index: 9999;
      background: #fff; border-radius: 0.5rem;
      box-shadow: 0 4px 12px rgba(0,0,0,.15); padding: 1rem 1.25rem;
      max-width: 280px; font-family: system-ui, sans-serif;
      animation: slideIn 0.3s ease;
    `;
    modal.innerHTML = `
      <p style="margin: 0 0 0.75rem; font-size: 0.875rem; line-height: 1.4;">
        Stay updated with new guides. Subscribe to push notifications?
      </p>
      <div style="display: flex; gap: 0.5rem; justify-content: flex-end;">
        <button class="btn" id="push-decline">Dismiss</button>
        <button class="btn" id="push-subscribe">Enable</button>
      </div>
    `;

    document.body.appendChild(modal);

    positionOptInAwayFromBanner(modal);

    modal.addEventListener('click', (e) => {
      if (e.target.id === 'push-decline') {
        document.body.removeChild(modal);
        markDismissed();
      } else if (e.target.id === 'push-subscribe') {
        subscribeUser();
        document.body.removeChild(modal);
        markSubscribed();
      }
    });

    window.addEventListener('click', (e) => {
      if (e.target === modal) {
        document.body.removeChild(modal);
        markDismissed();
      }
    });
  }

  async function subscribeUser() {
    const key = await loadVapidKey();
    if (!key) return;

    Notification.requestPermission().then(permission => {
      if (permission !== 'granted') {
        markDismissed();
        return;
      }

      navigator.serviceWorker.ready.then(async (reg) => {
        try {
          const subscription = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(key)
          });
          const resp = await fetch(SUBMIT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ site: SITE, subscription: subscription.toJSON() })
          });
          if (!resp.ok) {
            const txt = await resp.text();
            console.error('Subscribe failed:', resp.status, txt);
          }
          markSubscribed();
        } catch (err) {
          if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
            markDismissed();
          } else {
            console.error('Subscribe error:', err);
          }
        }
      });
    });
  }

  function waitForCookieConsent(callback, maxWait = 15000) {
    const start = Date.now;

    function check() {
      const banner = document.querySelector('.cookie-banner');
      if (!banner || banner.getAttribute('hidden') !== '') {
        callback();
        return;
      }
      if (Date.now() - start > maxWait) {
        callback();
        return;
      }
      setTimeout(check, 500);
    }
    check();
  }

  function init() {
    if (isSubscribed() || isDismissed()) return;

    if (!('serviceWorker' in navigator) || !('PushManager' in navigator) || !('Notification' in window)) return;

    if (Notification.permission === 'denied') {
      markDismissed();
      return;
    }

    const banner = document.querySelector('.cookie-banner');

    if (hasConsentGiven()) {
      setTimeout(showPrompt, 3000);
      return;
    }

    if (banner && banner.getAttribute('hidden') !== '') {
      setTimeout(showPrompt, 3000);
      return;
    }

    if (banner && !banner.getAttribute('hidden')) {
      waitForCookieConsent(() => {
        setTimeout(showPrompt, 300);
      });
      return;
    }

    setTimeout(showPrompt, 3000);
  }

  init();

  setInterval(() => {
    if (hasConsentGiven() && !isSubscribed() && !isDismissed()) {
      setTimeout(showPrompt, 300);
    }
  }, 1000);

  setTimeout(() => {
    if (hasConsentGiven() && !isSubscribed() && !isDismissed()) {
      showPrompt();
    }
  }, 8000);
})();