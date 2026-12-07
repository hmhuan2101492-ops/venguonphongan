const CACHE_NAME = 've-nguon-pwa-v16';
const ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/logo.png',
  '/icon-192.png'
];

// Cài đặt Service Worker và lưu bộ nhớ đệm các tệp giao diện cơ bản
self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(ASSETS).catch(() => {});
    })
  );
});

// Kích hoạt và dọn dẹp các phiên bản bộ nhớ đệm cũ
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// Chiến lược Network-First: luôn ưu tiên dữ liệu trực tiếp từ máy chủ cho API và trang chủ
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Không lưu cache các yêu cầu API hoặc kiểm tra phiên bản
  if (url.pathname.startsWith('/api/') || url.pathname === '/version' || event.request.method !== 'GET') {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});