// Firebase SDK는 동적 import — CDN 장애로 로드가 실패해도 앱이 멈추지 않고,
// 저장된(캐시) 목록을 읽기 전용으로 보여준다.
const FB_CDN = 'https://www.gstatic.com/firebasejs/11.0.2/';
let initializeApp, getAuth, signInAnonymously;
let getFirestore, collection, doc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot;
let sdkFailed = false;
try {
  const [appM, authM, fsM] = await Promise.all([
    import(FB_CDN + 'firebase-app.js'), import(FB_CDN + 'firebase-auth.js'), import(FB_CDN + 'firebase-firestore.js')
  ]);
  ({ initializeApp } = appM);
  ({ getAuth, signInAnonymously } = authM);
  ({ getFirestore, collection, doc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot } = fsM);
} catch (e) {
  sdkFailed = true;
  console.warn('Firebase SDK 로드 실패 — 저장된 목록만 읽기 전용으로 표시', e);
  const down = () => Promise.reject(Object.assign(new Error('서버에 연결할 수 없어요'), { code: 'unavailable' }));
  initializeApp = () => ({});
  getAuth = () => ({ currentUser: null, authStateReady: () => Promise.resolve() });
  signInAnonymously = down;
  getFirestore = () => ({});
  collection = (_db, name) => ({ __col: name });
  doc = (_db, col, id) => ({ __col: col, id });
  getDocs = setDoc = updateDoc = deleteDoc = down;
  onSnapshot = () => () => {};
}

// ─────────────────────────────────────────────
// 설정
// ─────────────────────────────────────────────
// Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹) 에서 복사한 값을 넣어주세요.
// (웹 공개용 설정값이라 코드에 포함돼도 안전합니다. 접근 제어는 firestore.rules가 담당)
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBodQPcy936rXpxpGQVAOLHfJKKPdo-ZIU',
  authDomain: 'fleet-bongo-464415-b7.firebaseapp.com',
  projectId: 'fleet-bongo-464415-b7',
  appId: '1:219613113259:web:bb82f471e62cf0730a80ee',
};

const fbApp = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

// Firestore 호출 결과를 { error } 형태로 통일 (throw 대신)
const dbTry = p => Promise.resolve(p).then(() => ({ error: null }), error => ({ error }));

// ─────────────────────────────────────────────
// 태그 시스템
// ─────────────────────────────────────────────
const TAGS = [
  { id: 'waiting',  label: '⏳ 웨이팅 있음' },
  { id: 'solo',     label: '🙋 혼밥 가능'   },
  { id: 'cheap',    label: '💸 가성비'       },
  { id: 'spicy',    label: '🌶 매운맛'       },
  { id: 'takeout',  label: '🥡 포장 가능'   },
  { id: 'open24',   label: '🕛 24시 영업'   },
];
const TAG_LABEL = Object.fromEntries(TAGS.map(t => [t.id, t.label]));

// ─────────────────────────────────────────────
// 데이터 정규화 — DB·캐시·백업 파일에서 들어온 값은 모양을 믿지 않는다
// (firestore.rules가 1차로 막지만, 규칙 이전의 옛 문서·로컬 캐시·가져오기 파일까지 방어)
// ─────────────────────────────────────────────
const CAT_IDS = ['noodle', 'rice', 'etc'];
const MAX_TAGS = 10;
const MAX_COMMENT = 1000;   // firestore.rules의 길이 제한과 같은 값 (name 100 / menu 200 / comment 1000)
// 규칙 거부는 'Missing or insufficient permissions'라 원인을 알 수 없으므로 쉬운 말로 바꿔 보여줌
function dbErrMsg(e) {
  if (e && e.code === 'permission-denied') return '입력 형식·길이가 허용 범위를 넘었거나 권한이 없어요';
  return (e && e.message) || '알 수 없는 오류';
}
const isNum = v => typeof v === 'number' && Number.isFinite(v);
// 문자열은 그대로, 숫자·불리언은 문자열로, 그 외(객체·null·undefined)는 빈 문자열
const toStr = v => typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : '';

// 맛집 문서 → 화면이 안전하게 쓸 수 있는 모양. 좌표·ID가 없으면 지도에 못 그리므로 null(건너뜀)
function normalizePlace(raw, id) {
  if (!raw || typeof raw !== 'object') return null;
  const pid = toStr(id != null ? id : raw.id);
  if (!pid) return null;
  if (!isNum(raw.lat) || !isNum(raw.lng) || Math.abs(raw.lat) > 90 || Math.abs(raw.lng) > 180) return null;
  return {
    id: pid,
    name: toStr(raw.name).trim() || '이름 없음',
    cat: CAT_IDS.includes(raw.cat) ? raw.cat : 'etc',   // class="dot ${cat}" 등에 그대로 들어가므로 화이트리스트
    lat: raw.lat, lng: raw.lng,
    menu: toStr(raw.menu),
    comment: toStr(raw.comment),
    tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === 'string').slice(0, MAX_TAGS) : [],
    added_by: toStr(raw.added_by),
    created_at: toStr(raw.created_at),
    updated_at: toStr(raw.updated_at)   // 편집 충돌 감지용 (없으면 '')
  };
}
function normalizePlaces(list) {
  if (!Array.isArray(list)) return [];
  const out = list.map(r => normalizePlace(r)).filter(Boolean);
  if (out.length !== list.length) console.warn(`맛집 ${list.length - out.length}건은 형식이 잘못되어 건너뜀`);
  return out;
}
// 캐시된 별점 요약: { place_id: { average, count } }
function normalizeSummaries(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [pid, s] of Object.entries(raw)) {
    if (s && isNum(s.average) && isNum(s.count) && s.count > 0) out[pid] = { average: s.average, count: s.count };
  }
  return out;
}
// 고정 위치(내 장소): { id, name, lat, lng } 만 통과
function normalizeFixed(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(f => f && typeof f === 'object' && toStr(f.id) && isNum(f.lat) && isNum(f.lng))
    .map(f => ({ id: toStr(f.id), name: toStr(f.name).trim() || '이름 없음', lat: f.lat, lng: f.lng }));
}

// ─────────────────────────────────────────────
// 기본 데이터 (DB 로드 실패 시 폴백)
// ─────────────────────────────────────────────
const DEFAULT_PLACES = [
  { id:'d1', cat:'noodle', name:'후암 쌀국수', menu:'소고기 쌀국수 9,500원', comment:'후암동 / 완자도 넣어줌 맛있음 / 매운 쌀국수 9,500원', lat:37.5482103, lng:126.9758541, tags:[], added_by:'기본데이터' },
];

// ─────────────────────────────────────────────
// 상태
// ─────────────────────────────────────────────
let places = [];
let summaries = {};     // place_id → { average, count }
let myRatings = {};     // place_id → score
let ratingDocs = {};    // 문서ID(placeId_uid) → { place_id, user_id, score } — 평균은 클라이언트에서 계산
let currentUserId = null;
let nickname = localStorage.getItem('matzip_nickname') || '';
let readOnly = false;

let activeFilter = 'all';
let activeTagFilter = null;
let openIW = null;
// 열린 인포윈도우를 닫고 상태·히스토리를 함께 정리 (모든 닫기 경로는 이 함수를 거친다)
function closeIW() {
  if (openIW) openIW.close();
  openIW = null; openPlaceId = null;
  syncLayers();
}
let openPlaceId = null;
let activeListItem = null;
const markerMap = {};    // id → { marker, iw }
const listItemMap = {};  // id → element

let myLoc = null;          // { lat, lng }
let sortMode = 'default';  // default | dist | rating | name
let favs = new Set((() => { try { return JSON.parse(localStorage.getItem('matzip_favs') || '[]'); } catch { return []; } })());
let favOnly = false;
let recent = (() => { try { return JSON.parse(localStorage.getItem('matzip_recent')) || []; } catch { return []; } })();
let lastRecCat = 'all';

// ─────────────────────────────────────────────
// 공용 헬퍼
// ─────────────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
// 평균 점수 표시용 — 소수 첫째 자리까지 반올림 (4.333333 → "4.3", 4 → "4.0")
function fmtAvg(avg) { return (Math.round((Number(avg) || 0) * 10) / 10).toFixed(1); }
function avgStars(avg) {
  const n = Math.round(avg || 0);
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}
function catEmoji(cat) { return cat === 'noodle' ? '🍜' : cat === 'rice' ? '🍚' : '🎪'; }
function commentLinesHtml(comment) {
  if (!comment) return '';
  return comment.split('\n').map(s => s.trim()).filter(Boolean)
    .map(l => `<div class="comment-line">💬 ${esc(l)}</div>`).join('');
}
function catColor(cat) { return cat === 'noodle' ? '#e85d26' : cat === 'rice' ? '#2c7a4b' : '#7b5ea7'; }
function catLabel(cat) { return cat === 'noodle' ? '면류' : cat === 'rice' ? '밥류+a' : '기타'; }

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, toR = x => x * Math.PI / 180;
  const dLat = toR(lat2 - lat1), dLng = toR(lng2 - lng1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toR(lat1))*Math.cos(toR(lat2))*Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function fmtDist(m) { return m >= 1000 ? (m/1000).toFixed(1) + 'km' : Math.round(m) + 'm'; }
function computeDistances() {
  if (!myLoc) return;
  places.forEach(p => { p._dist = haversine(myLoc.lat, myLoc.lng, p.lat, p.lng); });
}

function sortedPlaces() {
  const arr = [...places];
  if (sortMode === 'dist' && myLoc) arr.sort((a, b) => (a._dist ?? 1e12) - (b._dist ?? 1e12));
  else if (sortMode === 'rating') arr.sort((a, b) => {
    const sa = summaries[a.id], sb = summaries[b.id];
    return ((sb?.average) || 0) - ((sa?.average) || 0) || ((sb?.count) || 0) - ((sa?.count) || 0);
  });
  else if (sortMode === 'new') arr.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  else if (sortMode === 'name') arr.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return arr;
}

// 목록 아이템 내용만 갱신 (마커는 건드리지 않음 — 정렬/뱃지 변경용)
function refreshListItems() {
  places.forEach(p => { const it = listItemMap[p.id]; if (it) it.innerHTML = listItemInner(p); });
}

// 증분 추가/수정 후 현재 정렬 기준대로 목록 DOM 재배치
function resortList() {
  const listEl = document.getElementById('list');
  sortedPlaces().forEach(p => { const it = listItemMap[p.id]; if (it) listEl.appendChild(it); });
}

// ─────────────────────────────────────────────
// 지도 초기화
// ─────────────────────────────────────────────
// 네이버 지도 SDK가 로드되지 않았을 때(CDN·키·네트워크 장애): 앱 전체가 멈추지 않도록 같은 모양의 빈 껍데기를 쓰고,
// 목록·검색·필터·룰렛은 그대로 동작시키며 맛집 정보는 지도 대신 하단 카드로 보여준다.
const mapFallback = typeof naver === 'undefined' || !naver.maps;
if (mapFallback) {
  console.warn('네이버 지도 SDK 로드 실패 — 목록 전용 모드');
  const mapEl = document.getElementById('map');
  mapEl.innerHTML = '<div class="map-fallback-msg" role="status">🗺 지도를 불러오지 못했어요<br><small>목록은 계속 쓸 수 있어요. 새로고침하면 다시 시도해요.</small></div>' +
    '<div class="map-fallback-card" id="map-fallback-card" role="dialog" aria-label="맛집 정보" hidden>' +
    '<button type="button" class="map-fallback-close" aria-label="닫기">✕</button><div class="map-fallback-body"></div></div>';
  const card = document.getElementById('map-fallback-card');
  const cardBody = card.querySelector('.map-fallback-body');
  card.querySelector('.map-fallback-close').addEventListener('click', () => { closeIW(); clearActiveMarker(); });
  const noop = () => {};
  function FbInfoWindow(opts) {
    this._c = opts && opts.content; this._open = false;
    this.setContent = c => { this._c = c; if (this._open) this._render(); };
    this._render = () => { if (typeof this._c === 'string') cardBody.innerHTML = this._c; else cardBody.replaceChildren(this._c); card.hidden = false; };
    this.open = () => { this._open = true; this._render(); };
    this.close = () => { if (this._open) { this._open = false; card.hidden = true; } };
  }
  function FbMarker(opts) {
    this._pos = opts && opts.position;
    this.setPosition = p => { this._pos = p; }; this.getPosition = () => this._pos;
    this.getElement = () => null;
    this.setMap = this.setVisible = this.setIcon = this.setTitle = this.setZIndex = this.setDraggable = this.setCursor = noop;
  }
  function FbLatLng(lat, lng) { this._lat = lat; this._lng = lng; this.lat = () => this._lat; this.lng = () => this._lng; }
  function FbMap() {
    this.getCenter = () => new FbLatLng(37.5545, 126.9730); this.getProjection = () => null;
    this.panTo = this.setZoom = this.setCenter = this.setOptions = this.setMapTypeId = noop;
  }
  window.naver = { maps: {
    Map: FbMap, Marker: FbMarker, InfoWindow: FbInfoWindow, LatLng: FbLatLng,
    Point: function (x, y) { this.x = x; this.y = y; }, Size: function (w, h) { this.w = w; this.h = h; },
    Event: { addListener: () => ({}) }, MapTypeId: { NORMAL: 'normal', HYBRID: 'hybrid' }
  } };
}
// 위치를 지도에서 직접 고르는 기능은 지도가 있어야 함
function needMap() { if (mapFallback) { toast('지도를 불러온 뒤에 사용할 수 있어요'); return true; } return false; }

const map = new naver.maps.Map('map', {
  center: new naver.maps.LatLng(37.5545, 126.9730),
  zoom: 15,
  mapTypeId: naver.maps.MapTypeId.NORMAL
});

// 모바일에서 시트가 접히는 순간 발생하는 고스트 클릭이 인포윈도우를 닫지 않도록 잠시 무시
let suppressMapClickUntil = 0;

naver.maps.Event.addListener(map, 'click', () => {
  if (Date.now() < suppressMapClickUntil) return;
  if (fixedPickMode) return;
  if (!movingId && !isDraggingNew) {
    closeIW();
    if (activeListItem) { activeListItem.classList.remove('active'); activeListItem = null; }
    clearActiveMarker();
  }
});

// ─────────────────────────────────────────────
// 토스트
// ─────────────────────────────────────────────
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ─────────────────────────────────────────────
// 인포윈도우 컨텐츠
// ─────────────────────────────────────────────
function buildIwContent(p) {
  const naverSearchUrl = `https://map.naver.com/v5/search/${encodeURIComponent(p.name)}`;
  const sum = summaries[p.id];
  const avg = sum ? sum.average : 0;
  const cnt = sum ? sum.count : 0;
  const mine = myRatings[p.id] || 0;

  // id도 속성에 들어가므로 반드시 이스케이프 (onclick 문자열 주입 방지 → 이벤트 위임 사용)
  const pid = esc(p.id);
  const myStars = [1,2,3,4,5].map(n =>
    `<span class="star ${n<=mine?'on':''}" data-id="${pid}" data-n="${n}" role="button" tabindex="0" aria-label="${n}점 주기">★</span>`
  ).join('');

  const tagBadges = (p.tags && p.tags.length)
    ? `<div class="iw-tags">${p.tags.map(t => `<span class="iw-tag">${esc(TAG_LABEL[t] || t)}</span>`).join('')}</div>`
    : '';

  return `
    <div class="iw">
      <div class="iw-title-row">
        <a class="iw-name" href="${naverSearchUrl}" target="_blank" rel="noopener">${catEmoji(p.cat)} ${esc(p.name)}</a>
        <a href="${naverSearchUrl}" target="_blank" rel="noopener" class="iw-naver-badge">네이버지도</a>
      </div>
      <div class="iw-rating-card">
        <div class="iw-rating-row">
          <span class="iw-avg-stars">${avgStars(avg)}</span>
          <span class="iw-avg-label">${cnt > 0 ? `${fmtAvg(avg)}점 (${cnt}명)` : '평가 없음'}</span>
        </div>
        <div class="iw-rating-divider"></div>
        <div class="iw-rating-row iw-myrate">
          <span class="iw-myrate-label">내 평가</span>
          <div class="star-row" id="stars-${pid}">${myStars}</div>
        </div>
      </div>
      <div class="iw-menu">${esc(p.menu || '')}</div>
      ${tagBadges}
      ${p.comment ? `<div class="iw-comment">${commentLinesHtml(p.comment)}</div>` : ''}
      <div class="iw-author">추가한 사람 · ${esc(p.added_by || '익명')}</div>
      <div class="iw-actions">
        <button class="iw-sub-btn" data-action="nav" data-id="${pid}">🧭 길찾기</button>
        <button class="iw-sub-btn" data-action="share" data-id="${pid}">🔗 공유</button>
        <button class="iw-sub-btn iw-btn-icon ${favs.has(p.id)?'fav-on':''}" data-action="fav" data-id="${pid}" aria-label="찜 토글">${favs.has(p.id)?'❤️':'🤍'}</button>
        <button class="iw-sub-btn iw-btn-icon" data-action="more" data-id="${pid}" aria-label="더보기">⋯</button>
      </div>
      <div class="iw-actions iw-more" style="display:none;">
        <button class="iw-sub-btn iw-btn-edit" data-action="edit" data-id="${pid}">✏️ 정보 수정</button>
        <button class="iw-sub-btn iw-btn-move" data-action="move" data-id="${pid}">📍 위치 수정</button>
        <button class="iw-sub-btn iw-btn-del" data-action="del" data-id="${pid}">🗑 삭제</button>
      </div>
    </div>`;
}

function markerIcon(p) {
  return {
    content: `<div style="width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 2px 6px rgba(0,0,0,.25);cursor:pointer;background:${catColor(p.cat)}">${catEmoji(p.cat)}</div>`,
    anchor: new naver.maps.Point(15, 30)
  };
}

function listItemInner(p) {
  const sum = summaries[p.id];
  const tagBadgesHtml = (p.tags || []).slice(0,3)
    .map(t => `<span class="item-tagbadge">${esc(TAG_LABEL[t] || t)}</span>`).join('');
  const distHtml = (myLoc && p._dist != null) ? `<span class="item-dist">${fmtDist(p._dist)}</span>` : '';
  return `
    <div class="dot ${p.cat}"></div>
    <div class="item-info">
      <div class="item-name">${esc(p.name)}</div>
      <div class="item-menu">${esc(p.menu || '')}</div>
      <div class="item-meta">
        <span class="item-tag ${p.cat}">${catLabel(p.cat)}</span>
        ${favs.has(p.id) ? '<span class="item-fav">❤️</span>' : ''}
        ${sum && sum.count>0 ? `<span class="item-stars">${avgStars(sum.average)}</span><span class="item-tagbadge">${fmtAvg(sum.average)}</span>` : ''}
        ${distHtml}
        ${tagBadgesHtml}
      </div>
    </div>`;
}

// ─────────────────────────────────────────────
// 마커/리스트 — 증분 단위 조작
// ─────────────────────────────────────────────
function addPlaceToUI(p) {
  const marker = new naver.maps.Marker({
    position: new naver.maps.LatLng(p.lat, p.lng),
    map, icon: markerIcon(p), title: p.name
  });
  const iw = new naver.maps.InfoWindow({
    content: buildIwElement(p),
    borderWidth: 0, backgroundColor: 'transparent',
    anchorSize: new naver.maps.Size(0,0),
    pixelOffset: new naver.maps.Point(0, -36)
  });
  naver.maps.Event.addListener(marker, 'click', () => openInfo(p.id));
  markerMap[p.id] = { marker, iw };

  const item = document.createElement('div');
  item.className = 'list-item';
  item.dataset.id = p.id;
  item.innerHTML = listItemInner(p);
  item.tabIndex = 0;
  item.setAttribute('role', 'button');
  item.onclick = () => openInfo(p.id);
  item.onkeydown = e => {
    if (e.target !== item) return;                       // 내부 요소(버튼 등)의 키 입력은 그대로 둠
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openInfo(p.id); }
  };
  document.getElementById('list').appendChild(item);
  listItemMap[p.id] = item;
}

function updatePlaceUI(p) {
  const entry = markerMap[p.id];
  if (!entry) { addPlaceToUI(p); return; }
  entry.marker.setPosition(new naver.maps.LatLng(p.lat, p.lng));
  entry.marker.setIcon(markerIcon(p));
  entry.marker.setTitle(p.name);
  entry.iw.setContent(buildIwElement(p));
  if (openPlaceId === p.id) entry.iw.open(map, entry.marker);
  const item = listItemMap[p.id];
  if (item) item.innerHTML = listItemInner(p);
}

function removePlaceFromUI(id) {
  const entry = markerMap[id];
  if (entry) { entry.iw.close(); entry.marker.setMap(null); delete markerMap[id]; }
  const item = listItemMap[id];
  if (item) { item.remove(); delete listItemMap[id]; }
  if (openPlaceId === id) closeIW();
  if (activeMarkerId === id) activeMarkerId = null;
}

function renderAll() {
  Object.values(markerMap).forEach(({ marker, iw }) => { iw.close(); marker.setMap(null); });
  for (const k in markerMap) delete markerMap[k];
  activeMarkerId = null;   // 마커 재생성 → openInfo 재호출 시 다시 강조
  for (const k in listItemMap) delete listItemMap[k];
  document.getElementById('list').innerHTML = '';

  if (myLoc) computeDistances();
  sortedPlaces().forEach(addPlaceToUI);

  applyFilter();
  renderRecent();
  if (openPlaceId && markerMap[openPlaceId]) openInfo(openPlaceId);
}

function updateCountLabel(visible) {
  if (visible == null) {   // applyFilter가 넘겨주면 재계산 생략
    visible = 0;
    const query = document.getElementById('search-input').value.trim().toLowerCase();
    places.forEach(p => { if (matchesFilter(p, query)) visible++; });
  }
  document.getElementById('count-label').textContent =
    `서울 맛집 지도 · ${visible}곳`;
}

// ─────────────────────────────────────────────
// 인포윈도우 열기
// ─────────────────────────────────────────────
// 선택된 마커 강조
let activeMarkerId = null;
function setMarkerActive(id, on) {
  const entry = markerMap[id];
  if (!entry) return;
  const el = entry.marker.getElement();
  if (el) {
    el.style.transition = 'transform .15s';
    el.style.transform = on ? 'scale(1.25)' : '';
    el.style.filter = on ? 'drop-shadow(0 3px 8px rgba(0,0,0,.45))' : '';
  }
  if (entry.marker.setZIndex) entry.marker.setZIndex(on ? 300 : 100);
}
function clearActiveMarker() {
  if (activeMarkerId) { setMarkerActive(activeMarkerId, false); activeMarkerId = null; }
}

// 모바일에선 시트에 가리지 않도록 마커를 화면 중앙보다 약간 위로 팬
function panToPlace(pos, cardH) {
  const mobile = window.matchMedia('(max-width: 640px)').matches;
  try {
    const proj = map.getProjection();
    if (mobile && proj && proj.fromCoordToOffset && proj.fromOffsetToCoord) {
      const off = proj.fromCoordToOffset(pos);
      const H = document.getElementById('map').clientHeight;
      // 팝업(카드 높이 + 마커 위 꼬리 36px + 여백)이 지도 영역 맨 위를 넘지 않도록 마커 위치를 정함.
      // 단, 접힌 시트(하단 96px)에 마커가 가려지지 않게 아래쪽은 제한.
      let m = cardH ? cardH + 36 + 18 : H / 2 - 48;
      const shortScreen = window.matchMedia('(max-height: 700px)').matches;   // 이때는 시트 미리보기가 숨겨짐(CSS)
      m = Math.min(m, H - (shortScreen ? 0 : 96) - 24);
      off.y += H / 2 - m;                // 지도 중심이 마커보다 (H/2 - m) 만큼 아래에 오도록 이동
      map.panTo(proj.fromOffsetToCoord(off));
      return;
    }
  } catch (e) {}
  map.panTo(pos);
}

// 모바일: 팝업 카드가 DOM에 붙어 높이를 잴 수 있을 때까지 잠깐 기다렸다가 지도를 이동
function panWhenCardReady(id, pos, tries = 0) {
  if (openPlaceId !== id) return;                      // 그 사이 다른 곳을 열었으면 중단
  const cards = document.querySelectorAll('.iw');
  const card = cards[cards.length - 1];                // 가장 최근에 열린 카드
  if ((!card || !card.offsetHeight) && tries < 8) { setTimeout(() => panWhenCardReady(id, pos, tries + 1), 50); return; }
  panToPlace(pos, card ? card.offsetHeight : 0);
}

function openInfo(id) {
  if (openIW) openIW.close();   // (같은 레이어 안에서 다른 곳으로 이동 — 히스토리 항목은 그대로 유지)
  if (activeListItem) activeListItem.classList.remove('active');
  clearActiveMarker();

  const entry = markerMap[id];
  if (!entry) return;
  const { marker, iw } = entry;
  iw.open(map, marker);
  openIW = iw;
  openPlaceId = id;
  setMarkerActive(id, true);
  activeMarkerId = id;
  syncLayers();
  if (window.matchMedia('(max-width: 640px)').matches) panWhenCardReady(id, marker.getPosition());
  else panToPlace(marker.getPosition());

  const mobile = window.matchMedia('(max-width: 640px)').matches;
  const item = listItemMap[id];
  if (item) {
    item.classList.add('active');
    if (!mobile) item.scrollIntoView({ block:'nearest' });   // 모바일에선 시트가 접히므로 스크롤 불필요(버벅임 방지)
    activeListItem = item;
  }

  // 모바일 한정: 시트가 접히며 새는 고스트 클릭 차단 (데스크톱은 즉시 닫기 가능해야 함)
  if (mobile) {
    suppressMapClickUntil = Date.now() + 700;
    // 탭 이벤트가 완전히 끝난 뒤 시트를 접어야 클릭이 지도로 새지 않음
    setTimeout(() => document.getElementById('sidebar').classList.remove('expanded', 'half'), 250);
  }

  pushRecent(id);
}

// ─────────────────────────────────────────────
// 별점 (멀티유저 평균)
// ─────────────────────────────────────────────
async function setRating(id, n) {
  if (readOnly) { toast('별점은 로그인(익명) 활성화 후 가능해요'); return; }
  const prevMine = myRatings[id];
  myRatings[id] = n;
  const starsEl = document.getElementById(`stars-${id}`);
  if (starsEl) starsEl.querySelectorAll('.star').forEach(s => s.classList.toggle('on', parseInt(s.dataset.n) <= n));

  const rid = `${id}_${currentUserId}`;
  const ratingData = { place_id: id, user_id: currentUserId, score: n, updated_at: new Date().toISOString() };
  const { error } = await dbTry(setDoc(doc(db, 'ratings', rid), ratingData));
  if (error) {
    // 낙관적으로 바꾼 내 별점을 되돌리고 화면(별·인포윈도우)도 원래대로
    if (prevMine === undefined) delete myRatings[id]; else myRatings[id] = prevMine;
    refreshRatingUI(id);
    toast('별점 저장 실패'); console.error(error); return;
  }

  ratingDocs[rid] = { place_id: id, user_id: currentUserId, score: n };
  recomputeSummary(id);
  refreshRatingUI(id);
  toast('별점 저장됨 ⭐');
}

function refreshRatingUI(id) {
  const entry = markerMap[id];
  const p = places.find(x => x.id === id);
  if (entry && p) {
    entry.iw.setContent(buildIwElement(p));
    if (openPlaceId === id) entry.iw.open(map, entry.marker);
  }
  const item = listItemMap[id];
  if (item && p) item.innerHTML = listItemInner(p);   // 별 + 평균 숫자 뱃지를 함께 다시 그림
  if (sortMode === 'rating') resortList();            // 별점순 정렬 중이면 순서도 갱신
}

// ─────────────────────────────────────────────
// 삭제
// ─────────────────────────────────────────────
let pendingDeleteId = null;

function deletePlace(id) {
  if (readOnly) { toast('삭제는 로그인(익명) 활성화 후 가능해요'); return; }
  const p = places.find(x => x.id === id);
  if (!p) return;
  pendingDeleteId = id;
  document.getElementById('del-name').textContent = p.name;
  const input = document.getElementById('del-input');
  input.value = '';
  onDelInput();
  document.getElementById('del-overlay').classList.add('open');
  setTimeout(() => input.focus(), 100);
}

function onDelInput() {
  const p = places.find(x => x.id === pendingDeleteId);
  const match = !!p && document.getElementById('del-input').value.trim() === p.name;
  const b = document.getElementById('del-confirm');
  b.disabled = !match;
  b.style.opacity = match ? '1' : '.4';
}

function cancelDelete() {
  pendingDeleteId = null;
  document.getElementById('del-overlay').classList.remove('open');
}

async function confirmDelete() {
  const id = pendingDeleteId;
  if (!id) return;
  cancelDelete();
  const { error } = await dbTry(deleteDoc(doc(db, 'places', id)));
  if (error) { toast('삭제 실패'); console.error(error); return; }
  places = places.filter(p => p.id !== id);
  removePlaceFromUI(id);
  applyFilter();
  toast('삭제됨');
}

// ─────────────────────────────────────────────
// 위치 수정 (드래그)
// ─────────────────────────────────────────────
let movingId = null;

function startMovePlace(id) {
  if (needMap()) return;
  if (readOnly) { toast('위치 수정은 로그인(익명) 활성화 후 가능해요'); return; }
  closeIW();
  clearActiveMarker();
  movingId = id;
  const place = places.find(p => p.id === id);
  if (!place) return;
  const { marker } = markerMap[id];

  marker.setDraggable(true);
  marker.setCursor('grab');
  const el = marker.getElement();
  if (el) { el.style.filter = 'drop-shadow(0 0 8px #2563eb)'; el.style.transform = 'scale(1.3)'; el.style.transition = 'transform .15s'; }

  document.getElementById('pick-banner-text').textContent =
    `📍 [${place.name}] 핀을 드래그해서 새 위치로 이동하세요`;
  document.getElementById('pick-confirm-btn').textContent = '✅ 저장';
  document.getElementById('pick-banner').classList.add('show');
}

async function confirmDrag() {
  if (movingId) {
    const { marker } = markerMap[movingId];
    const pos = marker.getPosition();
    const place = places.find(p => p.id === movingId);
    const savedId = movingId;
    if (place) {
      const prev = { lat: place.lat, lng: place.lng, _dist: place._dist, updated_at: place.updated_at };
      place.lat = pos.lat();
      place.lng = pos.lng();
      place.updated_at = new Date().toISOString();
      if (myLoc) place._dist = haversine(myLoc.lat, myLoc.lng, place.lat, place.lng);
      const { error } = await dbTry(updateDoc(doc(db, 'places', savedId), { lat: place.lat, lng: place.lng, updated_at: place.updated_at }));
      if (error) {
        Object.assign(place, prev);   // 저장 실패 → 좌표·거리를 원래대로 (마커도 아래 updatePlaceUI에서 복귀)
        toast('위치 저장 실패: ' + dbErrMsg(error)); console.error(error);
      } else toast('위치 저장됨 📍');
    }
    stopMove();
    if (place) updatePlaceUI(place);
    resortList();   // 거리순 정렬이면 이동한 위치 기준으로 순서 갱신
    applyFilter();
    setTimeout(() => { if (savedId) openInfo(savedId); }, 200);
  } else if (isDraggingNew) {
    const pos = tempDragMarker.getPosition();
    pickedLat = pos.lat();
    pickedLng = pos.lng();
    stopAddDrag();
    document.getElementById('modal-overlay').classList.add('open');
    document.getElementById('pick-hint').textContent = `📍 ${pickedLat.toFixed(6)}, ${pickedLng.toFixed(6)}`;
    document.getElementById('pick-btn').textContent = '✅ 위치 재조정';
    document.getElementById('pick-btn').classList.remove('picking');
  }
}

function cancelDrag() {
  if (movingId) {
    const place = places.find(p => p.id === movingId);
    if (place) markerMap[movingId].marker.setPosition(new naver.maps.LatLng(place.lat, place.lng));
    stopMove();
    applyFilter();
  } else if (isDraggingNew) {
    stopAddDrag();
    document.getElementById('modal-overlay').classList.add('open');
  }
}

function stopMove() {
  if (movingId && markerMap[movingId]) {
    const { marker } = markerMap[movingId];
    marker.setDraggable(false);
    marker.setCursor('pointer');
    const el = marker.getElement();
    if (el) { el.style.filter = ''; el.style.transform = ''; }
  }
  movingId = null;
  document.getElementById('pick-banner').classList.remove('show');
}

// ─────────────────────────────────────────────
// 필터 + 검색 + 태그
// ─────────────────────────────────────────────
function matchesFilter(p, query) {
  const matchCat  = activeFilter === 'all' || p.cat === activeFilter;
  const matchTag  = !activeTagFilter || (p.tags || []).includes(activeTagFilter);
  const matchFav  = !favOnly || favs.has(p.id);
  const matchName = !query
    || p.name.toLowerCase().includes(query)
    || (p.menu || '').toLowerCase().includes(query)
    || (p.comment || '').toLowerCase().includes(query)
    || (p.tags || []).some(t => (TAG_LABEL[t] || t).toLowerCase().includes(query));
  return matchCat && matchTag && matchFav && matchName;
}

function filterMarkers(cat) {
  activeFilter = cat;
  document.querySelectorAll('.filter-btn').forEach(b => {
    const on = b.classList.contains(cat) || (cat==='all' && b.classList.contains('all'));
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  applyFilter();
}

function filterByTag(tagId) {
  activeTagFilter = (activeTagFilter === tagId) ? null : tagId;
  renderTagFilters();
  applyFilter();
}

let searchTimer = null;
function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilter, 150);
  // 모바일: 검색하면 결과 목록이 보이도록 시트를 반쯤 열기
  if (window.matchMedia('(max-width: 640px)').matches) {
    const sb = document.getElementById('sidebar');
    const q = document.getElementById('search-input').value.trim();
    if (q && !sb.classList.contains('expanded') && !sb.classList.contains('half')) sb.classList.add('half');
  }
}

function applyFilter() {
  const query = document.getElementById('search-input').value.trim().toLowerCase();
  let visibleCount = 0;
  places.forEach(p => {
    const show = matchesFilter(p, query);
    if (show) visibleCount++;
    markerMap[p.id]?.marker.setVisible(show);
    const item = listItemMap[p.id];
    if (item) item.style.display = show ? '' : 'none';
  });
  // 결과 없음 안내
  document.getElementById('empty-state').style.display =
    (visibleCount === 0 && places.length > 0) ? '' : 'none';
  // 열린 인포윈도우는 필터 결과에서 빠졌을 때만 닫음 (실시간 갱신 등으로 닫히지 않게)
  if (openPlaceId) {
    const op = places.find(x => x.id === openPlaceId);
    if (!op || !matchesFilter(op, query)) {
      closeIW();
      clearActiveMarker();
    }
  }
  updateCountLabel(visibleCount);
}

function resetFilters() {
  activeTagFilter = null;
  favOnly = false;
  document.getElementById('search-input').value = '';
  renderTagFilters();
  filterMarkers('all');   // applyFilter 포함
}

function renderTagFilters() {
  const wrap = document.getElementById('tag-filters');
  wrap.innerHTML =
    `<button class="tag-chip fav ${favOnly?'active':''}" aria-pressed="${favOnly}" onclick="toggleFavFilter()" aria-label="찜한 곳만 보기">❤️ 찜</button>` +
    TAGS.map(t =>
      `<button class="tag-chip ${activeTagFilter===t.id?'active':''}" aria-pressed="${activeTagFilter===t.id}" onclick="filterByTag('${t.id}')">${t.label}</button>`
    ).join('');
}

// ─────────────────────────────────────────────
// 내 위치 / 정렬
// ─────────────────────────────────────────────
function getLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('no-geo'));
    navigator.geolocation.getCurrentPosition(
      pos => { myLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude }; computeDistances(); resolve(myLoc); },
      err => reject(err),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  });
}
function ensureMyLocation() { return myLoc ? Promise.resolve(myLoc) : getLocation(); }

async function onSortChange(mode) {
  if (mode === 'dist') {
    toast('위치 확인 중…');
    try { await getLocation(); }   // 토글할 때마다 최신 위치로 갱신
    catch { toast('위치 권한이 필요해요'); document.getElementById('sort-select').value = sortMode; return; }
  }
  sortMode = mode;
  // 정렬은 목록 순서만 바꾸면 됨 — 마커 61개 재생성은 낭비
  refreshListItems();
  resortList();
  if (mode === 'dist') toast('가까운 순으로 정렬됨 📍');
}

// ─────────────────────────────────────────────
// 추가 모달
// ─────────────────────────────────────────────
let isDraggingNew = false;
let tempDragMarker = null;
let pickedLat = null, pickedLng = null;
let selectedTags = [];
let editingId = null;   // null=추가 모드, id=수정 모드

function renderTagToggles() {
  const wrap = document.getElementById('f-tags');
  wrap.innerHTML = TAGS.map(t =>
    `<button type="button" class="tag-toggle ${selectedTags.includes(t.id)?'on':''}" data-tag="${t.id}" onclick="toggleTag('${t.id}')">${t.label}</button>`
  ).join('');
}

function toggleTag(tagId) {
  if (selectedTags.includes(tagId)) selectedTags = selectedTags.filter(t => t !== tagId);
  else selectedTags.push(tagId);
  renderTagToggles();
}

function commentLineRowHtml(value) {
  return `<div class="comment-line-row">
    <input type="text" class="comment-line-input" maxlength="200" value="${esc(value)}" placeholder="맛, 위치, 팁 등 자유롭게" aria-label="코멘트 한 줄" />
    <button type="button" class="comment-line-del" onclick="removeCommentLine(this)" aria-label="줄 삭제">✕</button>
  </div>`;
}
function renderCommentLines(lines) {
  const wrap = document.getElementById('f-comment-lines');
  wrap.innerHTML = (lines && lines.length ? lines : ['']).map(commentLineRowHtml).join('');
}
function addCommentLine() {
  document.getElementById('f-comment-lines').insertAdjacentHTML('beforeend', commentLineRowHtml(''));
  const inputs = document.querySelectorAll('#f-comment-lines .comment-line-input');
  inputs[inputs.length - 1].focus();
}
function removeCommentLine(btn) {
  const wrap = document.getElementById('f-comment-lines');
  const row = btn.closest('.comment-line-row');
  if (wrap.children.length <= 1) { row.querySelector('.comment-line-input').value = ''; return; }
  row.remove();
}
function getCommentLinesValue() {
  return [...document.querySelectorAll('#f-comment-lines .comment-line-input')]
    .map(i => i.value.trim())
    .filter(Boolean)
    .join('\n');
}

function setAddStep(step) {
  document.getElementById('add-step1').style.display = step === 1 ? '' : 'none';
  document.getElementById('add-step2').style.display = step === 2 ? '' : 'none';
  document.getElementById('add-step-badge').textContent = step + '/2';
}

// step1 하단 버튼: 추가 모드는 위치 선택 단계로, 수정 모드는 바로 저장
function primaryStep1() {
  if (editingId) submitEdit();
  else nextAddStep();
}

function nextAddStep() {
  if (!document.getElementById('f-name').value.trim()) { alert('매장명을 입력해주세요.'); return; }
  setAddStep(2);
}

function prevAddStep() { setAddStep(1); }

function openAddModal() {
  if (needMap()) return;
  editingId = null;
  document.getElementById('add-title-text').textContent = '🍽 맛집 추가';
  document.getElementById('add-step-badge').style.display = '';
  document.getElementById('add-next-btn').textContent = '다음: 위치 선택 →';
  selectedTags = [];
  renderTagToggles();
  renderCommentLines([]);
  setAddStep(1);
  document.getElementById('modal-overlay').classList.add('open');
}

let editBaseStamp = '';
// 이미 등록된 정보 수정 (이름/카테고리/메뉴/코멘트/태그). 위치는 '위치 수정'에서 별도 처리
function openEditModal(id) {
  if (readOnly) { toast('정보 수정은 로그인(익명) 활성화 후 가능해요'); return; }
  const p = places.find(x => x.id === id);
  if (!p) return;
  closeIW();
  editingId = id;
  editBaseStamp = p.updated_at || '';   // 이 시점의 버전 — 저장 때 달라져 있으면 그 사이 누가 고친 것
  document.getElementById('f-name').value = p.name || '';
  document.getElementById('f-cat').value = p.cat || 'noodle';
  document.getElementById('f-menu').value = p.menu || '';
  renderCommentLines((p.comment || '').split('\n').map(s => s.trim()).filter(Boolean));
  selectedTags = (p.tags || []).slice();
  renderTagToggles();
  document.getElementById('add-title-text').textContent = '✏️ 정보 수정';
  document.getElementById('add-step-badge').style.display = 'none';
  document.getElementById('add-next-btn').textContent = '저장';
  setAddStep(1);
  document.getElementById('modal-overlay').classList.add('open');
}

async function submitEdit() {
  const id = editingId;
  const p = places.find(x => x.id === id);
  if (!p) { closeAddModal(); return; }
  const name    = document.getElementById('f-name').value.trim();
  const cat     = document.getElementById('f-cat').value;
  const menu    = document.getElementById('f-menu').value.trim();
  const comment = getCommentLinesValue();

  if (!name) { alert('매장명을 입력해주세요.'); return; }
  if (comment.length > MAX_COMMENT) { alert(`코멘트는 합쳐서 ${MAX_COMMENT}자까지 쓸 수 있어요. (현재 ${comment.length}자)`); return; }
  if (readOnly) { toast('정보 수정은 로그인(익명) 활성화 후 가능해요'); return; }

  if (savingPlace) return;   // 연타 방지
  // 수정 창을 열어 둔 사이 다른 사람이 같은 맛집을 고쳤다면(실시간으로 updated_at이 바뀜) 덮어쓰기 전에 확인
  if ((p.updated_at || '') !== editBaseStamp &&
      !confirm('입력하는 사이에 다른 사람이 이 맛집을 수정했어요.\n내 내용으로 덮어쓸까요?\n\n(취소하면 창을 닫고 다시 열어 최신 내용을 확인할 수 있어요)')) return;

  const patch = { name, cat, menu, comment, tags: selectedTags.slice(), updated_at: new Date().toISOString() };
  setSaving(true);
  const { error } = await dbTry(updateDoc(doc(db, 'places', id), patch));
  setSaving(false);
  if (error) { alert('수정 실패: ' + dbErrMsg(error)); return; }

  Object.assign(p, patch);
  updatePlaceUI(p);
  resortList();
  applyFilter();
  closeAddModal();
  setTimeout(() => openInfo(id), 200);
  toast('정보 수정됨 ✏️');
}

function closeAddModal() {
  editingId = null;
  document.getElementById('modal-overlay').classList.remove('open');
  stopAddDrag();
  document.getElementById('f-name').value = '';
  document.getElementById('f-menu').value = '';
  renderCommentLines([]);
  selectedTags = [];
  pickedLat = null; pickedLng = null;
  document.getElementById('pick-hint').textContent = '버튼을 누르면 지도에 드래그 핀이 생깁니다';
  document.getElementById('pick-btn').textContent = '🗺 핀 드래그로 위치 선택';
  document.getElementById('pick-btn').classList.remove('picking');
  setAddStep(1);
}

function startPicking() {
  document.getElementById('modal-overlay').classList.remove('open');
  document.getElementById('pick-btn').classList.add('picking');
  isDraggingNew = true;
  const center = map.getCenter();
  if (tempDragMarker) tempDragMarker.setMap(null);

  tempDragMarker = new naver.maps.Marker({
    position: center, map, draggable: true, cursor: 'grab',
    icon: {
      content: `<div style="width:36px;height:36px;border-radius:50%;background:#2563eb;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 0 0 4px rgba(37,99,235,.3),0 4px 12px rgba(0,0,0,.3);cursor:grab;transition:transform .1s;">📍</div>`,
      anchor: new naver.maps.Point(18, 18)
    }
  });

  naver.maps.Event.addListener(tempDragMarker, 'dragstart', () => { tempDragMarker.getElement().style.transform = 'scale(1.15)'; });
  naver.maps.Event.addListener(tempDragMarker, 'dragend', () => {
    tempDragMarker.getElement().style.transform = '';
    const pos = tempDragMarker.getPosition();
    document.getElementById('pick-hint').textContent = `📍 ${pos.lat().toFixed(6)}, ${pos.lng().toFixed(6)}`;
  });

  document.getElementById('pick-banner-text').textContent = '📍 파란 핀을 드래그해서 위치를 조정하세요';
  document.getElementById('pick-confirm-btn').textContent = '✅ 확인';
  document.getElementById('pick-banner').classList.add('show');
}

function stopAddDrag() {
  isDraggingNew = false;
  if (tempDragMarker) { tempDragMarker.setMap(null); tempDragMarker = null; }
  document.getElementById('pick-banner').classList.remove('show');
}

// 저장 중 중복 클릭 방지 (추가/수정 공용)
let savingPlace = false;
function setSaving(on) {
  savingPlace = on;
  ['add-next-btn', 'add-submit-btn'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = on; });
}

// 같은 이름(500m 이내) 또는 15m 이내에 이미 있는 맛집 — 중복 등록 경고용
const normName = n => String(n || '').toLowerCase().replace(/[\s\-_.·,()]/g, '');
function findSimilarPlace(name, lat, lng) {
  const key = normName(name);
  let best = null;
  for (const p of places) {
    const d = haversine(lat, lng, p.lat, p.lng);
    const same = key && normName(p.name) === key;
    if ((same && d <= 500) || d <= 15) { if (!best || d < best.dist) best = { place: p, dist: d }; }
  }
  return best;
}

async function submitAdd() {
  const name    = document.getElementById('f-name').value.trim();
  const cat     = document.getElementById('f-cat').value;
  const menu    = document.getElementById('f-menu').value.trim();
  const comment = getCommentLinesValue();

  if (!name) { alert('매장명을 입력해주세요.'); return; }
  if (comment.length > MAX_COMMENT) { alert(`코멘트는 합쳐서 ${MAX_COMMENT}자까지 쓸 수 있어요. (현재 ${comment.length}자)`); return; }
  if (!pickedLat || !pickedLng) { alert('위치를 먼저 선택해주세요.'); return; }
  if (readOnly) { toast('추가는 로그인(익명) 활성화 후 가능해요'); return; }
  if (savingPlace) return;   // 연타 방지

  const dup = findSimilarPlace(name, pickedLat, pickedLng);
  if (dup && !confirm(`비슷한 맛집이 이미 있어요.\n\n"${dup.place.name}" (${fmtDist(dup.dist)} 거리)\n\n그래도 추가할까요?`)) return;

  const newPlace = {
    id: 'u' + Date.now() + Math.random().toString(36).slice(2, 6),   // 같은 밀리초에 두 명이 추가해도 ID가 겹치지 않게
    name, cat, lat: pickedLat, lng: pickedLng, menu, comment,
    tags: selectedTags.slice(), added_by: nickname || '익명',
    created_at: new Date().toISOString()   // 최신순 정렬용 (ISO 문자열)
  };

  setSaving(true);
  const { error } = await dbTry(setDoc(doc(db, 'places', newPlace.id), newPlace));
  setSaving(false);
  if (error) { alert('추가 실패: ' + dbErrMsg(error)); return; }

  upsertLocalPlace(newPlace);
  if (myLoc) computeDistances();
  addPlaceToUI(newPlace);
  resortList();
  applyFilter();
  closeAddModal();
  setTimeout(() => openInfo(newPlace.id), 300);
  toast('맛집 추가됨 🍽');
}

// ─────────────────────────────────────────────
// 닉네임
// ─────────────────────────────────────────────
function updateNickBtn() {
  document.getElementById('nick-btn').textContent = '👤 ' + (nickname || '익명');
}

function openNicknameModal() {
  document.getElementById('f-nick').value = nickname || '';
  document.getElementById('nick-cancel').style.display = nickname ? '' : 'none';
  document.getElementById('nick-skip').style.display = nickname ? 'none' : '';
  document.getElementById('nick-overlay').classList.add('open');
  setTimeout(() => document.getElementById('f-nick').focus(), 100);
}

function closeNicknameModal() {
  if (!nickname) return;
  document.getElementById('nick-overlay').classList.remove('open');
}

function skipNickname() {
  localStorage.setItem('matzip_nick_skip', '1');
  document.getElementById('nick-overlay').classList.remove('open');
  toast('익명으로 시작해요 (⚙️ 메뉴에서 언제든 설정 가능)');
}

function saveNickname() {
  const val = document.getElementById('f-nick').value.trim();
  if (!val) { alert('닉네임을 입력해주세요.'); return; }
  nickname = val;
  localStorage.setItem('matzip_nickname', nickname);
  updateNickBtn();
  document.getElementById('nick-overlay').classList.remove('open');
  toast('닉네임: ' + nickname);
}

// ─────────────────────────────────────────────
// 맛집 추천 (룰렛)
// ─────────────────────────────────────────────
let recommendedId = null;
let spinToken = 0;
let isSpinning = false;

function setGotoEnabled(on) {
  const goto = document.getElementById('rec-goto-btn');
  goto.disabled = !on; goto.style.opacity = on ? '1' : '.4';
}

function openRecommendModal() {
  spinToken++;
  isSpinning = false;
  lastRecCat = 'all';
  document.getElementById('rec-result').innerHTML =
    '<div class="rec-empty">위 카테고리를 선택하면<br>룰렛이 주르르륵 돌아갑니다 🎰</div>';
  recommendedId = null;
  setGotoEnabled(false);
  document.querySelectorAll('.rec-cat').forEach(b => b.classList.toggle('active', b.dataset.cat === 'all'));
  document.getElementById('rec-overlay').classList.add('open');
}

function closeRecommendModal() {
  spinToken++;
  isSpinning = false;
  document.getElementById('rec-overlay').classList.remove('open');
}

// 룰렛 가중치 — 베이지안 평균: 표가 적으면 기본 3점 쪽으로 끌어당겨 5점 1표가 4.8점 50표를 이기지 못하게 함
// (평가 없음 = 3점. 표가 쌓일수록 실제 평균에 가까워짐)
const ROULETTE_PRIOR_MEAN = 3, ROULETTE_PRIOR_VOTES = 3;
function rouletteWeight(s) {
  if (!s || !(s.count > 0)) return ROULETTE_PRIOR_MEAN;
  const bayes = (ROULETTE_PRIOR_VOTES * ROULETTE_PRIOR_MEAN + s.average * s.count) / (ROULETTE_PRIOR_VOTES + s.count);
  return Math.max(0.5, bayes);
}
const prefersReducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

async function recommendByCat(cat) {
  if (isSpinning) return;
  lastRecCat = cat;
  document.querySelectorAll('.rec-cat').forEach(b => b.classList.toggle('active', b.dataset.cat === cat));

  let pool = places.filter(p => cat === 'all' || p.cat === cat);

  // 태그 조건
  const tagSel = document.getElementById('rec-tag').value;
  if (tagSel) pool = pool.filter(p => (p.tags || []).includes(tagSel));

  // 내 주변만
  if (document.getElementById('rec-near').checked) {
    try { await ensureMyLocation(); } catch { toast('위치 권한이 필요해요'); }
    if (myLoc) {
      computeDistances();
      const near = pool.filter(p => p._dist != null && p._dist <= 1500);
      if (near.length) pool = near;
      else toast('주변 1.5km 내 맛집이 없어 전체에서 추천해요');
    }
  }

  if (!pool.length) {
    document.getElementById('rec-result').innerHTML =
      '<div class="rec-empty">해당 조건에 맞는 맛집이 없어요 😢</div>';
    recommendedId = null;
    setGotoEnabled(false);
    return;
  }

  // 별점 평균 가중치 랜덤 (평가 없으면 기본 3점, 직전 추천 제외)
  let candidates = pool.length > 1 && recommendedId ? pool.filter(p => p.id !== recommendedId) : pool;
  if (!candidates.length) candidates = pool;
  const weights = candidates.map(p => rouletteWeight(summaries[p.id]));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total, picked = candidates[0];
  for (let i = 0; i < candidates.length; i++) { r -= weights[i]; if (r <= 0) { picked = candidates[i]; break; } }

  spinRoulette(pool, picked);
}

function spinRoulette(pool, picked) {
  const token = ++spinToken;
  isSpinning = true;
  setGotoEnabled(false);
  const resultEl = document.getElementById('rec-result');

  if (prefersReducedMotion()) {   // 움직임 줄이기: 회전 연출 없이 바로 결과
    recommendedId = picked.id;
    renderRecResult(picked);
    setGotoEnabled(true);
    isSpinning = false;
    return;
  }

  const totalDuration = pool.length > 1 ? 2200 : 600;
  let elapsed = 0;
  let delay = 55;

  function frame(p) {
    resultEl.innerHTML =
      `<div class="rec-spin"><div class="rec-spin-name">${catEmoji(p.cat)} ${esc(p.name)}</div></div>` +
      `<div class="rec-spin-cap">두구두구두구…</div>`;
  }

  function tick() {
    if (token !== spinToken) return;
    frame(pool[Math.floor(Math.random() * pool.length)]);
    elapsed += delay;
    if (elapsed >= totalDuration) {
      frame(picked);
      setTimeout(() => {
        if (token !== spinToken) return;
        recommendedId = picked.id;
        renderRecResult(picked);
        celebrate(resultEl);
        setGotoEnabled(true);
        isSpinning = false;
      }, 240);
      return;
    }
    delay = 55 + Math.pow(elapsed / totalDuration, 2) * 260;
    setTimeout(tick, delay);
  }
  tick();
}

function renderRecResult(p) {
  const s = summaries[p.id];
  const ratingHtml = s && s.count > 0
    ? `<div class="rec-rating">${avgStars(s.average)} ${fmtAvg(s.average)}점<span class="cnt">(${s.count}명)</span></div>`
    : `<div class="rec-rating" style="color:var(--muted)">평가 없음</div>`;
  const distHtml = (myLoc && p._dist != null) ? `<div class="rec-dist">📍 내 위치에서 ${fmtDist(p._dist)}</div>` : '';
  const tagsHtml = (p.tags && p.tags.length)
    ? `<div class="rec-tags">${p.tags.map(t => `<span class="rec-tag">${esc(TAG_LABEL[t] || t)}</span>`).join('')}</div>`
    : '';
  document.getElementById('rec-result').innerHTML = `
    <div class="rec-card-reveal">
      <div class="rec-card-head">
        <span class="rec-emoji">${catEmoji(p.cat)}</span>
        <span class="rec-name">${esc(p.name)}</span>
        <span class="rec-cat-tag ${p.cat}">${catLabel(p.cat)}</span>
      </div>
      ${ratingHtml}
      ${distHtml}
      <div class="rec-menu">${esc(p.menu || '')}</div>
      ${tagsHtml}
      ${p.comment ? `<div class="rec-comment">${commentLinesHtml(p.comment)}</div>` : ''}
      <button class="btn-cancel" style="width:100%;margin-top:10px;" onclick="respinRoulette()">🔁 다시 돌리기</button>
    </div>`;
}

function respinRoulette() {
  if (!isSpinning) recommendByCat(lastRecCat);
}

// 당첨 컨페티 + 햅틱
function celebrate(container) {
  if (prefersReducedMotion()) return;   // 움직임 줄이기: 컨페티·진동 생략
  if (navigator.vibrate) { try { navigator.vibrate(60); } catch (e) {} }
  const colors = ['#e85d26', '#f6a623', '#2c7a4b', '#7b5ea7', '#2563eb'];
  for (let i = 0; i < 18; i++) {
    const s = document.createElement('span');
    s.className = 'confetti';
    s.style.left = (8 + Math.random() * 84) + '%';
    s.style.background = colors[i % colors.length];
    s.style.animationDelay = (Math.random() * .25) + 's';
    container.appendChild(s);
    setTimeout(() => s.remove(), 1600);
  }
}

function gotoRecommend() {
  if (!recommendedId) return;
  const id = recommendedId;
  if (activeFilter !== 'all') {
    const p = places.find(x => x.id === id);
    if (p && p.cat !== activeFilter) filterMarkers('all');
  }
  activeTagFilter = null;
  favOnly = false;    // 찜 필터가 켜진 채로 찜하지 않은 곳이 추천되면 마커가 숨겨져 있으므로 함께 해제
  renderTagFilters();
  document.getElementById('search-input').value = '';
  applyFilter();
  closeRecommendModal();
  setTimeout(() => openInfo(id), 250);
}

// ─────────────────────────────────────────────
// 길찾기 / 공유 / 찜
// ─────────────────────────────────────────────
function openDirections(id) {
  const p = places.find(x => x.id === id);
  if (!p) return;
  const url = `https://map.naver.com/p/directions/-/${p.lng},${p.lat},${encodeURIComponent(p.name)}/-/walk`;
  window.open(url, '_blank', 'noopener');
}

async function copyShareLink(id) {
  const url = `${location.origin}${location.pathname}?place=${encodeURIComponent(id)}`;
  try { await navigator.clipboard.writeText(url); toast('공유 링크 복사됨 🔗'); }
  catch { prompt('아래 링크를 복사하세요', url); }
}

function toggleFav(id) {
  if (favs.has(id)) favs.delete(id); else favs.add(id);
  localStorage.setItem('matzip_favs', JSON.stringify([...favs]));
  const p = places.find(x => x.id === id);
  if (p) updatePlaceUI(p);
  if (favOnly) applyFilter();
  toast(favs.has(id) ? '찜 추가 ❤️' : '찜 해제');
}

function toggleFavFilter() {
  favOnly = !favOnly;
  renderTagFilters();
  applyFilter();
}

// ─────────────────────────────────────────────
// 최근 본 맛집
// ─────────────────────────────────────────────
function pushRecent(id) {
  recent = [id, ...recent.filter(x => x !== id)].slice(0, 3);
  localStorage.setItem('matzip_recent', JSON.stringify(recent));
  renderRecent();
}

function renderRecent() {
  const strip = document.getElementById('recent-strip');
  const items = recent.map(id => places.find(p => p.id === id)).filter(Boolean);
  if (!items.length) { strip.style.display = 'none'; return; }
  strip.style.display = '';
  document.getElementById('recent-chips').innerHTML = items.map(p =>
    `<button class="recent-chip" data-rid="${esc(p.id)}">${catEmoji(p.cat)} ${esc(p.name)}</button>`
  ).join('');
}

document.getElementById('recent-chips').addEventListener('click', e => {
  const b = e.target.closest('[data-rid]');
  if (b) openInfo(b.dataset.rid);
});

// 인포윈도우 버튼 공용 핸들러 (id를 onclick 문자열에 넣지 않음)
// 처리한 이벤트는 stopPropagation으로 중복 실행 방지
function handleActionClick(e) {
  const star = e.target.closest('.star[data-id]');
  if (star) { e.stopPropagation(); setRating(star.dataset.id, parseInt(star.dataset.n)); return; }
  const btn = e.target.closest('[data-action][data-id]');
  if (!btn) return;
  e.stopPropagation();
  const { action, id } = btn.dataset;
  if (action === 'move') startMovePlace(id);
  else if (action === 'edit') openEditModal(id);
  else if (action === 'del') deletePlace(id);
  else if (action === 'nav') openDirections(id);
  else if (action === 'share') copyShareLink(id);
  else if (action === 'fav') toggleFav(id);
  else if (action === 'more') {
    const more = btn.closest('.iw')?.querySelector('.iw-more');
    if (more) more.style.display = more.style.display === 'none' ? 'flex' : 'none';
  }
}
function handleStarKeydown(e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const star = e.target && e.target.closest && e.target.closest('.star[data-id]');
  if (star) { e.preventDefault(); e.stopPropagation(); setRating(star.dataset.id, parseInt(star.dataset.n)); }
}

// 네이버 지도는 인포윈도우 내부 클릭의 전파를 차단하므로,
// document 위임만으로는 버튼이 동작하지 않음 → 콘텐츠 요소에 직접 바인딩
function buildIwElement(p) {
  const el = document.createElement('div');
  el.innerHTML = buildIwContent(p);
  el.addEventListener('click', handleActionClick);
  el.addEventListener('keydown', handleStarKeydown);
  return el;
}

// 인포윈도우 밖(다른 동적 영역) 대비 폴백
document.addEventListener('click', handleActionClick);
document.addEventListener('keydown', handleStarKeydown);

// ─────────────────────────────────────────────
// 고정 위치 (빠른 이동 북마크)
// ─────────────────────────────────────────────
const DEFAULT_FIXED = [
  { id: 'f-oyc', name: 'OYC (용산)',     lat: 37.5501, lng: 126.9712 },  // 한강대로 372, 동자동
  { id: 'f-wst', name: 'WST 본사 (강남)', lat: 37.5060, lng: 127.0265 },  // 강남대로112길 29, 논현동
];

function loadFixed() {
  let arr = null;
  try { arr = JSON.parse(localStorage.getItem('matzip_fixed')); } catch { arr = null; }
  if (!Array.isArray(arr)) {              // 최초 1회 기본값 시드
    arr = DEFAULT_FIXED.map(f => ({ ...f }));
    localStorage.setItem('matzip_fixed', JSON.stringify(arr));
    return arr;
  }
  return normalizeFixed(arr);             // 깨진 항목이 있어도 초기화가 죽지 않게 걸러냄
}
let fixedList = loadFixed();
function saveFixedList() { localStorage.setItem('matzip_fixed', JSON.stringify(fixedList)); }

let fixedHighlight = null;
let fixedPickMode = null;   // { mode:'add', name } | { mode:'reset', id }

function renderFixed() {
  const el = document.getElementById('fixed-list');
  el.innerHTML = fixedList.length
    ? fixedList.map(f => `
        <div class="fixed-item">
          <button class="fixed-jump" data-fx="jump" data-fid="${esc(f.id)}">📍 ${esc(f.name)}</button>
          <button class="fixed-reset" data-fx="reset" data-fid="${esc(f.id)}" title="현재 지도 중심으로 위치 변경" aria-label="위치 변경">🎯</button>
          <button class="fixed-del" data-fx="del" data-fid="${esc(f.id)}" title="삭제" aria-label="삭제">🗑</button>
        </div>`).join('')
    : '<div class="fixed-empty">저장된 위치가 없어요</div>';
  // 기본 위치가 하나라도 빠졌으면 복원 버튼 노출
  const missDefault = DEFAULT_FIXED.some(d => !fixedList.find(f => f.id === d.id));
  document.getElementById('fixed-restore').style.display = missDefault ? '' : 'none';
}

function toggleFixedPanel(force) {
  const p = document.getElementById('fixed-panel');
  const open = typeof force === 'boolean' ? force : !p.classList.contains('open');
  p.classList.toggle('open', open);
  if (open) { renderFixed(); cancelAddFixed(); }
}

function jumpToFixed(id) {
  const f = fixedList.find(x => x.id === id);
  if (!f) return;
  const pos = new naver.maps.LatLng(f.lat, f.lng);
  map.setZoom(17);
  map.panTo(pos);
  if (fixedHighlight) fixedHighlight.setMap(null);
  fixedHighlight = new naver.maps.Marker({
    position: pos, map,
    icon: { content: `<div style="font-size:30px;filter:drop-shadow(0 2px 4px rgba(0,0,0,.4));animation:bowlBounce .6s ease-in-out 2;">📌</div>`, anchor: new naver.maps.Point(15, 30) }
  });
  const hl = fixedHighlight;
  setTimeout(() => { if (hl) hl.setMap(null); if (fixedHighlight === hl) fixedHighlight = null; }, 3000);
  toast(`📍 ${f.name}(으)로 이동`);
  if (window.matchMedia('(max-width: 640px)').matches) toggleFixedPanel(false);
}

function showAddFixed() {
  document.getElementById('fixed-add-form').style.display = 'flex';
  document.getElementById('fixed-add-btn').style.display = 'none';
  document.getElementById('fixed-name').value = '';
  setTimeout(() => document.getElementById('fixed-name').focus(), 50);
}
function cancelAddFixed() {
  document.getElementById('fixed-add-form').style.display = 'none';
  document.getElementById('fixed-add-btn').style.display = '';
}

function startFixedPick() {
  if (needMap()) return;
  const name = document.getElementById('fixed-name').value.trim();
  if (!name) { alert('이름을 입력해주세요.'); return; }
  beginFixedPickMode({ mode: 'add', name });
}
function resetFixedPos(id) {
  const f = fixedList.find(x => x.id === id);
  if (!f) return;
  map.panTo(new naver.maps.LatLng(f.lat, f.lng));
  beginFixedPickMode({ mode: 'reset', id });
}

function beginFixedPickMode(m) {
  fixedPickMode = m;
  toggleFixedPanel(false);
  document.getElementById('center-cross').classList.add('show');
  const label = m.mode === 'add'
    ? `📌 지도를 옮겨 "${m.name}" 위치를 맞추세요`
    : `🎯 지도를 옮겨 위치를 다시 맞추세요`;
  document.getElementById('fixed-banner-text').textContent = label;
  document.getElementById('fixed-banner').classList.add('show');
}

function endFixedPickMode() {
  fixedPickMode = null;
  document.getElementById('center-cross').classList.remove('show');
  document.getElementById('fixed-banner').classList.remove('show');
}

function confirmFixedPick() {
  if (!fixedPickMode) return;
  const c = map.getCenter();
  const lat = c.lat(), lng = c.lng();
  if (fixedPickMode.mode === 'add') {
    fixedList.push({ id: 'u' + Date.now(), name: fixedPickMode.name, lat, lng });
    toast('고정 위치 추가됨 📌');
  } else {
    const f = fixedList.find(x => x.id === fixedPickMode.id);
    if (f) { f.lat = lat; f.lng = lng; }
    toast('위치 변경됨 🎯');
  }
  saveFixedList();
  endFixedPickMode();
  toggleFixedPanel(true);
}
function cancelFixedPick() { endFixedPickMode(); toggleFixedPanel(true); }

function deleteFixedNow(id) {
  fixedList = fixedList.filter(x => x.id !== id);
  saveFixedList();
  renderFixed();
  toast('고정 위치 삭제됨');
}

function restoreDefaultFixed() {
  DEFAULT_FIXED.forEach(d => { if (!fixedList.find(f => f.id === d.id)) fixedList.push({ ...d }); });
  saveFixedList();
  renderFixed();
  toast('기본 위치 복원됨');
}

// 고정 패널 버튼 위임
document.getElementById('fixed-list').addEventListener('click', e => {
  const b = e.target.closest('[data-fx][data-fid]');
  if (!b) return;
  const { fx, fid } = b.dataset;
  if (fx === 'jump') jumpToFixed(fid);
  else if (fx === 'reset') resetFixedPos(fid);
  else if (fx === 'del') {
    // 2탭 확인: 첫 탭에 "확인?"으로 바뀌고, 2.5초 내 다시 탭하면 삭제
    if (b.dataset.armed) { deleteFixedNow(fid); return; }
    b.dataset.armed = '1';
    b.textContent = '확인?';
    b.style.borderColor = 'var(--danger)'; b.style.color = 'var(--danger)'; b.style.fontSize = '10px';
    setTimeout(() => {
      if (!b.isConnected) return;
      delete b.dataset.armed;
      b.textContent = '🗑'; b.style.borderColor = ''; b.style.color = ''; b.style.fontSize = '';
    }, 2500);
  }
});
// 패널 바깥 클릭 시 닫기
document.addEventListener('click', e => {
  const p = document.getElementById('fixed-panel');
  if (p.classList.contains('open') && !e.target.closest('#fixed-ctrl')) toggleFixedPanel(false);
});

// ─────────────────────────────────────────────
// 데이터 내보내기 / 가져오기 (백업)
// ─────────────────────────────────────────────
function exportData() {
  const data = {
    exportedAt: new Date().toISOString(),
    places, summaries,
    favs: [...favs], fixed: fixedList, nickname
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  a.download = `matzip-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('백업 파일 다운로드 📦');
}

async function importData(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    // 개인 데이터(찜·고정 위치·닉네임)만 복원 — 내보낸 places/summaries는 참고용 사본이고 DB가 원본이라 복원하지 않음
    if (Array.isArray(j.favs)) { favs = new Set(j.favs.filter(x => typeof x === 'string')); localStorage.setItem('matzip_favs', JSON.stringify([...favs])); }
    if (Array.isArray(j.fixed)) { fixedList = normalizeFixed(j.fixed); saveFixedList(); renderFixed(); }
    if (typeof j.nickname === 'string' && j.nickname.trim()) {
      nickname = j.nickname.trim().slice(0, 20);
      localStorage.setItem('matzip_nickname', nickname);
      updateNickBtn();
    }
    renderAll();
    toast('가져오기 완료 (찜·고정 위치·닉네임)');
  } catch { toast('가져오기 실패: 파일 형식 오류'); }
  input.value = '';
  toggleMenu(false);
}

// ─────────────────────────────────────────────
// 지도 유형 (일반/위성)
// ─────────────────────────────────────────────
function applyMapType(t) {
  localStorage.setItem('matzip_maptype', t);
  try {
    if (map.setMapTypeId && naver.maps.MapTypeId)
      map.setMapTypeId(t === 'sat' ? (naver.maps.MapTypeId.HYBRID || naver.maps.MapTypeId.NORMAL) : naver.maps.MapTypeId.NORMAL);
  } catch (e) {}
  const b = document.getElementById('maptype-btn');
  if (b) b.textContent = t === 'sat' ? '🗺 일반 지도' : '🛰 위성 지도';
}
function toggleMapType() {
  const cur = localStorage.getItem('matzip_maptype') === 'sat' ? 'sat' : 'normal';
  applyMapType(cur === 'sat' ? 'normal' : 'sat');
}

// ─────────────────────────────────────────────
// 레이어(모달·인포윈도우) — 뒤로가기 연동 + 포커스 관리
// ─────────────────────────────────────────────
const OVERLAY_IDS = ['modal-overlay', 'del-overlay', 'rec-overlay', 'nick-overlay'];
const overlayEl = id => document.getElementById(id);
const isOverlayOpen = id => overlayEl(id).classList.contains('open');

// 가장 위의 레이어 하나를 닫는다. 닫았으면 true (필수 닉네임 모달처럼 못 닫는 건 false)
function closeTopLayer({ includeInfo = true } = {}) {
  if (isOverlayOpen('rec-overlay')) { closeRecommendModal(); return true; }
  if (isOverlayOpen('modal-overlay')) { closeAddModal(); return true; }
  if (isOverlayOpen('del-overlay')) { cancelDelete(); return true; }
  if (nickname && isOverlayOpen('nick-overlay')) { closeNicknameModal(); return true; }
  if (includeInfo && openIW) { closeIW(); clearActiveMarker(); return true; }
  return false;
}

// 레이어가 하나라도 열려 있는 동안 history 항목을 1개 유지 → 뒤로가기(안드로이드 제스처 포함)가 페이지 이탈 대신 레이어를 닫음
let layerPushed = false, ignorePops = 0;
function hasOpenLayer() { return !!openIW || OVERLAY_IDS.some(isOverlayOpen); }
function syncLayers() {
  const any = hasOpenLayer();
  if (any && !layerPushed) {
    try { history.pushState({ matzipLayer: true }, '', location.href); layerPushed = true; } catch (e) {}
  } else if (!any && layerPushed) {
    layerPushed = false;
    if (history.state && history.state.matzipLayer) { ignorePops++; history.back(); }   // 코드로 닫았으면 쌓아둔 항목도 제거
  }
}
window.addEventListener('popstate', () => {
  if (ignorePops > 0) { ignorePops--; return; }   // 우리가 호출한 history.back()
  if (!layerPushed) return;                        // 레이어와 무관한 이동
  layerPushed = false;                             // 브라우저가 항목을 이미 소비함
  closeTopLayer();
  syncLayers();                                    // 아직 열린 레이어가 남아 있으면 항목을 다시 쌓음
});

// 모달: 열리면 모달로 포커스를 옮기고, 닫히면 열기 전 위치로 되돌림 + Tab 포커스를 모달 안에 가둠
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let returnFocusEl = null;
const wasOpen = {};
function topOpenOverlay() { return OVERLAY_IDS.map(overlayEl).filter(el => el.classList.contains('open')).pop() || null; }
function onOverlayClassChange(el) {
  const open = el.classList.contains('open');
  if (open === !!wasOpen[el.id]) return;
  wasOpen[el.id] = open;
  if (open) {
    if (!returnFocusEl && document.activeElement && document.activeElement !== document.body) returnFocusEl = document.activeElement;
    const modal = el.querySelector('.modal');
    if (modal) modal.focus({ preventScroll: true });
  } else if (!topOpenOverlay()) {
    const back = returnFocusEl; returnFocusEl = null;
    const ae = document.activeElement;
    if (back && back.isConnected && (!ae || ae === document.body || el.contains(ae))) { try { back.focus({ preventScroll: true }); } catch (e) {} }
  }
  syncLayers();
}
const overlayObserver = new MutationObserver(muts => muts.forEach(m => onOverlayClassChange(m.target)));
OVERLAY_IDS.forEach(id => overlayObserver.observe(overlayEl(id), { attributes: true, attributeFilter: ['class'] }));
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const ov = topOpenOverlay();
  if (!ov) return;
  const modal = ov.querySelector('.modal');
  const items = [...ov.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
  if (!items.length) { e.preventDefault(); if (modal) modal.focus(); return; }
  const first = items[0], last = items[items.length - 1], ae = document.activeElement;
  if (!ov.contains(ae) || (!e.shiftKey && ae === last) || (e.shiftKey && (ae === first || ae === modal))) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
});

// ─────────────────────────────────────────────
// 키보드 단축키 (데스크톱): / 검색, R 룰렛, Esc 닫기
// ─────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (closeTopLayer({ includeInfo: false })) return;
    if (document.getElementById('menu-pop').classList.contains('open')) { toggleMenu(false); return; }
    if (document.getElementById('fixed-panel').classList.contains('open')) { toggleFixedPanel(false); return; }
    if (openIW) { closeIW(); clearActiveMarker(); }
    return;
  }
  if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return;
  if (e.key === '/') { e.preventDefault(); document.getElementById('search-input').focus(); }
  else if (e.key === 'r' || e.key === 'R') openRecommendModal();
});

// ─────────────────────────────────────────────
// 로컬 캐시 (재방문 즉시 렌더 + 오프라인 폴백)
// ─────────────────────────────────────────────
function saveCache() {
  try { localStorage.setItem('matzip_cache', JSON.stringify({ t: Date.now(), places, summaries })); } catch (e) {}
}
function loadCacheData() {
  try {
    const c = JSON.parse(localStorage.getItem('matzip_cache'));
    if (c && Array.isArray(c.places)) {
      const ps = normalizePlaces(c.places);
      if (ps.length) return { ...c, places: ps, summaries: normalizeSummaries(c.summaries) };
    }
  } catch (e) {}
  return null;
}

// ─────────────────────────────────────────────
// 다크모드 / 모바일 시트
// ─────────────────────────────────────────────
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('matzip_theme', t);
  const b = document.getElementById('theme-btn');
  if (b) b.textContent = t === 'dark' ? '☀️ 라이트 모드' : '🌙 다크 모드';
}

// 설정(⚙️) 메뉴
function toggleMenu(force) {
  const m = document.getElementById('menu-pop');
  const open = typeof force === 'boolean' ? force : !m.classList.contains('open');
  m.classList.toggle('open', open);
}
document.addEventListener('click', e => {
  const m = document.getElementById('menu-pop');
  if (m.classList.contains('open') && !e.target.closest('#menu-pop, #settings-btn')) m.classList.remove('open');
});
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}
let suppressSheetClickUntil = 0;   // 드래그 직후 탭 토글 방지

function toggleSheet() {
  if (Date.now() < suppressSheetClickUntil) return;
  const sb = document.getElementById('sidebar');
  if (sb.classList.contains('expanded') || sb.classList.contains('half')) sb.classList.remove('expanded', 'half');
  else sb.classList.add('expanded');
}
function onSidebarHeaderClick(e) {
  // 모바일에서 헤더(정렬버튼 제외) 클릭 시 시트 토글
  if (window.matchMedia('(max-width: 640px)').matches) toggleSheet();
}

// 시트 드래그 제스처: 손잡이/헤더를 끌어서 접힘·반열림·전체열림 스냅
(function initSheetDrag() {
  const sb = document.getElementById('sidebar');
  let startY = null, startPos = 0, curY = 0, moved = false, collapsedY = 0, halfY = 0;
  function positions() {
    const h = sb.offsetHeight;
    collapsedY = h - 96;
    halfY = Math.round(h * 0.5);
  }
  function currentY() {
    if (sb.classList.contains('expanded')) return 0;
    if (sb.classList.contains('half')) return halfY;
    return collapsedY;
  }
  function onStart(e) {
    if (!window.matchMedia('(max-width: 640px)').matches) return;
    positions();
    startY = e.touches[0].clientY;
    startPos = curY = currentY();
    moved = false;
    sb.style.transition = 'none';
  }
  function onMove(e) {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (Math.abs(dy) > 8) moved = true;
    curY = Math.min(collapsedY, Math.max(0, startPos + dy));
    sb.style.transform = `translateY(${curY}px)`;
  }
  function onEnd() {
    if (startY === null) return;
    sb.style.transition = '';
    sb.style.transform = '';
    sb.classList.remove('expanded', 'half');
    const dFull = Math.abs(curY), dHalf = Math.abs(curY - halfY), dCol = Math.abs(curY - collapsedY);
    if (dFull <= dHalf && dFull <= dCol) sb.classList.add('expanded');
    else if (dHalf <= dCol) sb.classList.add('half');
    startY = null;
    if (moved) suppressSheetClickUntil = Date.now() + 400;
  }
  [document.querySelector('.sheet-handle'), document.querySelector('.sidebar-header')].forEach(g => {
    if (!g) return;
    g.addEventListener('touchstart', onStart, { passive: true });
    g.addEventListener('touchmove', onMove, { passive: true });
    g.addEventListener('touchend', onEnd);
  });
  // 스크린리더용: 시트가 펼쳐졌는지 손잡이 버튼(aria-expanded)에 반영
  const handle = document.getElementById('sheet-handle');
  if (handle) {
    const sync = () => handle.setAttribute('aria-expanded', String(sb.classList.contains('expanded') || sb.classList.contains('half')));
    new MutationObserver(sync).observe(sb, { attributes: true, attributeFilter: ['class'] });
    sync();
  }
})();

// ─────────────────────────────────────────────
// 데이터 로드
// ─────────────────────────────────────────────
// places 배열에 실제로 저장된 객체를 돌려준다 (기존 항목은 병합하면서 새 객체가 되므로,
// _dist 같은 파생값은 입력 p가 아니라 반환값에 붙여야 정렬이 최신 값을 본다)
function upsertLocalPlace(p) {
  const i = places.findIndex(x => x.id === p.id);
  if (i >= 0) { places[i] = { ...places[i], ...p }; return places[i]; }
  places.push(p);
  return p;
}

async function loadPlaces() {
  try {
    // orderBy('created_at')를 쓰지 않는다 — created_at이 없는 문서가 쿼리에서 통째로 빠지기 때문. 정렬은 클라이언트에서.
    const snap = await getDocs(collection(db, 'places'));
    places = snap.docs.map(d => normalizePlace(d.data(), d.id)).filter(Boolean)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return true;
  } catch (error) {
    console.error('places load error', error);
    if (!places.length) places = JSON.parse(JSON.stringify(DEFAULT_PLACES));
    return false;   // 호출한 쪽이 좋은 캐시를 덮어쓰지 않도록 실패를 알림
  }
}

// 평균·개수는 DB에 저장하지 않고 ratings 문서에서 클라이언트가 계산
function recomputeSummary(placeId) {
  let sum = 0, count = 0;
  for (const r of Object.values(ratingDocs)) {
    if (r.place_id === placeId) { sum += Number(r.score) || 0; count++; }
  }
  if (count) summaries[placeId] = { average: sum / count, count };
  else delete summaries[placeId];
}

function rebuildSummaries() {
  const agg = {};
  for (const r of Object.values(ratingDocs)) {
    const a = agg[r.place_id] || (agg[r.place_id] = { sum: 0, count: 0 });
    a.sum += Number(r.score) || 0; a.count++;
  }
  summaries = {};
  for (const [pid, a] of Object.entries(agg)) summaries[pid] = { average: a.sum / a.count, count: a.count };
}

function rebuildMyRatings() {
  myRatings = {};
  if (!currentUserId) return;
  for (const r of Object.values(ratingDocs)) {
    if (r.user_id === currentUserId) myRatings[r.place_id] = r.score;
  }
}

async function loadSummaries() {
  try {
    const snap = await getDocs(collection(db, 'ratings'));
    const docs = {};
    snap.forEach(d => { docs[d.id] = d.data(); });
    ratingDocs = docs;
  } catch (error) {
    console.error('ratings load error', error);
    return false;   // 실패하면 캐시된 별점 요약(summaries)을 그대로 둔다 (빈 값으로 덮어쓰지 않음)
  }
  rebuildSummaries();
  rebuildMyRatings();   // 로그인이 먼저 끝났다면 내 별점도 여기서 채움
  return true;
}

// ─────────────────────────────────────────────
// 실시간 — 증분 반영
// ─────────────────────────────────────────────
function onPlacesChange(payload) {
  const ev = payload.eventType || payload.type;
  if (ev === 'INSERT' || ev === 'UPDATE') {
    const incoming = normalizePlace(payload.new);
    if (!incoming) {
      // 형식이 깨진 문서: 새로고침하면 어차피 목록에서 빠지므로, 수정으로 깨진 경우 로컬 사본도 지워 화면을 일치시킴
      console.warn('형식이 잘못된 맛집 문서를 건너뜀', payload.new && payload.new.id);
      const badId = payload.new && payload.new.id;
      if (ev === 'UPDATE' && badId && places.some(x => x.id === badId)) removePlaceLocal(badId);
      return;
    }
    const p = upsertLocalPlace(incoming);   // 병합·저장된 객체 (정렬이 보는 places[] 항목)
    if (myLoc) p._dist = haversine(myLoc.lat, myLoc.lng, p.lat, p.lng);
    if (markerMap[p.id]) updatePlaceUI(p); else addPlaceToUI(p);
    resortList();
    applyFilter();
  } else if (ev === 'DELETE') {
    const id = payload.old && payload.old.id;
    if (!id) return;
    removePlaceLocal(id);
  }
}
function removePlaceLocal(id) {
  places = places.filter(x => x.id !== id);
  removePlaceFromUI(id);
  updateCountLabel();
}

// payload: { eventType, new:{id,...}, old:{id} } — 별점 문서 변경을 로컬 상태에 반영
function onRatingsChange(payload) {
  const ev = payload.eventType || payload.type;
  const row = payload.new || payload.old;
  const placeId = row && row.place_id;
  const rid = row && row.id;
  if (!placeId || !rid) return;
  if (ev === 'DELETE') delete ratingDocs[rid];
  else ratingDocs[rid] = { place_id: row.place_id, user_id: row.user_id, score: row.score };
  if (ev !== 'DELETE' && row.user_id === currentUserId) myRatings[placeId] = row.score;
  else if (ev === 'DELETE' && row.user_id === currentUserId) delete myRatings[placeId];
  recomputeSummary(placeId);
  refreshRatingUI(placeId);
}

const FS_EVENT = { added: 'INSERT', modified: 'UPDATE', removed: 'DELETE' };

// 맛집 한 건이 로컬과 달라졌는지
const PLACE_FIELDS = ['name', 'cat', 'lat', 'lng', 'menu', 'comment', 'added_by', 'created_at', 'updated_at'];
function placeChanged(a, b) {
  return PLACE_FIELDS.some(k => a[k] !== b[k]) || JSON.stringify(a.tags) !== JSON.stringify(b.tags);
}

// 구독 첫 스냅샷 = 서버의 현재 전체 상태. 초기 getDocs와 구독 시작 사이에 생긴 추가·수정·삭제를 여기서 따라잡는다.
// (캐시에서 온 스냅샷(오프라인)은 '없다'는 증거가 못 되므로 삭제 대조는 건너뜀)
function reconcilePlaces(snap) {
  const seen = new Set();
  snap.docs.forEach(d => {
    const n = normalizePlace(d.data(), d.id);
    if (!n) { if (places.some(p => p.id === d.id)) removePlaceLocal(d.id); return; }
    seen.add(n.id);
    const cur = places.find(p => p.id === n.id);
    if (!cur) onPlacesChange({ eventType: 'INSERT', new: n });
    else if (placeChanged(cur, n)) onPlacesChange({ eventType: 'UPDATE', new: n });
  });
  if (!(snap.metadata && snap.metadata.fromCache)) {
    places.filter(p => !seen.has(p.id)).forEach(p => removePlaceLocal(p.id));
  }
}

function reconcileRatings(snap) {
  const next = {};
  snap.docs.forEach(d => { const r = d.data(); next[d.id] = { place_id: r.place_id, user_id: r.user_id, score: r.score }; });
  const fromCache = !!(snap.metadata && snap.metadata.fromCache);
  const beforeSum = summaries, beforeMine = myRatings;
  ratingDocs = fromCache ? { ...ratingDocs, ...next } : next;
  rebuildSummaries();
  rebuildMyRatings();
  const ids = new Set([...Object.keys(beforeSum), ...Object.keys(summaries), ...Object.keys(beforeMine), ...Object.keys(myRatings)]);
  ids.forEach(pid => {
    const a = beforeSum[pid], b = summaries[pid];
    const sumDiff = !a !== !b || (a && b && (a.average !== b.average || a.count !== b.count));
    if (sumDiff || beforeMine[pid] !== myRatings[pid]) refreshRatingUI(pid);
  });
}

function subscribeRealtime() {
  let firstPlaces = true, firstRatings = true;
  onSnapshot(collection(db, 'places'), snap => {
    if (firstPlaces) { firstPlaces = false; reconcilePlaces(snap); return; }
    snap.docChanges().forEach(ch => {
      const row = { ...ch.doc.data(), id: ch.doc.id };
      onPlacesChange({ eventType: FS_EVENT[ch.type], new: ch.type === 'removed' ? null : row, old: { id: ch.doc.id } });
    });
  }, e => console.warn('places 실시간 구독 오류', e));

  onSnapshot(collection(db, 'ratings'), snap => {
    if (firstRatings) { firstRatings = false; reconcileRatings(snap); return; }
    snap.docChanges().forEach(ch => {
      const row = { ...ch.doc.data(), id: ch.doc.id };
      onRatingsChange({ eventType: FS_EVENT[ch.type], new: ch.type === 'removed' ? null : row, old: row });
    });
  }, e => console.warn('ratings 실시간 구독 오류', e));
}

// ─────────────────────────────────────────────
// 익명 로그인
// ─────────────────────────────────────────────
async function signIn() {
  await auth.authStateReady();           // 저장된 세션 복원 대기
  if (auth.currentUser) { currentUserId = auth.currentUser.uid; return; }
  const cred = await signInAnonymously(auth);
  currentUserId = cred.user?.uid || null;
  if (!currentUserId) readOnly = true;
}

// ─────────────────────────────────────────────
// 초기화
// ─────────────────────────────────────────────
function hideLoading() {
  document.getElementById('loading').style.display = 'none';
  window.__matzipReady = true;   // index.html의 '로딩이 멈췄을 때' 안내 타이머가 참고
}

async function init() {
  renderTagFilters();
  renderFixed();
  renderRecent();
  updateNickBtn();
  applyMapType(localStorage.getItem('matzip_maptype') === 'sat' ? 'sat' : 'normal');
  document.getElementById('rec-tag').innerHTML =
    '<option value="">🏷 태그 무관 (전체)</option>' + TAGS.map(t => `<option value="${t.id}">${t.label}</option>`).join('');
  applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

  if (!nickname && !localStorage.getItem('matzip_nick_skip')) openNicknameModal();

  // 1) 캐시가 있으면 즉시 렌더 (재방문 체감 속도 + 오프라인 폴백)
  const cached = loadCacheData();
  if (cached) {
    places = cached.places;
    summaries = cached.summaries || {};
    renderAll();
    hideLoading();
  }

  // 2) 데이터 로드는 인증과 병렬 시작 (places 읽기는 로그인 불필요)
  const dataPromise = Promise.all([loadPlaces(), loadSummaries()]).then(([placesOk, ratingsOk]) => {
    if (placesOk && ratingsOk) saveCache();   // 하나라도 실패하면 기존 캐시(좋은 데이터)를 덮어쓰지 않음
    renderAll();
    hideLoading();
  }).catch(e => {
    console.warn('데이터 로드 실패', e);
    hideLoading();
  });

  // 3) 익명 로그인 (실패해도 읽기는 가능)
  try { await signIn(); }
  catch (e) {
    console.warn('익명 로그인 실패 — 읽기 전용 모드', e);
    readOnly = true;
    toast(sdkFailed ? '서버에 연결할 수 없어요 — 저장된 목록만 보여드려요' : '읽기 전용 모드 (익명 로그인 비활성)');
  }

  // 4) 데이터까지 준비되면 내 별점 반영 (열려 있는 팝업만 갱신)
  await dataPromise;
  rebuildMyRatings();
  if (openPlaceId) refreshRatingUI(openPlaceId);
  subscribeRealtime();

  // 공유 딥링크 (?place=id)
  const deepId = new URLSearchParams(location.search).get('place');
  if (deepId && markerMap[deepId]) setTimeout(() => openInfo(deepId), 300);

  // PWA 서비스워커 + 업데이트 감지
  if ('serviceWorker' in navigator) {
    try { await registerSW(); }
    catch (e) { console.warn('SW 등록 실패', e); }
  }
}

// ─────────────────────────────────────────────
// 업데이트 알림 (새 배포 감지 → 팝업)
// ─────────────────────────────────────────────
let waitingSW = null;
let updateAccepted = false;   // '업데이트' 승인 시에만 리로드 (최초 설치 controllerchange 오작동 방지)

function showUpdateBanner(worker) {
  waitingSW = worker;
  document.getElementById('update-banner').classList.add('show');
}

function applyUpdate() {
  document.getElementById('update-banner').classList.remove('show');
  updateAccepted = true;
  if (waitingSW) waitingSW.postMessage({ type: 'SKIP_WAITING' });
}

function dismissUpdate() {
  document.getElementById('update-banner').classList.remove('show');
}

async function registerSW() {
  const reg = await navigator.serviceWorker.register('sw.js');

  // 이미 대기 중인 새 버전이 있으면 즉시 알림
  if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg.waiting);

  // 새 버전이 설치되는 순간 감지
  reg.addEventListener('updatefound', () => {
    const nw = reg.installing;
    if (!nw) return;
    nw.addEventListener('statechange', () => {
      if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(nw);
    });
  });

  // 업데이트 승인 → 새 워커 활성화 → 자동 새로고침
  // (최초 설치 시 clients.claim()으로도 controllerchange가 발생하므로 승인 여부 확인)
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateAccepted || reloading) return;
    reloading = true;
    location.reload();
  });

  // 탭을 오래 열어둔 사용자도 감지: 탭 복귀 시 + 30분마다 체크
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) reg.update().catch(() => {});
  });
  setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
}

// ─────────────────────────────────────────────
// 전역 핸들러 등록 (onclick용)
// ─────────────────────────────────────────────
Object.assign(window, {
  filterMarkers, filterByTag, onSearchInput, openInfo, setRating, deletePlace,
  startMovePlace, confirmDrag, cancelDrag, applyFilter, resetFilters,
  openAddModal, closeAddModal, nextAddStep, prevAddStep, startPicking, submitAdd, toggleTag,
  primaryStep1, openEditModal, submitEdit, addCommentLine, removeCommentLine,
  openNicknameModal, closeNicknameModal, saveNickname, skipNickname,
  openRecommendModal, closeRecommendModal, recommendByCat, gotoRecommend, respinRoulette,
  toggleTheme, toggleMenu, toggleSheet, onSidebarHeaderClick, onSortChange, toggleFavFilter,
  toggleMapType, exportData, importData,
  onDelInput, cancelDelete, confirmDelete,
  toggleFixedPanel, showAddFixed, cancelAddFixed, startFixedPick,
  confirmFixedPick, cancelFixedPick, restoreDefaultFixed,
  applyUpdate, dismissUpdate
});

// 테스트 훅 (헤드리스 검증용)
window.__matzip = {
  get places(){ return places; },
  get summaries(){ return summaries; },
  get openPlaceId(){ return openPlaceId; },
  get activeMarkerId(){ return activeMarkerId; },
  get favs(){ return [...favs]; },
  get fixedList(){ return fixedList; },
  get markerMap(){ return markerMap; },
  jumpToFixed, deleteFixedNow,
  buildIwContent, buildIwElement, onPlacesChange, onRatingsChange, esc, showUpdateBanner,
  normalizePlace, normalizeFixed, normalizeSummaries, loadCacheData, sortedPlaces, dbErrMsg, fmtAvg, rouletteWeight, closeTopLayer, findSimilarPlace, reconcilePlaces, reconcileRatings, get sdkFailed(){ return sdkFailed; }, get mapFallback(){ return mapFallback; }
};

init();
