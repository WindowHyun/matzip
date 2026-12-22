import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 저장소 루트 (tests/의 상위)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'application/javascript', '.mjs':'application/javascript',
  '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml', '.json':'application/json', '.png':'image/png' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

const PLACES = [
  { id:'d1', cat:'noodle', name:'후암 쌀국수', menu:'쌀국수 9,500원', comment:'맛있음', lat:37.5485, lng:126.9759, tags:['solo'], added_by:'기본', created_at:'2026-01-01' },
  { id:'x1', cat:'rice', name:'<img src=x onerror="window.__xss=1">', menu:'<b>menu</b>', comment:'<svg onload="window.__xss=2">', lat:37.5400, lng:126.9800, tags:[], added_by:'<i>n</i>', created_at:'2026-01-02' }
];
// 평균은 클라이언트가 ratings 문서에서 계산 → d1: 4점·5점 두 건 = 평균 4.5 / 2명
const RATINGS = [
  { id:'d1_other1', place_id:'d1', user_id:'other1', score:4 },
  { id:'d1_other2', place_id:'d1', user_id:'other2', score:5 }
];

// Firebase SDK(CDN) 모킹 — app/auth/firestore 세 모듈
const MOCK_FB_APP = `export function initializeApp(){ return {}; }`;
const MOCK_FB_AUTH = `
export function getAuth(){ return { currentUser:null, authStateReady: () => Promise.resolve() }; }
export function signInAnonymously(a){ a.currentUser = { uid:'u-test' }; return Promise.resolve({ user:{ uid:'u-test' } }); }
`;
const MOCK_FB_FIRESTORE = `
const DATA = { places: ${JSON.stringify(PLACES)}, ratings: ${JSON.stringify(RATINGS)} };
window.__fbWrites = [];
export function getFirestore(){ return {}; }
export function collection(db, name){ return { __col:name }; }
export function doc(db, col, id){ return { __col:col, id }; }
export function query(c){ return c; }
export function orderBy(){ return {}; }
export function getDocs(c){
  const docs = (DATA[c.__col] || []).map(({ id, ...rest }) => ({ id, data: () => rest }));
  return Promise.resolve({ docs, forEach: f => docs.forEach(f) });
}
const FAIL = () => Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code:'permission-denied' }));
export function setDoc(ref, data){ if (window.__fbFail) return FAIL(); window.__fbWrites.push({ op:'set', col:ref.__col, id:ref.id, data }); return Promise.resolve(); }
export function updateDoc(ref, data){ if (window.__fbFail) return FAIL(); window.__fbWrites.push({ op:'update', col:ref.__col, id:ref.id, data }); return Promise.resolve(); }
export function deleteDoc(ref){ window.__fbWrites.push({ op:'delete', col:ref.__col, id:ref.id }); return Promise.resolve(); }
export function onSnapshot(){ return () => {}; }
`;

const NAVER_STUB = () => {
  window.naver = {
    maps: {
      Map: function(){ this.getCenter=()=>new window.naver.maps.LatLng(37.55,126.97); this.panTo=()=>{}; this.setOptions=()=>{}; this.setZoom=()=>{}; this.setCenter=()=>{}; this.setMapTypeId=()=>{}; this.getProjection=()=>null; },
      Marker: function(opts){ this._opts=opts||{}; this._pos=this._opts.position; this._el=document.createElement('div');
        this.setMap=()=>{}; this.setVisible=()=>{}; this.setPosition=p=>{this._pos=p;}; this.setIcon=()=>{}; this.setTitle=()=>{};
        this.setDraggable=()=>{}; this.setCursor=()=>{}; this.getElement=()=>this._el; this.getPosition=()=>this._pos; },
      InfoWindow: function(opts){ this._opts=opts||{}; this.open=()=>{}; this.close=()=>{}; this.setContent=c=>{this._opts.content=c;}; this.getElement=()=>null; },
      Event: { addListener: ()=>({}) },
      LatLng: function(lat,lng){ this._lat=lat; this._lng=lng; this.lat=()=>this._lat; this.lng=()=>this._lng; },
      Point: function(x,y){ this.x=x; this.y=y; },
      Size: function(w,h){ this.w=w; this.h=h; },
      MapTypeId: { NORMAL:'normal', HYBRID:'hybrid' }
    }
  };
};

const results = [];
const ok = (n, c, extra='') => { results.push([c, n + (extra?` — ${extra}`:'')]); };

await new Promise(r => server.listen(0, r));
const PORT = server.address().port;
const BASE = `http://localhost:${PORT}`;

const browser = await chromium.launch();
const ctx = await browser.newContext({
  acceptDownloads: true,
  geolocation: { latitude: 37.5500, longitude: 126.9760 },
  permissions: ['geolocation']
});
const page = await ctx.newPage();

const pageErrors = [];
page.on('pageerror', e => pageErrors.push(String(e)));

await page.addInitScript(NAVER_STUB);
await page.addInitScript(() => { try { localStorage.setItem('matzip_nickname', 'tester'); } catch(e){} });

await page.route('**/*', route => {
  const url = route.request().url();
  const H = { 'Access-Control-Allow-Origin':'*' };
  if (url.startsWith(BASE)) return route.continue();
  const JS = { ...H, 'content-type':'application/javascript' };
  if (url.includes('firebase-app.js'))       return route.fulfill({ status:200, headers:JS, body: MOCK_FB_APP });
  if (url.includes('firebase-auth.js'))      return route.fulfill({ status:200, headers:JS, body: MOCK_FB_AUTH });
  if (url.includes('firebase-firestore.js')) return route.fulfill({ status:200, headers:JS, body: MOCK_FB_FIRESTORE });
  if (url.includes('oapi.map.naver.com') || url.includes('jsdelivr') || url.includes('cloudflare'))
    return route.fulfill({ status:200, headers:{...H,'content-type':'application/javascript'}, body: '' });
  if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com'))
    return route.fulfill({ status:200, headers:{...H,'content-type':'text/css'}, body: '' });
  return route.fulfill({ status:200, headers:H, body: '' });
});

await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelectorAll('#list .list-item').length >= 2, { timeout: 8000 });

// A. 기본 렌더 + XSS
const count0 = await page.locator('#list .list-item').count();
ok('초기 목록 렌더(2곳)', count0 === 2, `count=${count0}`);
const xss = await page.evaluate(() => window.__xss);
ok('저장형 XSS 차단(onerror/onload 미실행)', xss === undefined, `__xss=${xss}`);
const nameHtml = await page.evaluate(() => {
  const it = [...document.querySelectorAll('.item-name')].find(e => e.textContent.includes('<img'));
  return it ? it.innerHTML : '';
});
ok('악성 매장명이 텍스트로 이스케이프됨', nameHtml.includes('&lt;img') && !nameHtml.includes('<img'), nameHtml.slice(0,40));

// B. 검색 (디바운스 + 코멘트/태그 확장)
async function visibleAfterSearch(q) {
  await page.fill('#search-input', q);
  await page.waitForTimeout(260);
  return page.evaluate(() => [...document.querySelectorAll('#list .list-item')].filter(e => e.style.display !== 'none').length);
}
ok('검색: 매장명', (await visibleAfterSearch('후암')) === 1);
ok('검색: 코멘트 포함', (await visibleAfterSearch('맛있')) === 1);
ok('검색: 태그 라벨 포함', (await visibleAfterSearch('혼밥')) === 1);
await page.fill('#search-input', '');
await page.waitForTimeout(220);

// C. 추천 룰렛 (태그 셀렉트 + 다시 돌리기)
await page.click('.rec-btn');
const tagOpts = await page.locator('#rec-tag option').count();
ok('룰렛 태그 조건 셀렉트(7개 옵션)', tagOpts === 7, `options=${tagOpts}`);
await page.click('.rec-cat[data-cat="all"]');
await page.waitForFunction(() => !document.getElementById('rec-goto-btn').disabled, null, { timeout: 7000 });
const reveal = await page.locator('#rec-result .rec-card-reveal').count();
const respin = await page.evaluate(() => [...document.querySelectorAll('#rec-result button')].some(b => b.textContent.includes('다시 돌리기')));
const confettiN = await page.locator('#rec-result .confetti').count();
ok('룰렛 결과 카드 + 다시 돌리기 버튼', reveal === 1 && respin);
ok('당첨 컨페티 연출', confettiN > 0, `confetti=${confettiN}`);
await page.click('#rec-overlay .modal-actions .btn-cancel');

// D. 설정 메뉴 + 다크모드
await page.click('#settings-btn');
const menuOpen = await page.evaluate(() => document.getElementById('menu-pop').classList.contains('open'));
ok('설정(⚙️) 메뉴 열림', menuOpen);
await page.click('#theme-btn');
const themed = await page.evaluate(() => ({
  attr: document.documentElement.getAttribute('data-theme'),
  ls: localStorage.getItem('matzip_theme')
}));
ok('다크모드 토글 + 저장', themed.attr === 'dark' && themed.ls === 'dark', JSON.stringify(themed));
await page.click('#theme-btn');
await page.evaluate(() => window.toggleMenu(false));

// D-1. 로딩 오버레이 숨김
ok('로딩 오버레이: 로드 후 숨김', await page.evaluate(() => document.getElementById('loading').style.display === 'none'));

// D-2. 빈 결과 안내 + 필터 초기화
await page.fill('#search-input', 'zzz없는검색어');
await page.waitForTimeout(260);
const emptyShown = await page.evaluate(() => document.getElementById('empty-state').style.display !== 'none');
await page.click('#empty-state button');
await page.waitForTimeout(80);
const emptyHidden = await page.evaluate(() => document.getElementById('empty-state').style.display === 'none');
const restored = await page.evaluate(() => [...document.querySelectorAll('#list .list-item')].filter(e => e.style.display !== 'none').length);
ok('빈 결과 안내 + 필터 초기화', emptyShown && emptyHidden && restored === 2, `restored=${restored}`);

// D-3. 추가 모달 2단계
await page.click('.add-btn');
const s2hidden = await page.evaluate(() => document.getElementById('add-step2').style.display === 'none');
await page.fill('#f-name', '테스트집');
await page.click('#add-step1 .btn-submit');
const s2shown = await page.evaluate(() => document.getElementById('add-step2').style.display !== 'none');
await page.click('#add-step2 .btn-cancel');
const backTo1 = await page.evaluate(() => document.getElementById('add-step1').style.display !== 'none');
await page.evaluate(() => window.closeAddModal());
ok('추가 모달 2단계 전환(다음/이전)', s2hidden && s2shown && backTo1);

// E. 실시간 증분 업데이트
const firstHandle = await page.evaluateHandle(() => document.querySelector('#list .list-item'));
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'INSERT', new:{ id:'rt1', cat:'rice', name:'실시간추가집', menu:'테스트', comment:'', lat:37.55, lng:126.97, tags:[], added_by:'t' } }));
await page.waitForTimeout(60);
const countIns = await page.locator('#list .list-item').count();
const stillConnected = await page.evaluate(h => h.isConnected, firstHandle);
ok('INSERT 증분 추가', countIns === 3, `count=${countIns}`);
ok('증분 갱신(기존 노드 보존)', stillConnected === true);
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'UPDATE', new:{ id:'rt1', cat:'rice', name:'이름수정됨', menu:'테스트', comment:'', lat:37.55, lng:126.97, tags:[], added_by:'t' } }));
await page.waitForTimeout(40);
const updated = await page.evaluate(() => [...document.querySelectorAll('.item-name')].some(e => e.textContent === '이름수정됨'));
ok('UPDATE 증분 반영', updated);
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'DELETE', old:{ id:'rt1' } }));
await page.waitForTimeout(40);
ok('DELETE 증분 제거', (await page.locator('#list .list-item').count()) === 2);

// F. 열린 인포윈도우가 실시간 갱신에도 유지 (버그 수정 검증)
await page.evaluate(() => window.openInfo('d1'));
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'INSERT', new:{ id:'rt2', cat:'etc', name:'유지테스트', menu:'', comment:'', lat:37.56, lng:126.98, tags:[], added_by:'t' } }));
await page.waitForTimeout(60);
const keptOpen = await page.evaluate(() => window.__matzip.openPlaceId);
ok('실시간 INSERT에도 열린 인포윈도우 유지', keptOpen === 'd1', `openPlaceId=${keptOpen}`);
ok('선택 마커 강조 상태', (await page.evaluate(() => window.__matzip.activeMarkerId)) === 'd1');
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'DELETE', old:{ id:'rt2' } }));
await page.waitForTimeout(40);

// G. 악성 id 주입 방어 (onclick 문자열 제거 + id 이스케이프)
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'INSERT', new:{ id:`ev"il'<x>`, cat:'etc', name:'아이디공격', menu:'', comment:'', lat:37.57, lng:126.99, tags:[], added_by:'t' } }));
await page.waitForTimeout(60);
const evilHtml = await page.evaluate(() => {
  const p = window.__matzip.places.find(x => x.name === '아이디공격');
  return window.__matzip.buildIwContent(p);
});
ok('악성 id가 속성에서 이스케이프됨(onclick 미사용)',
  evilHtml.includes('data-id="ev&quot;il&#39;&lt;x&gt;"') && !evilHtml.includes('onclick="setRating'),
  evilHtml.match(/data-id="[^"]*"/)?.[0]);
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType:'DELETE', old:{ id:`ev"il'<x>` } }));
await page.waitForTimeout(40);

// H. 이벤트 위임 (별점) + 찜
await page.evaluate(() => {
  const p = window.__matzip.places.find(x => x.id === 'd1');
  const div = document.createElement('div'); div.id = 'iw-test';
  div.innerHTML = window.__matzip.buildIwContent(p);
  document.body.appendChild(div);
});
await page.click('#iw-test [data-action="fav"]');
await page.waitForTimeout(60);
const favState = await page.evaluate(() => ({
  favs: window.__matzip.favs,
  badge: !!document.querySelector('#list .list-item[data-id="d1"] .item-fav'),
  ls: localStorage.getItem('matzip_favs')
}));
ok('찜 토글(저장+목록 뱃지)', favState.favs.includes('d1') && favState.badge, JSON.stringify(favState));
await page.click('#iw-test .star[data-n="4"]');
await page.waitForTimeout(120);
const starsOn = await page.evaluate(() => document.querySelectorAll('#iw-test #stars-d1 .star.on').length);
ok('이벤트 위임 별점 클릭(4점)', starsOn === 4, `on=${starsOn}`);

// Firebase: 별점 문서 저장(placeId_uid) + 클라이언트 평균 계산
const rateW = await page.evaluate(() => window.__fbWrites.filter(w => w.col === 'ratings'));
ok('별점 → ratings/{placeId_uid} 문서 저장', rateW.length === 1 && rateW[0].id === 'd1_u-test' && rateW[0].data.score === 4 && rateW[0].data.user_id === 'u-test', JSON.stringify(rateW[0]));
const sumAfter = await page.evaluate(() => window.__matzip.summaries['d1']);
ok('평균 클라이언트 계산 (4+5+4)/3, 3명', sumAfter && sumAfter.count === 3 && Math.abs(sumAfter.average - 13/3) < 1e-9, JSON.stringify(sumAfter));
// 실시간: 다른 사용자의 별점 변경이 평균에 증분 반영
await page.evaluate(() => window.__matzip.onRatingsChange({ eventType:'UPDATE', new:{ id:'d1_other1', place_id:'d1', user_id:'other1', score:1 }, old:{ id:'d1_other1', place_id:'d1', user_id:'other1' } }));
const sumRt = await page.evaluate(() => window.__matzip.summaries['d1']);
ok('실시간 별점 변경 반영 (1+5+4)/3', sumRt && sumRt.count === 3 && Math.abs(sumRt.average - 10/3) < 1e-9, JSON.stringify(sumRt));
await page.evaluate(() => window.__matzip.onRatingsChange({ eventType:'DELETE', new:null, old:{ id:'d1_other1', place_id:'d1', user_id:'other1' } }));
const sumDel = await page.evaluate(() => window.__matzip.summaries['d1']);
ok('실시간 별점 삭제 반영 (5+4)/2', sumDel && sumDel.count === 2 && Math.abs(sumDel.average - 4.5) < 1e-9, JSON.stringify(sumDel));

// IW 더보기(⋯) 토글
const moreHiddenBefore = await page.evaluate(() => document.querySelector('#iw-test .iw-more').style.display === 'none');
await page.click('#iw-test [data-action="more"]');
const moreShown = await page.evaluate(() => document.querySelector('#iw-test .iw-more').style.display === 'flex');
ok('IW 더보기(⋯)로 수정/삭제 노출', moreHiddenBefore && moreShown);
await page.evaluate(() => document.getElementById('iw-test').remove());

// 찜 필터 (필터바 칩)
await page.click('.tag-chip.fav');
const favVisible = await page.evaluate(() => [...document.querySelectorAll('#list .list-item')].filter(e => e.style.display !== 'none').length);
ok('찜만 보기 필터(필터바 칩)', favVisible === 1, `visible=${favVisible}`);
await page.click('.tag-chip.fav');

// I. 정렬 셀렉트 (가까운 순 = 위치 재조회)
await page.selectOption('#sort-select', 'dist');
await page.waitForFunction(() => document.querySelectorAll('#list .item-dist').length >= 2, null, { timeout: 6000 });
const firstId = await page.evaluate(() => document.querySelector('#list .list-item')?.dataset.id);
ok('가까운 순 정렬 + 거리 표시', firstId === 'd1', `first=${firstId}`);
await page.selectOption('#sort-select', 'rating');
await page.waitForTimeout(60);
const firstByRating = await page.evaluate(() => document.querySelector('#list .list-item')?.dataset.id);
ok('별점순 정렬', firstByRating === 'd1', `first=${firstByRating}`);
await page.selectOption('#sort-select', 'default');
await page.waitForTimeout(60);

// J. 삭제 커스텀 모달 (매장명 일치해야 삭제 버튼 활성)
await page.evaluate(() => window.deletePlace('x1'));
const delOpen = await page.evaluate(() => document.getElementById('del-overlay').classList.contains('open'));
await page.fill('#del-input', '틀린이름');
await page.waitForTimeout(50);
const delDisabled = await page.evaluate(() => document.getElementById('del-confirm').disabled);
await page.click('#del-overlay .btn-cancel');
ok('삭제 모달 가드(이름 불일치 시 비활성)', delOpen && delDisabled && (await page.locator('#list .list-item').count()) === 2);

// K. PWA
const manifestOk = await page.evaluate(async () => {
  const link = document.querySelector('link[rel="manifest"]');
  if (!link) return false;
  const r = await fetch(link.href);
  const j = await r.json();
  return r.ok && j.name && j.icons.length === 2;
});
ok('PWA manifest (SVG+PNG 아이콘)', manifestOk);

// 접근성/모바일: viewport 확대 제한 금지 + 지도 touch-action
const vpInfo = await page.evaluate(() => ({
  content: document.querySelector('meta[name="viewport"]').content,
  mapTouch: getComputedStyle(document.getElementById('map')).touchAction
}));
ok('viewport 확대 허용 + #map touch-action:none', !/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/.test(vpInfo.content) && vpInfo.mapTouch === 'none', JSON.stringify(vpInfo));
const pngOk = await page.evaluate(async () => (await fetch('icon-180.png')).ok);
ok('iOS용 icon-180.png 제공', pngOk);
await page.waitForTimeout(400);
const swReg = await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()));
ok('서비스워커 등록', swReg);

// L. 딥링크 (?place=d1) — 새 로드
await page.goto(`${BASE}/index.html?place=d1`, { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelectorAll('#list .list-item').length >= 2, { timeout: 8000 });
await page.waitForTimeout(600);
const deepOpen = await page.evaluate(() => window.__matzip.openPlaceId);
ok('공유 딥링크로 인포윈도우 자동 열림', deepOpen === 'd1', `openPlaceId=${deepOpen}`);

// M. 모바일 바텀시트 + 자동 접기
await page.setViewportSize({ width: 390, height: 800 });
await page.waitForTimeout(150);
const mobile = await page.evaluate(() => {
  const sb = document.getElementById('sidebar');
  const cs = getComputedStyle(sb);
  return { display: cs.display, pos: cs.position, handle: getComputedStyle(document.querySelector('.sheet-handle')).display };
});
ok('모바일 사이드바=바텀시트', mobile.display !== 'none' && mobile.pos === 'absolute', JSON.stringify(mobile));
await page.click('.sheet-handle');
ok('바텀시트 펼치기 토글', await page.evaluate(() => document.getElementById('sidebar').classList.contains('expanded')));
await page.evaluate(() => window.openInfo('x1'));
await page.waitForTimeout(500);   // 고스트 클릭 방지용 250ms 지연 후 접힘
const collapsed = await page.evaluate(() => !document.getElementById('sidebar').classList.contains('expanded'));
const stillOpen = await page.evaluate(() => window.__matzip.openPlaceId);
ok('인포윈도우 열면 시트 자동 접기(지연) + 팝업 유지', collapsed && stillOpen === 'x1', `open=${stillOpen}`);

// 모바일 검색 시 시트 반열림
await page.evaluate(() => document.getElementById('sidebar').classList.remove('expanded', 'half'));
await page.fill('#search-input', '후암');
const halfOpened = await page.evaluate(() => document.getElementById('sidebar').classList.contains('half'));
ok('모바일 검색 시 시트 반열림', halfOpened);
await page.fill('#search-input', '');
await page.waitForTimeout(200);

// N. 접근성 스팟체크
const a11y = await page.evaluate(() => ({
  theme: !!document.getElementById('theme-btn')?.getAttribute('aria-label'),
  search: !!document.getElementById('search-input')?.getAttribute('aria-label'),
  star: window.__matzip.buildIwContent(window.__matzip.places[0]).includes('role="button"')
}));
ok('접근성(aria-label/키보드 별점)', a11y.theme && a11y.search && a11y.star, JSON.stringify(a11y));

// O-0. 인포윈도우 요소 직접 바인딩 (네이버 지도 전파 차단 대응) — 정확히 1회만 실행돼야 함
const directBind = await page.evaluate(() => {
  const p = window.__matzip.places.find(x => x.id === 'x1');
  const el = window.__matzip.buildIwElement(p);
  // 전파가 차단된 환경 시뮬레이션: 부모에서 stopPropagation
  const wrap = document.createElement('div');
  wrap.id = 'iw-direct';
  wrap.addEventListener('click', e => e.stopPropagation());  // naver 지도처럼 document 도달 차단
  wrap.appendChild(el);
  document.body.appendChild(wrap);
  el.querySelector('[data-action="fav"]').click();
  const after = window.__matzip.favs.includes('x1');   // 2번 실행되면 토글 2회 → false
  wrap.remove();
  return after;
});
ok('IW 직접 바인딩: 전파 차단 환경에서도 동작 + 중복 실행 없음', directBind === true);

// O. 업데이트 알림 배너
const updateFlow = await page.evaluate(() => {
  let sent = null;
  window.__matzip.showUpdateBanner({ postMessage: m => { sent = m; } });
  const shown = document.getElementById('update-banner').classList.contains('show');
  window.applyUpdate();
  const hidden = !document.getElementById('update-banner').classList.contains('show');
  return { shown, hidden, sent };
});
ok('업데이트 배너 표시→승인→SKIP_WAITING 전송',
  updateFlow.shown && updateFlow.hidden && updateFlow.sent?.type === 'SKIP_WAITING',
  JSON.stringify(updateFlow.sent));
const swSrc = await page.evaluate(async () => (await (await fetch('sw.js')).text()));
// 캐시 일관성: 새 HTML이 옛 CSS/JS와 섞여 화면이 깨지는 것 방지 (GitHub Pages max-age=600 대응)
const htmlSrc = await page.evaluate(async () => (await (await fetch('index.html')).text()));
const cssV = htmlSrc.match(/href="styles\.css\?v=(\d+)"/)?.[1], jsV = htmlSrc.match(/src="app\.js\?v=(\d+)"/)?.[1];
const cacheV = swSrc.match(/const CACHE = 'matzip-v(\d+)'/)?.[1];
ok('캐시 일관성: CSS·JS에 ?v= 버전, sw.js CACHE 버전과 일치', !!cssV && cssV === jsV && cssV === cacheV, `css=${cssV} js=${jsV} sw=${cacheV}`);
ok('캐시 일관성: sw.js가 항상 서버 재검증(no-cache) + 설치 시 HTTP 캐시 우회(reload)', swSrc.includes("cache: 'no-cache'") && swSrc.includes("cache: 'reload'") && swSrc.includes('ignoreSearch'));
ok('sw.js: 수동 승인 방식(SKIP_WAITING 리스너, 자동 skipWaiting 제거)',
  swSrc.includes("SKIP_WAITING") && swSrc.includes('registration.active'));

// P. 설명 문구 변경
const label = await page.evaluate(() => document.getElementById('count-label').textContent);
ok('설명 문구 "서울 맛집 지도"로 변경', label.startsWith('서울 맛집 지도'), label);

// Q. 고정 위치
const seeded = await page.evaluate(() => window.__matzip.fixedList.map(f => f.name));
ok('고정 위치 기본 시드(OYC·WST)', seeded.length === 2 && seeded.some(n => n.includes('OYC')) && seeded.some(n => n.includes('WST')), JSON.stringify(seeded));

await page.click('#fixed-fab');
const panelOpen = await page.evaluate(() => document.getElementById('fixed-panel').classList.contains('open'));
const rows = await page.locator('#fixed-list .fixed-item').count();
ok('고정 패널 열기 + 목록 렌더', panelOpen && rows === 2, `rows=${rows}`);

// 빠른 이동 (에러 없이 실행)
await page.click('#fixed-list .fixed-jump[data-fid="f-oyc"]');
ok('고정 위치 클릭 → 이동 실행', true);

// 추가 플로우
await page.click('#fixed-fab');   // 다시 열기(이동 시 모바일 아니면 유지되지만 안전하게)
await page.evaluate(() => window.toggleFixedPanel(true));
await page.click('#fixed-add-btn');
await page.fill('#fixed-name', '테스트장소');
await page.click('.fixed-save');
const inPickMode = await page.evaluate(() => document.getElementById('center-cross').classList.contains('show'));
await page.click('#fixed-banner button');   // 저장
const afterAdd = await page.evaluate(() => window.__matzip.fixedList.length);
ok('고정 위치 추가(십자선→저장)', inPickMode && afterAdd === 3, `len=${afterAdd}`);

// 삭제 (2탭 확인)
await page.evaluate(() => window.toggleFixedPanel(true));
const newFid = await page.evaluate(() => window.__matzip.fixedList.find(f => f.name === '테스트장소').id);
const delSel = `#fixed-list .fixed-del[data-fid="${newFid}"]`;
await page.click(delSel);
const armed = await page.$eval(delSel, b => b.dataset.armed === '1');
await page.click(delSel);
await page.waitForTimeout(50);
const afterDel = await page.evaluate(() => window.__matzip.fixedList.length);
ok('고정 위치 삭제(2탭 확인)', armed && afterDel === 2, `len=${afterDel}`);

// 영속성 (localStorage)
const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('matzip_fixed')).length);
ok('고정 위치 localStorage 저장', persisted === 2, `stored=${persisted}`);

// R. 성능/구조 검증
const struct = await page.evaluate(async () => ({
  naverDefer: !!document.querySelector('script[src*="oapi.map.naver.com"][defer]'),
  fontLink: !!document.querySelector('link[href*="fonts.googleapis.com/css2"]'),
  cssOk: (await fetch('styles.css')).ok,
  jsOk: (await fetch('app.js')).ok,
  swHasAssets: (await (await fetch('sw.js')).text()).includes("'./app.js'")
}));
ok('구조 분리(styles.css/app.js) + defer + 폰트 link', Object.values(struct).every(Boolean), JSON.stringify(struct));

const cacheSaved = await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('matzip_cache')||'null'); return !!(c && c.places && c.places.length >= 2); });
ok('places 로컬 캐시(SWR) 저장', cacheSaved);

await page.evaluate(() => { window.__mk = window.__matzip.markerMap['d1'].marker; });
await page.selectOption('#sort-select', 'name');
await page.waitForTimeout(60);
const sameMarker = await page.evaluate(() => window.__matzip.markerMap['d1'].marker === window.__mk);
ok('정렬 변경 시 마커 재사용(재생성 X)', sameMarker === true);
await page.selectOption('#sort-select', 'new');
await page.waitForTimeout(60);
const newFirst = await page.evaluate(() => document.querySelector('#list .list-item')?.dataset.id);
ok('최신 등록순 정렬', newFirst === 'x1', `first=${newFirst}`);
await page.selectOption('#sort-select', 'default');
await page.waitForTimeout(60);

// 데스크톱: 목록이 길어도 페이지(문서)가 늘어나거나 스크롤되지 않아야 함 (핀 클릭 시 화면이 밀리며 CSS 깨지는 회귀 방지)
await page.setViewportSize({ width: 1280, height: 800 });
await page.evaluate(() => { const l = document.getElementById('list'); for (let i = 0; i < 80; i++) { const d = document.createElement('div'); d.className = 'list-item'; d.style.height = '88px'; d.textContent = 'dummy ' + i; l.appendChild(d); } });
await page.evaluate(() => window.openInfo('d1'));
await page.evaluate(() => document.querySelector('#list .list-item:last-child').scrollIntoView({ block: 'nearest' }));
await page.waitForTimeout(150);
const deskScroll = await page.evaluate(() => ({ docH: document.documentElement.scrollHeight, innerH: innerHeight, top: document.documentElement.scrollTop, bodyH: Math.round(document.querySelector('.body').getBoundingClientRect().height) }));
ok('데스크톱: 목록이 길어도 문서가 늘어나거나 스크롤되지 않음 (핀/목록 scrollIntoView)', deskScroll.docH <= deskScroll.innerH && deskScroll.top === 0 && deskScroll.bodyH < deskScroll.innerH, JSON.stringify(deskScroll));
await page.evaluate(() => document.querySelectorAll('#list .list-item').forEach(e => { if (e.textContent.startsWith('dummy')) e.remove(); }));
await page.setViewportSize({ width: 390, height: 800 });

await page.evaluate(() => window.dismissUpdate());   // 혹시 떠 있는 배너 정리
// T. 최근 본 맛집
await page.evaluate(() => window.openInfo('d1'));
await page.waitForTimeout(80);
const recentState = await page.evaluate(() => ({
  shown: document.getElementById('recent-strip').style.display !== 'none',
  first: document.querySelector('#recent-chips .recent-chip')?.dataset.rid
}));
ok('최근 본 맛집 스트립', recentState.shown && recentState.first === 'd1', JSON.stringify(recentState));

// U. 내보내기 / 가져오기
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.evaluate(() => window.exportData())
]);
ok('데이터 내보내기(다운로드)', download.suggestedFilename().startsWith('matzip-backup-'), download.suggestedFilename());
await page.setInputFiles('#import-file', {
  name: 'backup.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({ favs: ['x1'], fixed: [] }))
});
await page.waitForTimeout(150);
const imported = await page.evaluate(() => window.__matzip.favs);
ok('개인 데이터 가져오기(찜 복원)', imported.includes('x1') && !imported.includes('d1'), JSON.stringify(imported));

// V. 위성 토글 + 단축키
await page.evaluate(() => window.toggleMapType());
ok('위성 지도 토글(설정 저장)', (await page.evaluate(() => localStorage.getItem('matzip_maptype'))) === 'sat');
await page.evaluate(() => window.toggleMapType());
await page.keyboard.press('r');
await page.waitForTimeout(100);
const recOpened = await page.evaluate(() => document.getElementById('rec-overlay').classList.contains('open'));
await page.keyboard.press('Escape');
await page.waitForTimeout(60);
const recClosed = await page.evaluate(() => !document.getElementById('rec-overlay').classList.contains('open'));
await page.keyboard.press('/');
const searchFocused = await page.evaluate(() => document.activeElement === document.getElementById('search-input'));
ok("단축키 R(룰렛)/Esc(닫기)/'/'(검색)", recOpened && recClosed && searchFocused, JSON.stringify({recOpened, recClosed, searchFocused}));
await page.evaluate(() => document.activeElement.blur());

// ── UI 폴리시 회귀 방지 (대비·터치영역·라벨·키보드·빈 상태·모바일 레이아웃) ──
const contrastOf = sel => page.evaluate(sel => {
  const el = document.querySelector(sel); if (!el) return 0;
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgba = c => { cx.clearRect(0,0,1,1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0,0,1,1); const d = cx.getImageData(0,0,1,1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r,g,b]) => { const f = v => { v/=255; return v<=.03928 ? v/12.92 : Math.pow((v+.055)/1.055,2.4); }; return .2126*f(r)+.7152*f(g)+.0722*f(b); };
  const fg = rgba(getComputedStyle(el).color);
  let bg = [255,255,255,1];
  for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > .5) { bg = c; break; } }
  const a = lum(fg), b = lum(bg);
  return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}, sel);

await page.evaluate(() => { window.closeAddModal?.(); document.getElementById('sidebar').classList.remove('expanded','half'); });
// 대비 (라이트)
const cLight = { rec: await contrastOf('.rec-btn'), add: await contrastOf('.add-btn'), noodle: await contrastOf('.filter-btn.noodle'), rice: await contrastOf('.filter-btn.rice'), etc: await contrastOf('.filter-btn.etc'), tag: await contrastOf('.item-tag.noodle') };
ok('대비(라이트): 추천/추가 버튼·카테고리 칩·태그 ≥ 4.5:1', Object.values(cLight).every(v => v >= 4.5), JSON.stringify(Object.fromEntries(Object.entries(cLight).map(([k,v]) => [k, +v.toFixed(2)]))));
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
const cDark = { add: await contrastOf('.add-btn'), noodle: await contrastOf('.filter-btn.noodle'), rice: await contrastOf('.filter-btn.rice'), etc: await contrastOf('.filter-btn.etc'), tag: await contrastOf('.item-tag.noodle') };
ok('대비(다크): 추가 버튼·카테고리 칩·태그 ≥ 4.5:1', Object.values(cDark).every(v => v >= 4.5), JSON.stringify(Object.fromEntries(Object.entries(cDark).map(([k,v]) => [k, +v.toFixed(2)]))));
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
const opac = await page.evaluate(() => [...document.querySelectorAll('.filter-btn')].map(b => getComputedStyle(b).opacity));
ok('비활성 카테고리 칩을 흐리게(opacity) 처리하지 않음', opac.every(o => o === '1'), opac.join(','));

// 모바일 터치 영역 44px / 글자 크기 / 헤더 / 검색창 분리
const touch = await page.evaluate(() => Object.fromEntries(['.rec-btn','.add-btn','#settings-btn','.filter-btn.noodle','.tag-chip','#search-input'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [s, Math.round(r.height)]; })));
ok('모바일 주요 컨트롤 높이 ≥ 44px', Object.values(touch).every(h => h >= 44), JSON.stringify(touch));
const fonts = await page.evaluate(() => ({ menu: parseFloat(getComputedStyle(document.querySelector('.item-menu')).fontSize), tag: parseFloat(getComputedStyle(document.querySelector('.item-tag')).fontSize), badge: parseFloat(getComputedStyle(document.querySelector('.item-tagbadge, .item-tag')).fontSize), count: parseFloat(getComputedStyle(document.getElementById('count-label')).fontSize) }));
ok('글자 크기: 메뉴 13px·태그/뱃지/개수 ≥ 12px', fonts.menu >= 13 && fonts.tag >= 12 && fonts.badge >= 12 && fonts.count >= 12, JSON.stringify(fonts));
const head = await page.evaluate(() => { const h = document.querySelector('header h1'); return { h: Math.round(h.getBoundingClientRect().height), clipped: h.scrollWidth > h.clientWidth + 1 }; });
ok('모바일 헤더 제목이 한 줄(꺾임·잘림 없음)', head.h < 30 && !head.clipped, JSON.stringify(head));
const srch = await page.evaluate(() => { const i = document.getElementById('search-input').getBoundingClientRect(), c = document.querySelector('.cat-chips').getBoundingClientRect(); return { w: Math.round(i.width), vw: innerWidth, above: i.bottom <= c.top + 1 }; });
ok('모바일 검색창이 칩 줄과 분리되어 전체 폭', srch.w >= srch.vw - 40 && srch.above, JSON.stringify(srch));

// 라벨 연결
await page.evaluate(() => window.openAddModal());
const labels = await page.evaluate(() => ({
  inputs: ['f-name','f-cat','f-menu','f-nick','del-input'].map(id => [id, document.getElementById(id).labels.length > 0]),
  comment: [...document.querySelectorAll('.comment-line-input')].every(i => !!i.getAttribute('aria-label')),
  groups: ['f-tags','f-comment-lines'].every(id => !!document.getElementById(id).getAttribute('aria-labelledby'))
}));
ok('폼 입력창에 라벨 연결(매장명·카테고리·메뉴·닉네임·삭제확인·코멘트·태그)', labels.inputs.every(([, v]) => v) && labels.comment && labels.groups, JSON.stringify(labels));
await page.evaluate(() => window.closeAddModal());

// 키보드: 목록 항목 + 시트 손잡이
const li = await page.evaluate(() => { const e = document.querySelector('#list .list-item'); return { tab: e.tabIndex, role: e.getAttribute('role') }; });
await page.evaluate(() => document.querySelector('#list .list-item[data-id="x1"]').focus());
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
const kopen = await page.evaluate(() => window.__matzip.openPlaceId);
ok('목록 항목 키보드 접근(tabindex/role + Enter로 열기)', li.tab === 0 && li.role === 'button' && kopen === 'x1', `${JSON.stringify(li)} open=${kopen}`);
const hdl = await page.evaluate(() => { const h = document.getElementById('sheet-handle'); const sb = document.getElementById('sidebar'); sb.classList.remove('expanded','half'); return { tag: h.tagName }; });
await page.waitForTimeout(50);
const exp0 = await page.evaluate(() => document.getElementById('sheet-handle').getAttribute('aria-expanded'));
await page.click('#sheet-handle');
await page.waitForTimeout(50);
const exp1 = await page.evaluate(() => document.getElementById('sheet-handle').getAttribute('aria-expanded'));
ok('시트 손잡이 = <button> + aria-expanded 연동', hdl.tag === 'BUTTON' && exp0 === 'false' && exp1 === 'true', `${exp0}→${exp1}`);
await page.evaluate(() => document.getElementById('sidebar').classList.remove('expanded','half'));

// 접힌 시트의 화면 밖 목록은 포커스 불가 + 지도 영역(.body)은 어떤 경우에도 스크롤되지 않음
await page.evaluate(() => document.getElementById('sidebar').classList.remove('expanded', 'half'));
await page.waitForTimeout(450);   // 접힘 애니메이션(.28s) 뒤에 숨김 적용
const clipChk = await page.evaluate(() => {
  const li = document.querySelector('#list .list-item'); li.focus();
  const body = document.querySelector('.body'); body.scrollTop = 80;
  return { vis: getComputedStyle(document.getElementById('list')).visibility, focused: document.activeElement === li, scrollTop: body.scrollTop, overflow: getComputedStyle(body).overflow };
});
ok('접힌 시트 목록은 포커스 불가 + .body 스크롤 불가(지도 밀림 방지)', clipChk.vis === 'hidden' && !clipChk.focused && clipChk.scrollTop === 0, JSON.stringify(clipChk));
// 검색 결과 없음 안내가 화면 안에 표시
await page.fill('#search-input', '존재하지않는검색어zzz');
await page.waitForTimeout(300);
const emp = await page.evaluate(() => { const e = document.getElementById('empty-state'); const r = e.getBoundingClientRect(); return { display: getComputedStyle(e).display, top: Math.round(r.top), vh: innerHeight }; });
ok('검색 결과 없음 안내가 화면 안에 보임', emp.display !== 'none' && emp.top > 0 && emp.top < emp.vh - 80, JSON.stringify(emp));
await page.fill('#search-input', '');
await page.waitForTimeout(300);

// W. 데이터 정규화 (깨진 문서·캐시·백업이 와도 화면이 죽지 않음)
const normChk = await page.evaluate(() => {
  const m = window.__matzip;
  const bad = m.normalizePlace({ name: 5, cat: 'x" onmouseover="y', lat: 37.5, lng: 127, comment: 123, tags: 'solo', menu: { a: 1 }, added_by: null }, 'bad1');
  return {
    bad,
    noCoord: m.normalizePlace({ name: 'a', cat: 'rice', lat: '37.5', lng: 127 }, 'n1'),
    outOfRange: m.normalizePlace({ name: 'a', cat: 'rice', lat: 999, lng: 127 }, 'n2'),
    noId: m.normalizePlace({ name: 'a', cat: 'rice', lat: 37, lng: 127 }),
    tags: m.normalizePlace({ cat: 'rice', lat: 37, lng: 127, tags: ['solo', 5, null, { x: 1 }, 'cheap'] }, 't1').tags,
    fixed: m.normalizeFixed([null, 5, { id: 'a', name: 'n', lat: 37, lng: 127 }, { id: 'b' }, { id: 'c', lat: 'x', lng: 1 }]),
    sums: m.normalizeSummaries({ a: { average: 4.5, count: 2 }, b: { average: 'x', count: 1 }, c: null, d: { average: 3, count: 0 } })
  };
});
ok('정규화: 잘못된 타입 필드를 안전한 값으로 교정',
  normChk.bad && normChk.bad.name === '5' && normChk.bad.cat === 'etc' && normChk.bad.comment === '123' &&
  Array.isArray(normChk.bad.tags) && normChk.bad.tags.length === 0 && normChk.bad.menu === '' && normChk.bad.added_by === '',
  JSON.stringify(normChk.bad));
ok('정규화: 좌표가 숫자가 아니거나 범위 밖이거나 ID가 없으면 제외',
  normChk.noCoord === null && normChk.outOfRange === null && normChk.noId === null);
ok('정규화: tags에서 문자열만 남김', JSON.stringify(normChk.tags) === '["solo","cheap"]', JSON.stringify(normChk.tags));
ok('정규화: 고정 위치/별점 요약의 깨진 항목 제거',
  normChk.fixed.length === 1 && normChk.fixed[0].id === 'a' && Object.keys(normChk.sums).join() === 'a',
  JSON.stringify([normChk.fixed.length, Object.keys(normChk.sums)]));

// 깨진 문서가 실시간으로 들어와도 예외 없이 렌더 + 목록/인포윈도우가 정상
const beforeCount = await page.evaluate(() => window.__matzip.places.length);
const badRt = await page.evaluate(() => {
  const m = window.__matzip;
  m.onPlacesChange({ eventType: 'INSERT', new: { id: 'bad-rt', name: '깨진문서', cat: 'zzz', lat: 37.551, lng: 126.971, comment: 12345, tags: 'solo', menu: 7, added_by: 9 } });
  m.onPlacesChange({ eventType: 'INSERT', new: { id: 'bad-xy', name: '좌표없음', cat: 'rice', lat: 'x', lng: null } });
  const p = m.places.find(x => x.id === 'bad-rt');
  let html = '', err = '';
  try { html = m.buildIwContent(p); } catch (e) { err = String(e); }
  return { p, htmlLen: html.length, err, hasXY: m.places.some(x => x.id === 'bad-xy') };
});
await page.waitForTimeout(60);
ok('깨진 문서(comment 숫자/tags 문자열/cat 이상값) 실시간 수신해도 렌더 정상',
  badRt.p && badRt.p.cat === 'etc' && badRt.p.comment === '12345' && Array.isArray(badRt.p.tags) && badRt.htmlLen > 0 && !badRt.err,
  JSON.stringify(badRt.err || badRt.p));
ok('좌표가 깨진 문서는 목록/지도에 추가하지 않음',
  !badRt.hasXY && (await page.evaluate(() => window.__matzip.places.length)) === beforeCount + 1);
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'DELETE', old: { id: 'bad-rt' } }));

// 깨진 로컬 캐시·고정 위치가 있어도 다음 방문에 초기화가 죽지 않음
await page.evaluate(() => {
  localStorage.setItem('matzip_fixed', JSON.stringify([null, 3, { id: 'f1', name: '내집', lat: 37.5, lng: 127 }]));
});
const errBefore = pageErrors.length;
await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelectorAll('#list .list-item').length >= 2, { timeout: 8000 });
const reloaded = await page.evaluate(() => ({ fixed: window.__matzip.fixedList.length, fixedBtns: document.querySelectorAll('#fixed-list .fixed-item').length }));
ok('깨진 고정 위치(localStorage)가 있어도 앱이 정상 시작', pageErrors.length === errBefore && reloaded.fixed === 1, JSON.stringify(reloaded));
const cacheChk = await page.evaluate(() => {
  // 앱이 시작하며 정상 캐시로 덮어쓰므로, 시작 후에 깨진 캐시를 심고 읽어 본다
  localStorage.setItem('matzip_cache', JSON.stringify({ t: 1,
    places: [{ id: 'c1', name: '캐시집', cat: 'rice', lat: 37.5, lng: 127, comment: 5, tags: 'x' }, { id: 'c2', name: '좌표없음', lat: 'a', lng: 1 }, null],
    summaries: { c1: { average: 'bad', count: 1 } } }));
  const c = window.__matzip.loadCacheData(); return c && { n: c.places.length, comment: c.places[0].comment, tags: c.places[0].tags, sums: Object.keys(c.summaries).length }; });
ok('깨진 로컬 캐시 정규화(맛집 1건만 통과, 요약은 비움)', cacheChk && cacheChk.n === 1 && cacheChk.comment === '5' && cacheChk.tags.length === 0 && cacheChk.sums === 0, JSON.stringify(cacheChk));
await page.evaluate(() => { localStorage.removeItem('matzip_cache'); localStorage.removeItem('matzip_fixed'); });

// 실시간 UPDATE로 위치가 바뀌면 거리(_dist)가 재계산되어 거리순 정렬에 반영 (내 위치: 37.5500, 126.9760)
await page.evaluate(() => window.onSortChange('dist'));
await page.waitForFunction(() => document.querySelectorAll('#list .item-dist').length >= 2, null, { timeout: 6000 });
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'INSERT', new: { id: 'dz', name: '거리테스트', cat: 'etc', lat: 37.5501, lng: 126.9761, comment: '', tags: [], menu: '', added_by: 't' } }));
const nearFirst = await page.evaluate(() => window.__matzip.sortedPlaces().map(p => p.id)[0]);
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'UPDATE', new: { id: 'dz', name: '거리테스트', cat: 'etc', lat: 37.70, lng: 127.20, comment: '', tags: [], menu: '', added_by: 't' } }));
const distChk = await page.evaluate(() => {
  const m = window.__matzip, order = m.sortedPlaces().map(p => p.id);
  return { order, dist: Math.round(m.places.find(p => p.id === 'dz')._dist), domOrder: [...document.querySelectorAll('#list .list-item')].map(e => e.dataset.id) };
});
ok('실시간 UPDATE 후 거리 재계산 → 거리순 정렬(데이터)', nearFirst === 'dz' && distChk.order[distChk.order.length - 1] === 'dz' && distChk.dist > 10000, JSON.stringify(distChk));
ok('실시간 UPDATE 후 목록 DOM 순서도 갱신', distChk.domOrder[distChk.domOrder.length - 1] === 'dz' && distChk.domOrder[0] !== 'dz', JSON.stringify(distChk.domOrder));
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'DELETE', old: { id: 'dz' } }));
await page.evaluate(() => window.onSortChange('default'));

// X. 별점 평균 표시(소수 첫째 자리 반올림) · 목록 뱃지 갱신 · 저장 실패 롤백
const fmtChk = await page.evaluate(() => { const f = window.__matzip.fmtAvg; return [f(4.333333333333333), f(4.5), f(4), f(4.25), f(0), f(undefined)]; });
ok('fmtAvg: 소수 첫째 자리 반올림(4.333…→4.3, 4→4.0)', JSON.stringify(fmtChk) === '["4.3","4.5","4.0","4.3","0.0","0.0"]', JSON.stringify(fmtChk));
const iw45 = await page.evaluate(() => window.__matzip.buildIwContent(window.__matzip.places.find(p => p.id === 'd1')));
ok('인포윈도우 평균 라벨 4.5점 (2명)', iw45.includes('4.5점 (2명)'), iw45.match(/iw-avg-label">[^<]*/)?.[0]);
await page.evaluate(() => window.__matzip.onRatingsChange({ eventType: 'INSERT', new: { id: 'd1_o3', place_id: 'd1', user_id: 'o3', score: 4 }, old: null }));
const rated = await page.evaluate(() => {
  const m = window.__matzip, p = m.places.find(x => x.id === 'd1');
  return { iw: m.buildIwContent(p), badge: document.querySelector('#list .list-item[data-id="d1"] .item-tagbadge')?.textContent };
});
ok('평균 4.333… 이 "4.3점 (3명)"으로 표시(긴 소수 없음)', rated.iw.includes('4.3점 (3명)') && !rated.iw.includes('4.333'), rated.iw.match(/iw-avg-label">[^<]*/)?.[0]);
ok('별점 변경 시 목록의 평균 뱃지도 갱신(4.5→4.3)', rated.badge === '4.3', `badge=${rated.badge}`);
await page.evaluate(() => window.__matzip.onRatingsChange({ eventType: 'DELETE', new: null, old: { id: 'd1_o3', place_id: 'd1', user_id: 'o3', score: 4 } }));

const iwStarsOn = () => page.evaluate(() => (window.__matzip.buildIwContent(window.__matzip.places.find(p => p.id === 'd1')).match(/class="star on"/g) || []).length);
await page.evaluate(() => { window.__fbFail = true; });
const onBefore = await iwStarsOn();
await page.evaluate(() => window.setRating('d1', 3));
ok('별점 저장 실패 시 내 별점 롤백', onBefore === 0 && (await iwStarsOn()) === 0, `before=${onBefore} after=${await iwStarsOn()}`);
await page.evaluate(() => { window.__fbFail = false; });
await page.evaluate(() => window.setRating('d1', 3));
ok('별점 저장 성공 시 내 별점 반영', (await iwStarsOn()) === 3);

// 위치 이동 저장 실패 → 좌표 롤백, 성공 → 반영 + 거리 재계산
const moveTest = async fail => page.evaluate(async fail => {
  const m = window.__matzip, p = m.places.find(x => x.id === 'd1'), before = { lat: p.lat, lng: p.lng };
  window.__fbFail = fail;
  window.startMovePlace('d1');
  m.markerMap.d1.marker.setPosition(new naver.maps.LatLng(37.6, 127.1));
  await window.confirmDrag();
  window.__fbFail = false;
  const after = m.places.find(x => x.id === 'd1');
  return { before, after: { lat: after.lat, lng: after.lng }, writes: window.__fbWrites.filter(w => w.op === 'update' && w.id === 'd1' && w.data.lat === 37.6).length };
}, fail);
const mvFail = await moveTest(true);
ok('위치 저장 실패 시 좌표 롤백(쓰기 없음)', mvFail.after.lat === mvFail.before.lat && mvFail.after.lng === mvFail.before.lng && mvFail.writes === 0, JSON.stringify(mvFail));
const mvOk = await moveTest(false);
ok('위치 저장 성공 시 좌표 반영', mvOk.after.lat === 37.6 && mvOk.after.lng === 127.1 && mvOk.writes === 1, JSON.stringify(mvOk));

// 깨진 UPDATE가 오면 로컬 사본도 제거(새로고침 때와 같은 결과)
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'INSERT', new: { id: 'bad-up', name: '곧깨짐', cat: 'rice', lat: 37.55, lng: 126.97 } }));
const hadIt = await page.evaluate(() => window.__matzip.places.some(p => p.id === 'bad-up') && !!document.querySelector('#list .list-item[data-id="bad-up"]'));
await page.evaluate(() => window.__matzip.onPlacesChange({ eventType: 'UPDATE', new: { id: 'bad-up', name: '곧깨짐', cat: 'rice', lat: 'oops', lng: null } }));
const goneNow = await page.evaluate(() => !window.__matzip.places.some(p => p.id === 'bad-up') && !document.querySelector('#list .list-item[data-id="bad-up"]'));
ok('깨진 UPDATE 수신 시 로컬 사본·목록 항목 제거', hadIt && goneNow, `had=${hadIt} gone=${goneNow}`);

// 입력 길이 제한: 규칙(name 100 / menu 200 / comment 1000)과 맞춤 + 쉬운 오류 메시지
const lim = await page.evaluate(() => ({
  name: document.getElementById('f-name').maxLength, menu: document.getElementById('f-menu').maxLength,
  denied: window.__matzip.dbErrMsg({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }),
  other: window.__matzip.dbErrMsg({ message: 'network down' })
}));
ok('입력창 maxlength(이름 100·메뉴 200)', lim.name === 100 && lim.menu === 200, JSON.stringify(lim));
ok('권한 거부 오류를 알아보기 쉬운 문구로 변환', lim.denied.includes('허용 범위') && lim.other === 'network down', JSON.stringify(lim));
let dlgMsg = '';
page.once('dialog', d => { dlgMsg = d.message(); d.dismiss(); });
const writesBefore = await page.evaluate(() => window.__fbWrites.length);
await page.evaluate(() => {
  document.getElementById('f-name').value = '너무긴코멘트';
  const wrap = document.getElementById('f-comment-lines');
  wrap.innerHTML = Array(6).fill('<input class="comment-line-input">').join('');
  wrap.querySelectorAll('input').forEach(i => { i.value = 'a'.repeat(200); });
  window.submitAdd();
});
await page.waitForTimeout(80);
const writesAfter = await page.evaluate(() => window.__fbWrites.length);
ok('코멘트 합계 1000자 초과 시 안내 후 저장 안 함', dlgMsg.includes('1000자') && writesAfter === writesBefore, `dialog="${dlgMsg}" writes ${writesBefore}→${writesAfter}`);
await page.evaluate(() => { document.getElementById('f-name').value = ''; document.getElementById('f-comment-lines').innerHTML = ''; });

ok('JS 런타임 에러 없음', pageErrors.length === 0, pageErrors.join(' | ').slice(0,200));

await browser.close();
server.close();

let pass = 0;
console.log('\n==== 테스트 결과 ====');
for (const [c, n] of results) { console.log(`${c ? '✅' : '❌'} ${n}`); if (c) pass++; }
console.log(`\n${pass}/${results.length} 통과`);
process.exit(pass === results.length ? 0 : 1);
