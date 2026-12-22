# Firebase(Firestore) 이전 가이드

Supabase → Firebase 전환 후 남은 설정/이전 절차입니다.

## 데이터 구조

| 컬렉션 | 문서 ID | 필드 |
|---|---|---|
| `places` | 기존 `id` 그대로 (`d1`, `u1730…`) | `name, cat, lat, lng, menu, comment, tags[], added_by, created_at(ISO 문자열), updated_at(수정 시각, 선택 — 편집 충돌 감지용)` |
| `ratings` | `{place_id}_{user_id}` | `place_id, user_id, score(1~5), updated_at` |

별점 평균/개수는 DB에 저장하지 않고 앱이 `ratings` 전체에서 계산합니다(`rating_summary` 뷰 대체).

## 1. Firebase 콘솔 (직접)
1. 프로젝트 생성 → **Firestore Database** 생성 (리전: `asia-northeast3` 서울 권장)
2. **Authentication → Sign-in method → 익명** 사용 설정
3. 프로젝트 설정 → 내 앱 → **웹 앱 추가** → `firebaseConfig` 복사
4. 허용 도메인: Authentication → 설정 → 승인된 도메인에 배포 도메인(`windowhyun.github.io`) 추가
5. `app.js` 상단 `FIREBASE_CONFIG`의 `YOUR_*` 값을 교체

## 2. 보안 규칙 배포
```bash
npm i -g firebase-tools && firebase login
firebase deploy --only firestore:rules --project <PROJECT_ID>
```
(`firestore.rules` — places: 공개 읽기/로그인 쓰기, ratings: 공개 읽기/본인 문서만 쓰기)

쓰기는 열어두되 **문서 모양은 규칙이 강제**합니다.
- **생성**: 필드 화이트리스트, 필수 필드(`name, cat, lat, lng, created_at`), 타입·길이·좌표 범위, `created_at`은 ISO 형식이고 미래 연도 불가
- **수정**: `name/cat/lat/lng/menu/comment/tags/updated_at`만 바꿀 수 있고(`id/created_at/added_by` 불변), 최종 값의 타입·길이·좌표를 검증.
  문서 전체의 화이트리스트는 보지 않아서, 옛 문서에 다른 필드가 있어도 이름 수정·위치 이동은 막히지 않습니다.
- 길이 제한: `name` 100, `menu` 200, `comment` 1000(앱 입력창의 `maxlength`·합계 검사와 같은 값), `added_by` 50, `tags` 10개

규칙을 바꾸면 `tests/rules.test.mjs`(에뮬레이터)로 확인한 뒤 배포하세요 — 사용법은 `tests/README.md`. PR에서는 CI가 자동 실행합니다.

## 3. 기존 데이터 이전
```bash
# Supabase에서 내보내기 (places는 공개 읽기 가능)
curl "$SUPABASE_URL/rest/v1/places?select=*" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" > places.json
# ratings는 대시보드 Table Editor → Export → JSON 으로 받아 ratings.json 으로 저장

npm i firebase-admin
# (간편) 파일 없이 Supabase에서 바로: SUPABASE_URL=... SUPABASE_ANON_KEY=... node tools/migrate-supabase-to-firestore.mjs --from-supabase
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccount.json   # 비밀키: 절대 커밋 금지
node tools/migrate-supabase-to-firestore.mjs --places places.json --ratings ratings.json --dry-run
node tools/migrate-supabase-to-firestore.mjs --places places.json --ratings ratings.json
```
이전된 별점은 Supabase 익명 UID 기준이라 Firebase 사용자의 "내 별점"에는 연결되지 않고 평균/개수에만 반영됩니다.

## 알려진 차이
- 맛집 삭제 시 해당 `ratings` 문서는 남습니다(규칙상 본인 문서만 쓰기). 화면에는 영향 없음.
- `tests/check-data-sync.mjs`(일일 CI)는 설정값 입력 전에는 실패합니다.
