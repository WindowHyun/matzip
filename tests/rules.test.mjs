// Firestore 보안 규칙 테스트 (에뮬레이터 필요)
//
//   npm i --no-save @firebase/rules-unit-testing firebase   # (tests/ 안에서 1회)
//   npx firebase-tools emulators:exec --only firestore "node tests/rules.test.mjs"
//
// 프로젝트 루트의 firebase.json이 firestore.rules를 가리키므로 별도 설정 없이 동작합니다.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, getDoc, deleteField } from 'firebase/firestore';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = await initializeTestEnvironment({
  projectId: 'matzip-rules-test',
  firestore: { rules: fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8') }
});

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('✅', name); }
  catch (e) { fail++; console.log('❌', name, '\n   ', String(e.message).split('\n')[0]); }
}

const valid = () => ({
  name: '테스트집', cat: 'noodle', lat: 37.55, lng: 126.97,
  menu: '국수', comment: '맛있음\n또 가고 싶음', tags: ['solo'], added_by: '익명',
  created_at: '2026-01-01T00:00:00.000Z'
});
const anon = env.authenticatedContext('u1').firestore();
const guest = env.unauthenticatedContext().firestore();

// 매 테스트 전에 기준 문서(옛 형식 포함)를 규칙 우회로 깔아 둔다
async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'places/p1'), { ...valid(), id: 'p1' });
    // 옛 문서: menu/comment/tags/added_by/id 없음 — 위치 이동 등 부분 수정이 막히면 안 됨
    // 옛 문서: 화이트리스트 밖 필드(rating_avg)·숫자 created_at — 이름 수정/위치 이동은 막히면 안 됨
    await setDoc(doc(db, 'places/extra'), { ...valid(), rating_avg: 4.2, created_at: 1700000000000 });
    await setDoc(doc(db, 'places/legacy'), { name: '옛집', cat: 'rice', lat: 37.5, lng: 127, created_at: '2025-01-01T00:00:00.000Z' });
  });
}

// ── 읽기 ──
await seed();
await t('누구나 읽기 가능(비로그인)', () => assertSucceeds(getDoc(doc(guest, 'places/p1'))));

// ── places 생성 ──
await t('정상 문서 생성 허용', () => assertSucceeds(setDoc(doc(anon, 'places/n1'), { ...valid(), id: 'n1' })));
await t('id 필드 없이 생성 허용', () => assertSucceeds(setDoc(doc(anon, 'places/n2'), valid())));
await t('비로그인 생성 거부', () => assertFails(setDoc(doc(guest, 'places/n3'), valid())));
await t('comment가 숫자면 거부', () => assertFails(setDoc(doc(anon, 'places/b1'), { ...valid(), comment: 123 })));
await t('menu가 숫자면 거부', () => assertFails(setDoc(doc(anon, 'places/b2'), { ...valid(), menu: 5 })));
await t('tags가 문자열이면 거부', () => assertFails(setDoc(doc(anon, 'places/b3'), { ...valid(), tags: 'solo' })));
await t('tags 11개 초과 거부', () => assertFails(setDoc(doc(anon, 'places/b4'), { ...valid(), tags: Array(11).fill('solo') })));
await t('added_by가 객체면 거부', () => assertFails(setDoc(doc(anon, 'places/b5'), { ...valid(), added_by: { a: 1 } })));
await t('comment 1001자 거부', () => assertFails(setDoc(doc(anon, 'places/b6'), { ...valid(), comment: 'a'.repeat(1001) })));
await t('comment 1000자 허용', () => assertSucceeds(setDoc(doc(anon, 'places/b7'), { ...valid(), comment: 'a'.repeat(1000) })));
await t('name 101자 거부', () => assertFails(setDoc(doc(anon, 'places/b8'), { ...valid(), name: 'a'.repeat(101) })));
await t('name 빈 문자열 거부', () => assertFails(setDoc(doc(anon, 'places/b9'), { ...valid(), name: '' })));
await t('cat 화이트리스트 밖이면 거부', () => assertFails(setDoc(doc(anon, 'places/b10'), { ...valid(), cat: 'x" onmouseover="y' })));
await t('lat 범위 밖 거부', () => assertFails(setDoc(doc(anon, 'places/b11'), { ...valid(), lat: 91 })));
await t('lng 범위 밖 거부', () => assertFails(setDoc(doc(anon, 'places/b12'), { ...valid(), lng: -181 })));
await t('lat이 문자열이면 거부', () => assertFails(setDoc(doc(anon, 'places/b13'), { ...valid(), lat: '37.5' })));
await t('created_at 없으면 거부', () => { const v = valid(); delete v.created_at; return assertFails(setDoc(doc(anon, 'places/b14'), v)); });
await t('created_at이 ISO 형식이 아니면 거부', () => assertFails(setDoc(doc(anon, 'places/c1'), { ...valid(), created_at: 'zzzz' })));
await t('created_at 미래 연도 거부(최신순 고정 장난 방지)', () => assertFails(setDoc(doc(anon, 'places/c2'), { ...valid(), created_at: '9999-12-31T00:00:00.000Z' })));
await t('created_at ISO(밀리초 없음) 허용', () => assertSucceeds(setDoc(doc(anon, 'places/c3'), { ...valid(), created_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') })));
await t('created_at 현재 시각 ISO 허용', () => assertSucceeds(setDoc(doc(anon, 'places/c4'), { ...valid(), created_at: new Date().toISOString() })));
await t('created_at이 숫자면 거부', () => assertFails(setDoc(doc(anon, 'places/b15'), { ...valid(), created_at: 1 })));
await t('알 수 없는 필드 거부(화이트리스트)', () => assertFails(setDoc(doc(anon, 'places/b16'), { ...valid(), evil: 'x' })));
await t('id 필드가 문서 ID와 다르면 거부', () => assertFails(setDoc(doc(anon, 'places/b17'), { ...valid(), id: 'other' })));

// ── places 수정 ──
await seed();
await t('이름/코멘트/태그 수정 허용', () => assertSucceeds(updateDoc(doc(anon, 'places/p1'), { name: '새이름', comment: 'ok', tags: ['cheap'], menu: 'm' })));
await t('위치만 수정 허용(정상 좌표)', () => assertSucceeds(updateDoc(doc(anon, 'places/p1'), { lat: 37.6, lng: 127.1 })));
await t('옛 문서(선택 필드 없음) 위치 이동 허용', () => assertSucceeds(updateDoc(doc(anon, 'places/legacy'), { lat: 37.51, lng: 127.01 })));
await t('옛 문서 수정 폼 저장(menu/comment/tags 추가) 허용', () => assertSucceeds(updateDoc(doc(anon, 'places/legacy'), { name: '옛집2', cat: 'rice', menu: '', comment: '', tags: [] })));
await t('수정 시 좌표 범위 밖 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { lat: 999 })));
await t('수정 시 좌표가 문자열이면 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { lng: 'x' })));
await t('수정 시 comment 숫자 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { comment: 5 })));
await t('수정 시 tags 문자열 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { tags: 'solo' })));
await t('수정 시 cat 화이트리스트 밖 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { cat: 'zzz' })));
await t('created_at 삭제 거부(목록에서 사라짐 방지)', () => assertFails(updateDoc(doc(anon, 'places/p1'), { created_at: deleteField() })));
await t('created_at 변경 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { created_at: '2030-01-01' })));
await t('added_by 변경 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { added_by: '다른사람' })));
await t('수정 시 알 수 없는 필드 추가 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { evil: 'x' })));
await t('수정 시 id 변경 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { id: 'other' })));
await t('수정 시 updated_at 기록 허용(편집 충돌 감지용)', () => assertSucceeds(updateDoc(doc(anon, 'places/p1'), { name: '충돌확인', updated_at: new Date().toISOString() })));
await t('updated_at이 숫자면 거부', () => assertFails(updateDoc(doc(anon, 'places/p1'), { updated_at: 5 })));
await t('옛 문서(화이트리스트 밖 필드) 이름 수정 허용', () => assertSucceeds(updateDoc(doc(anon, 'places/extra'), { name: '이름만 수정' })));
await t('옛 문서(화이트리스트 밖 필드) 위치 이동 허용', () => assertSucceeds(updateDoc(doc(anon, 'places/extra'), { lat: 37.6, lng: 127.1 })));
await t('옛 문서의 화이트리스트 밖 필드 자체는 수정 거부', () => assertFails(updateDoc(doc(anon, 'places/extra'), { rating_avg: 5 })));
await t('비로그인 수정 거부', () => assertFails(updateDoc(doc(guest, 'places/p1'), { name: 'x' })));
await t('같은 ID로 덮어쓰기(ID 충돌) 시 created_at이 달라 거부', () => assertFails(setDoc(doc(anon, 'places/p1'), { ...valid(), created_at: '2030-01-01T00:00:00.000Z' })));

// ── 삭제(참여는 열어둠) ──
await seed();
await t('로그인 사용자 삭제 허용', () => assertSucceeds(deleteDoc(doc(anon, 'places/p1'))));
await t('비로그인 삭제 거부', () => assertFails(deleteDoc(doc(guest, 'places/legacy'))));

// ── ratings ──
const rating = (pid, uid, extra = {}) => ({ place_id: pid, user_id: uid, score: 4, updated_at: '2026-01-01T00:00:00.000Z', ...extra });
await t('본인 별점 저장 허용', () => assertSucceeds(setDoc(doc(anon, 'ratings/p1_u1'), rating('p1', 'u1'))));
await t('남의 uid로 저장 거부', () => assertFails(setDoc(doc(anon, 'ratings/p1_u2'), rating('p1', 'u2'))));
await t('score 0 거부', () => assertFails(setDoc(doc(anon, 'ratings/p1_u1'), rating('p1', 'u1', { score: 0 }))));
await t('score 소수 거부', () => assertFails(setDoc(doc(anon, 'ratings/p1_u1'), rating('p1', 'u1', { score: 4.5 }))));
await t('ratings 알 수 없는 필드 거부', () => assertFails(setDoc(doc(anon, 'ratings/p1_u1'), rating('p1', 'u1', { evil: 1 }))));
await t('ratings updated_at 숫자 거부', () => assertFails(setDoc(doc(anon, 'ratings/p1_u1'), rating('p1', 'u1', { updated_at: 5 }))));
await t('ratings 삭제 거부', () => assertFails(deleteDoc(doc(anon, 'ratings/p1_u1'))));

console.log(`\n${pass}/${pass + fail} 통과`);
await env.cleanup();
process.exit(fail ? 1 : 0);
