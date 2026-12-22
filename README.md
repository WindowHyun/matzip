# 서울 맛집 지도

팀이 함께 쓰는 서울 맛집 지도 웹앱입니다. 별도 빌드 없이 정적 파일(HTML/CSS/JS)만으로 동작하고 PWA로 설치할 수 있어요.

- 지도(네이버) + 목록, 카테고리·태그·찜·검색 필터, 거리/별점/이름/최신순 정렬
- 누구나(익명 로그인) 맛집 추가·수정·삭제·위치 이동, 별점은 사용자별 1표
- 룰렛 추천("오늘 뭐 먹지?") — 별점이 높은 곳일수록 확률↑ (표가 적으면 평균 3점 쪽으로 보정)
- 실시간 동기화(Firestore), 오프라인/장애 시 저장된 목록 표시, 다크 모드, 데이터 백업/복원

## 구조

| 파일 | 역할 |
|---|---|
| `index.html`, `styles.css`, `app.js` | 앱 전체 (빌드 없음). Firebase SDK는 CDN에서 동적 import |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | PWA (서비스워커: 네트워크 우선, 정상 응답만 캐시) |
| `firestore.rules`, `firebase.json` | Firestore 보안 규칙 |
| `tests/` | Playwright UI 테스트, 규칙 에뮬레이터 테스트 ([상세](tests/README.md)) |
| `tools/` | Supabase → Firestore 마이그레이션 스크립트 |
| `FIREBASE.md` | 데이터 구조, Firebase 설정·규칙 배포·이전 절차 |

## 개발

정적 파일이라 아무 서버로나 열면 됩니다.

```bash
npx http-server -p 8080
```

테스트 (처음 한 번 `cd tests && npm ci && npx playwright install chromium`):

```bash
node tests/run.mjs            # UI 테스트 (네이버 지도·Firebase는 모킹)
cd tests && npm run test:rules   # 보안 규칙 테스트 (Java 필요, 에뮬레이터)
```

PR마다 GitHub Actions(`.github/workflows/test.yml`)가 두 테스트를 실행합니다.

## 배포

- **웹앱**: `main`에 머지하면 GitHub Pages로 서빙됩니다. Pages 캐시(max-age=600) 때문에 새 HTML에 옛 CSS/JS가 섞이지 않도록,
  **배포할 때마다 `sw.js`의 `CACHE` 이름과 `index.html`의 `?v=` 값을 함께 올려야 합니다** (테스트가 일치 여부를 검사).
- **Firestore 규칙**: 앱 배포와 별도입니다. `firebase deploy --only firestore:rules --project <PROJECT_ID>` — 자세한 내용은 [FIREBASE.md](FIREBASE.md).

## 알아둘 점

- Firebase 웹 설정값은 공개용이라 `app.js`에 있어도 안전하며, 접근 제어는 `firestore.rules`가 합니다.
- 서비스 계정 키·`.env`는 절대 커밋하지 마세요 (`.gitignore`에 패턴이 있습니다).
