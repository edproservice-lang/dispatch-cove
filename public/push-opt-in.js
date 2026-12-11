(function() {
  if (!('serviceWorker' in navigator) || !('PushManager' in navigator) || !('Notification' in window)) return;

  const SUB_KEY = 'push_subscribed';
  const DISMISSED_KEY = 'push_dismissed_at';
  const VIEW_COUNT_KEY = 'push_view_count';
  const SITE = 'dispatch';
  const WORKER_URL = 'https://push-worker.contatoeterndigital.workers.dev';
  const VAPID_URL = `${WORKER_URL}/vapid-public-key`;
  const SUBMIT_URL = `${WORKER_URL}/subscribe`;

  let consentGiven = false;

  function hasConsentGiven() {
    try { return localStorage.getItem('cookie_consent') !== null; } catch { return false; }
  }

  function isDismissed() {
    try { return localStorage.getItem(DISMISSED_KEY) !== null; } catch { return false; }
  }

  function markDismissed() {
    try { localStorage.setItem(DISMISSED_KEY, Date.now()); } catch {}
  }

  function markSubscribed() {
    try { localStorage.setItem(SUB_KEY, '1'); } catch {}
  }

  function isSubscribed() {
    try { return localStorage.getItem(SUB_KEY) === '1'; } catch { return false; }
  }

  function incrementViews() {
    try {
      let count = Number(localStorage.getItem(VIEW_COUNT_KEY) || 0);
      count++;
      localStorage.setItem(VIEW_COUNT_KEY, count);
    } catch {}
  }

  function hasSeenEnoughViews() {
    return (localStorage.getItem(VIEW_COUNT_KEY) || 0) >= 2;
  }

  function rememberDismissed14d() {
    markDismissed();
  }

  async function loadVapidKey() {
    try {
      const r = await fetch(VAPID_URL);
      if (!r.ok) throw new Error('vapid key fetch failed');
      return await r.text();
    } catch { return null; }
  }

  function showPrompt() {
    if (isSubscribed() || isDismissed()) return;

    const now = Date.now();
    const dismissedAt = Number(localStorage.getItem(DISMISSED_KEY) || 0);
    if (dismissedAt && now - dismissedAt < 14 * 24 * 60 * 60 * 1000) return;

    if (!hasConsentGiven()) return;

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Push notifications');
    modal.style.cssText = `
      position: fixed; right: 1rem; top: 1rem; z-index: 9999;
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
        <button class="btn" id="push-decline" style="flex: 1;">Dismiss</button>
        <button class="btn" id="push-subscribe" style="flex: 1;">Subscribe</button>
      </div>
    `;

    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target.id === 'push-decline') {
        document.body.removeChild(modal);
        rememberDismissed14d();
      } else if (e.target.id === 'push-subscribe') {
        subscribeUser();
        document.body.removeChild(modal);
        markSubscribed();
      }
    });

    window.addEventListener('click', (e) => {
      if (e.target === modal) {
        document.body.removeChild(modal);
        rememberDismissed14d();
      }
    });
  }

  async function subscribeUser() {
    const key = await loadVapidKey();
    if (!key) return;

    navigator.serviceWorker.ready.then(async (reg) => {
      try {
        const subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key
        });
        const resp = await fetch(SUBMIT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ site: SITE, subscription })
        });
        if (!resp.ok) {
          const txt = await resp.text();
          console.error('Subscribe failed:', resp.status, txt);
        }
      } catch (err) {
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          markDismissed();
        } else {
          console.error('Subscribe error:', err);
        }
      }
    });
  }

  function init() {
    incrementViews();

    if (isDismissed() || isSubscribed()) return;
    if (!hasConsentGiven()) return;
    if (!hasSeenEnoughViews()) return;

    fetch(VAPID_URL).then(r => r.text()).then((key) => {
      window.__vapidKey = key;
      showPrompt();
    });
  }

  init();

  window.addEventListener('scroll', (e) => {
    const doc = document.documentElement;
    const st = doc.scrollTop || document.body.scrollTop;
    const ch = doc.clientHeight || document.body.clientHeight;
    const sh = doc.scrollHeight || document.body.scrollHeight;
    if (sh > ch) {
      const pct = Math.round((st / (sh - ch)) * 100);
      if (pct >= 50) {
        showPrompt();
      }
    }
  }, { passive: true });

  window.addEventListener('focus', () => {
    if (!isDismissed() && !isSubscribed() && hasConsentGiven() && !hasSeenEnoughViews()) {
      showPrompt();
    }
  });
})();