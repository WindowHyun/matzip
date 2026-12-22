// 서울 맛집 지도 — 서비스 워커 (앱 셸 캐시, 네트워크 우선)
// ★ 배포할 때마다 CACHE 이름과 index.html의 ?v= 값을 함께 올릴 것
//   (GitHub Pages는 max-age=600이라, 버전 없이는 새 HTML에 옛 CSS/JS가 섞여 화면이 깨질 수 있음)
const CACHE = 'matzip-v9';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(
    // 브라우저 HTTP 캐시를 건너뛰고(reload) 최신 파일로 캐시
    caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => {
      // 최초 설치(활성 SW 없음)면 즉시 활성화.
      // 업데이트일 때만 대기 → 페이지의 "업데이트" 버튼 승인(SKIP_WAITING) 시 교체
      if (!self.registration.active) return self.skipWaiting();
    })
  );
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 외부(네이버·Firebase·CDN)는 항상 네트워크 — 캐시하지 않음
  if (url.origin !== self.location.origin) return;
  // 같은 오리진: 네트워크 우선, 실패 시 캐시 폴백
  e.respondWith(
    fetch(req, { cache: 'no-cache' })   // 항상 서버에 재검증(변경 없으면 304) → HTML/CSS/JS 버전이 섞이지 않음
      .then(res => {
        // 정상(2xx) 응답만 캐시 — 404/500을 저장해 두면 오프라인 때 멀쩡한 파일 대신 오류 페이지가 나감
        if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
