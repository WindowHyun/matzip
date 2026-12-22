# 테스트

Playwright 헤드리스 브라우저로 전체 기능을 검증합니다 (네이버 지도·Firebase는 모킹).

## 실행 방법

```bash
# 의존성 설치 (1회) — 버전은 tests/package-lock.json으로 고정
cd tests && npm ci && npx playwright install chromium && cd ..

# 실행 (저장소 어디서든)
node tests/run.mjs
```

- 전역 설치된 playwright를 쓰려면 `tests/node_modules/playwright`로 심볼릭 링크를 걸어도 됩니다.
- 실제 네트워크/DB 없이 동작합니다 — Firebase SDK와 네이버 지도 SDK는 테스트 내에서 모킹됩니다.
- 마지막 줄에 `NN/NN 통과`가 출력되고, 실패 시 exit code 1로 종료됩니다.

## 검증 범위 (UI 137개 · 규칙 55개)

렌더링·XSS 방어 / 검색·필터·정렬 / 룰렛(태그·컨페티) / 실시간 증분 업데이트 /
찜·가봤어요·최근 본 / 고정 위치 / 삭제 가드 / 다크모드·설정 메뉴 /
PWA(manifest·SW·업데이트 배너) / 모바일 바텀시트 / 딥링크 / 단축키 /
로컬 캐시(SWR)·마커 재사용 등 성능 회귀 방지 /
UI 폴리시(색 대비·터치 영역 44px·라벨 연결·키보드/시트 접근성·빈 상태·모바일 헤더/검색 레이아웃) /
데이터 정규화(깨진 문서·캐시·백업) / 별점 표시·롤백 / 장애 대응(Firebase·네이버 SDK 로드 실패) /
실시간 첫 스냅샷 대조 / 편집 충돌·중복 등록·연타 방지 / 접근성(모달 포커스·트랩·aria) / 뒤로가기 / 룰렛 가중치 /
움직임 줄이기·dvh / PWA 아이콘(192·512·maskable)

## 보안 규칙 테스트 (Firestore 에뮬레이터)

`tests/rules.test.mjs` — `firestore.rules`를 에뮬레이터에 올려 허용/거부 케이스(필드 화이트리스트·타입·길이·좌표 범위·
`created_at` 형식/불변·옛 문서의 부분 수정 등)를 검증합니다. Java(JDK 11+)가 필요합니다.

```bash
cd tests && npm ci          # 의존성(playwright, firebase-tools 등)은 package-lock.json으로 고정
npm run test:rules          # 규칙 에뮬레이터 테스트
npm run test:ui             # 위 'UI 테스트'와 동일 (node run.mjs)
```

## CI

PR마다 `.github/workflows/test.yml`이 UI 테스트와 규칙 테스트를 각각 실행합니다.
(`data-sync.yml`은 main 푸시·일일 스케줄에 라이브 DB 정합성만 검사합니다.)
