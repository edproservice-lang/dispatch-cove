const CACHE_NAME = 'dispatch-cove-v1';
const ICON_PATH = '/android-chrome-192x192.png';
const BADGE_PATH = '/android-chrome-192x192.png';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    return;
  }

  const { title, body, url, image } = payload;
  if (!title || !body) return;

  const options = {
    body,
    icon: ICON_PATH,
    badge: BADGE_PATH,
    data: { url: url || '/' },
    image: image || undefined,
    requireInteraction: true,
    silent: false,
    vibrate: [200, 100, 200],
    timestamp: Date.now(),
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = event.notification.data?.url || '/';
  const origin = self.location.origin;

  const absoluteUrl = targetUrl.startsWith('http') ? targetUrl : new URL(targetUrl, origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url === absoluteUrl && 'focus' in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow(absoluteUrl);
    })
  );
});