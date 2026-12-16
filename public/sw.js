self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', function (event) {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (e) { payload = {}; } }
  } catch {
    return;
  }
  const title = payload.title || 'Dispatch Cove';
  const body = payload.body || '';
  const icon = payload.icon || '/android-chrome-192x192.png';
  const badge = payload.badge || '/android-chrome-192x192.png';
  const url = payload.url || '/';

  const options = {
    body: body,
    icon: icon,
    badge: badge,
    image: payload.image || undefined,
    vibrate: [200, 100, 200],
    tag: 'dispatch-cove',
    data: { url: url },
    actions: [{ action: 'open', title: 'Read the guide' }],
    renotify: true,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(clients.openWindow(url));
});
