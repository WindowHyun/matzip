#!/usr/bin/env node
// Supabase 내보내기 JSON → Firestore 일회성 이전 스크립트
//
// 사용법:
//   npm i firebase-admin
//   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccount.json   # 저장소에 커밋 금지!
//   node tools/migrate-supabase-to-firestore.mjs --places places.json [--ratings ratings.json] [--dry-run]
//   # 또는 파일 없이 Supabase(anon 공개 읽기)에서 바로 가져오기:
//   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_ANON_KEY=... \
//     node tools/migrate-supabase-to-firestore.mjs --from-supabase [--dry-run]
//
// places.json / ratings.json 은 Supabase 대시보드(Table Editor → Export)나
// REST(`/rest/v1/places?select=*`)로 받은 JSON 배열입니다.
//  - places  → places/{id}
//  - ratings → ratings/{place_id}_{user_id}   (Supabase 익명 UID는 Firebase UID와 달라 "내 별점"에는
//              연결되지 않고 평균/개수에만 반영됩니다)
import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const dryRun = args.includes('--dry-run');
const placesFile = opt('places');
const ratingsFile = opt('ratings');
const fromSupabase = args.includes('--from-supabase');
if (!placesFile && !fromSupabase) { console.error('--places <file.json> 또는 --from-supabase 가 필요합니다'); process.exit(1); }

async function fetchTable(t) {
  const { SUPABASE_URL: u, SUPABASE_ANON_KEY: k } = process.env;
  if (!u || !k) { console.error('SUPABASE_URL / SUPABASE_ANON_KEY 환경변수가 필요합니다'); process.exit(1); }
  const res = await fetch(`${u}/rest/v1/${t}?select=*&limit=10000`, { headers: { apikey: k, Authorization: `Bearer ${k}` } });
  if (!res.ok) throw new Error(`Supabase ${t} 조회 실패: HTTP ${res.status}`);
  return res.json();
}
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const rawPlaces = fromSupabase ? await fetchTable('places') : readJson(placesFile);
const rawRatings = fromSupabase ? await fetchTable('ratings') : ratingsFile ? readJson(ratingsFile) : [];
const iso = v => (v ? new Date(v).toISOString() : new Date(0).toISOString());

const places = rawPlaces.map(p => ({
  id: String(p.id),
  name: p.name, cat: p.cat,
  lat: Number(p.lat), lng: Number(p.lng),
  menu: p.menu || '', comment: p.comment || '',
  tags: Array.isArray(p.tags) ? p.tags : [],
  added_by: p.added_by || '익명',
  created_at: iso(p.created_at),
}));
const ratings = rawRatings.map(r => ({
  id: `${r.place_id}_${r.user_id}`,
  place_id: String(r.place_id), user_id: String(r.user_id),
  score: Math.round(Number(r.score)),
  updated_at: iso(r.updated_at || r.created_at),
})).filter(r => r.score >= 1 && r.score <= 5);

console.log(`places ${places.length}건, ratings ${ratings.length}건 ${dryRun ? '(dry-run: 쓰지 않음)' : '이전 시작'}`);
if (dryRun) process.exit(0);

// firebase-admin은 실제 쓰기 때만 필요 (dry-run은 설치 없이 동작)
const { initializeApp, applicationDefault } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
initializeApp({ credential: applicationDefault() });
const db = getFirestore();

async function writeAll(col, rows) {
  for (let i = 0; i < rows.length; i += 400) {          // 배치 한도 500
    const batch = db.batch();
    rows.slice(i, i + 400).forEach(({ id, ...data }) => batch.set(db.collection(col).doc(id), data));
    await batch.commit();
    console.log(`  ${col}: ${Math.min(i + 400, rows.length)}/${rows.length}`);
  }
}
await writeAll('places', places);
await writeAll('ratings', ratings);
console.log('완료');
