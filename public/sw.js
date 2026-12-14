self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', function (event) {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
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
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url === url && 'focus' in client) return client.focus();
      }
      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin && 'navigate' in client) {
          return client.navigate(url).then((c) => (c && 'focus' in c ? c.focus() : undefined));
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
