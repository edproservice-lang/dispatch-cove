(function() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;

  const SUB_KEY = 'push_subscribed';
  const DISMISSED_KEY = 'push_dismissed_at';
  const SITE = 'dispatch';
  const WORKER_URL = 'https://push-worker.contatoeterndigital.workers.dev';
  const VAPID_URL = `${WORKER_URL}/vapid-public-key`;
  const SUBMIT_URL = `${WORKER_URL}/subscribe`;

  function isDismissed() {
    try {
      const dismissedAt = Number(localStorage.getItem(DISMISSED_KEY) || 0);
      if (!dismissedAt) return false;
      return (Date.now() - dismissedAt) < (14 * 24 * 60 * 60 * 1000);
    } catch { return false; }
  }

  function isSubscribed() {
    try { return localStorage.getItem(SUB_KEY) === '1'; } catch { return false; }
  }

  function markDismissed() {
    try { localStorage.setItem(DISMISSED_KEY, String(Date.now())); } catch {}
  }

  function markSubscribed() {
    try { localStorage.setItem(SUB_KEY, '1'); } catch {}
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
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

  function updateCardPosition(card) {
    const banner = document.querySelector('.cookie-banner');
    if (!banner || banner.hasAttribute('hidden') || banner.style.display === 'none') {
      card.style.bottom = '20px';
      card.style.right = '20px';
      return;
    }
    const bannerRect = banner.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    // On mobile, the banner might be at the bottom.
    if (bannerRect.top < viewportHeight && bannerRect.bottom > 0) {
       // Banner is visible. If it's at the bottom:
       const bannerHeight = bannerRect.height;
       card.style.bottom = (bannerHeight + 20) + 'px';
    } else {
      card.style.bottom = '20px';
    }
    card.style.right = '20px';
  }

  function createCard() {
    if (document.getElementById('push-optin-card')) return null;

    const card = document.createElement('div');
    card.id = 'push-optin-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'false');
    card.setAttribute('aria-label', 'Push notifications');
    card.style.cssText = `
      position: fixed; bottom: 20px; right: 20px; z-index: 99999;
      background: #111827; color: #ffffff;
      border-radius: 8px; padding: 16px 20px; width: calc(100% - 40px); max-width: 320px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.3);
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 14px; line-height: 1.5;
      animation: push-optin-fade-in 0.3s ease-out;
    `;
    
    const styleSheet = document.createElement("style");
    styleSheet.innerText = `
      @keyframes push-optin-fade-in {
        from { opacity: 0; transform: translateY(10px); }
        to { opacity: 1; transform: translateY(0); }
      }
    `;
    document.head.appendChild(styleSheet);

    card.innerHTML = `
      <p style="margin: 0 0 12px;">Stay updated with new guides. Subscribe to push notifications?</p>
      <div style="display: flex; gap: 8px; justify-content: flex-end;">
        <button id="push-optin-decline" style="
          background: transparent; color: #ffffff; border: 1px solid #4b5563;
          border-radius: 6px; padding: 8px 16px; font-size: 14px; cursor: pointer;
        ">Not now</button>
        <button id="push-optin-enable" style="
          background: #22c55e; color: #ffffff; border: none;
          border-radius: 6px; padding: 8px 16px; font-size: 14px; font-weight: 600; cursor: pointer;
        ">Enable Notifications</button>
      </div>
    `;

    const enableBtn = card.querySelector('#push-optin-enable');
    const declineBtn = card.querySelector('#push-optin-decline');

    enableBtn.addEventListener('click', async () => {
      enableBtn.disabled = true;
      enableBtn.textContent = 'Enabling...';
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          markDismissed();
          card.remove();
          return;
        }
        const reg = await navigator.serviceWorker.ready;
        const key = await loadVapidKey();
        if (!key) throw new Error('VAPID key not available');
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
        card.remove();
      } catch (err) {
        console.error('Subscribe error:', err);
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          markDismissed();
        }
        card.remove();
      }
    });

    declineBtn.addEventListener('click', () => {
      markDismissed();
      card.remove();
    });

    document.body.appendChild(card);
    updateCardPosition(card);

    const banner = document.querySelector('.cookie-banner');
    if (banner) {
      const observer = new MutationObserver(() => updateCardPosition(card));
      observer.observe(banner, { attributes: true, attributeFilter: ['hidden', 'style'] });
    }

    return card;
  }

  function shouldShow() {
    if (isSubscribed()) return false;
    if (isDismissed()) return false;
    if (Notification.permission !== 'default') return false;
    return true;
  }

  async function init() {
    if (!shouldShow()) return;

    await new Promise(r => setTimeout(r, 2500));
    if (!shouldShow()) return;
    createCard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
