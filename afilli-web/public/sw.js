const CACHE_NAME = 'afilli-web-shell-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    return;
  }
  const title = typeof payload.title === 'string' ? payload.title.slice(0, 80) : 'Afilli';
  const body = typeof payload.body === 'string' ? payload.body.slice(0, 200) : 'Yeni bir bildirimin var.';
  const suppliedUrl = typeof payload.data?.url === 'string' ? payload.data.url : '/';
  let url = '/';
  try {
    const parsed = new URL(suppliedUrl, self.location.origin);
    if (parsed.origin === self.location.origin && suppliedUrl.startsWith('/') && !suppliedUrl.startsWith('//')) {
      url = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {}
  event.waitUntil(self.registration.showNotification(title, {
    body,
    silent: payload.silent === true,
    tag: typeof payload.tag === 'string' ? payload.tag.slice(0, 120) : 'afilli-notification',
    renotify: false,
    data: { url },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = typeof event.notification.data?.url === 'string' ? event.notification.data.url : '/';
  let safeTarget = '/';
  try {
    const parsed = new URL(target, self.location.origin);
    if (parsed.origin === self.location.origin && target.startsWith('/') && !target.startsWith('//')) {
      safeTarget = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {}
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const matching = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (matching) {
      return matching.navigate(safeTarget).then((navigated) => (navigated || matching).focus());
    }
    return self.clients.openWindow(safeTarget);
  }));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/@vite') ||
    url.pathname.includes('/@react-refresh') ||
    url.pathname.includes('/node_modules/')
  ) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match(req)),
    );
  }
});
