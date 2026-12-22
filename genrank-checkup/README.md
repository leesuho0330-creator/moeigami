# 불림(BULLIM) — AI 추천 노출 진단서

> “AI는 내 가게를 부르고 있을까?” — GenRank.com API v2로 AI 서비스별 추천 노출·순위 변화·인용 출처를 한 장의 진단서로 보여 주는 웹 도구입니다.
> **GenRank.com 개발·영상 공모전 2027 · 개발 트랙 출품작** (2026-12-21 접수 시작 ~ 2027-01-11 마감)

- 라이브(정적): https://leesuho0330-creator.github.io/moeigami/genrank-checkup/
- 소스: https://github.com/leesuho0330-creator/moeigami/tree/main/genrank-checkup
- 데이터 출처: **GenRank.com API v2** — https://www.genrank.com/api/v2/docs.md (화면 곳곳에 `출처: GenRank.com` 과 측정 주 표시)
- 시연 영상(1분 18초 · 1920×1080): https://leesuho0330-creator.github.io/moeigami/genrank-checkup/demo.html (`docs/bullim_demo.mp4`)

![진단서 예시](docs/screenshot-report.png)

## 무엇을 해 주나

AI 검색(ChatGPT·Claude·Gemini·네이버 AI 브리핑·Perplexity…)이 손님에게 “어디가 좋아?”라고 답할 때, 우리 브랜드가 **몇 번째로, 얼마나 자주, 어느 AI에서** 불리는지 알려 주는 진단서를 만듭니다. 소상공인·마케터·브랜드 담당자가 “AI 추천에 이름을 올리려면 다음 주에 무엇을 해야 하나”를 바로 알 수 있게 합니다.

1. **검색** — 브랜드 이름으로 찾아 진단서 열기
2. **진단서**
   - **AI 추천 노출 지수(0~100)** — 4주 등장률×40 + 최고 순위×30 + AI 서비스 커버리지×20 + 순위 추세×10 (산식·입력값 전부 화면에 표시)
   - **① AI 서비스별 온도차** — 같은 질문에도 AI마다 부르는 브랜드가 다릅니다. 서비스별 멘션/시도(meter)와 평균 순위
   - **② 순위 변화** — 이번 주 순위·직전 주 대비 ▲▼, 12주 이력 그래프
   - **③ 함께 불리는 브랜드** — 같은 답변에 등장한 브랜드(클릭하면 나란히 비교)
   - **④ AI가 인용한 출처** — AI 답변이 참고한 도메인·유형·페이지(어디에 콘텐츠를 남겨야 하는지)
   - **⑤ 공략 질문** — 실제 질문 문장과 4주 등장률
   - **⑥ 지역 지수** — 지역별 순위(있을 때)
   - **처방전** — 위 수치에서 규칙으로 만든 다음 행동 1~5개
   - 인쇄/PDF 저장, 진단 JSON 내려받기
3. **비교** — 두 브랜드를 나란히 비교 (지수·순위·등장률·서비스별 언급)

## GenRank.com API를 어떻게 쓰나 (심사 기준 “데이터 활용” 대응)

| 화면 요소 | API 라우트 | 쓰는 필드 |
| --- | --- | --- |
| 브랜드 개요·4주 등장률 | `GET /entities/{id}/overview` | `entity.score_summary.{inclusion_rate_4w, trials_4w, mentions_4w}` |
| 주 카테고리·순위 | `GET /entities/{id}/overview` → `GET /categories/{key}/rankings` | `rank`, `previous_rank`, `total` |
| AI 서비스별 차이 | `GET /entities/{id}/overview` (`models[]`) + `GET /categories/{key}/matrix` | `mentions`, `trials`, `mean_rank`, `surfaces[]` |
| 순위 변화 | `GET /categories/{key}/history` | `weeks[]`, `entities[].points[]` |
| 함께 불리는 브랜드 | `GET /entities/{id}/overview` | `co_mentions[]` |
| 인용 출처 | `GET /categories/{key}/citations` (없으면 `overview.sources`) | `domains[]`, `types[]`, `urls[]` |
| 공략 질문 | `GET /entities/{id}/overview` (`questions[]`) + `GET /categories/{key}/questions` | `text`, `inclusion_rate_4w`, `mean_rank` |
| 지역 | `GET /entities/{id}/overview` | `regions[]` |
| 패널·측정 주 | `GET /models`, `GET /runs` | `models[]`, `week_start`, `status` |
| 검색(실시간) | `GET /entities/search` | `entities[]` |

- 모든 요청에 `Authorization: Bearer $GENRANK_API_KEY`, `language=ko`.
- 값은 API가 준 counts(mentions/trials/rank)를 그대로 표시하며 임의 보정하지 않습니다. (점수와 처방전만 이 도구가 계산한 값 — 화면에 산식 공개)
- 화면에는 항상 **측정 주(week_start, 일요일 00:00 KST 시작)** 와 **`출처: GenRank.com`** 을 표시합니다.
- GenRank 약관에 따라 사이트 화면 긁기(scraping)는 하지 않고 공식 API v2만 사용합니다. API 키는 저장소·페이지에 넣지 않습니다.

## 데이터 흐름 (키가 페이지에 절대 들어가지 않는 구조)

GenRank API는 CORS 헤더가 없어 브라우저에서 직접 호출할 수 없고, 키를 페이지에 넣으면 공개됩니다. 그래서 두 가지 모드로 동작합니다.

### 1) 스냅샷 모드 — 배포된 정적 페이지 (GitHub Pages)
```
GenRank.com API v2  ──fetch/genrank.py──▶  data/snapshot.json  ──app.js──▶  진단서 화면
```
- `fetch/genrank.py`가 API를 호출해 응답을 그대로 `data/snapshot.json`에 저장합니다. (2026-12-22 발급 키로 생성: 측정 주 2026-12-20, 요청 40회, 카테고리 4개·브랜드 12곳)
- 새 측정 주가 나오면 `fetch/genrank.py`를 다시 실행해 `data/snapshot.json`을 갱신합니다. (`.github/workflows/genrank-checkup-refresh.yml` 워크플로 파일은 저장소에 아직 올리지 못했습니다 — GitHub 연결 앱에 workflows 권한이 없어 거부됨. 수동 갱신.)
- 페이지에는 키가 없고, 방문자는 아무 것도 설치하지 않고 진단서를 봅니다.
- 진단서의 브랜드·카테고리·질문에는 그 수치가 나온 **GenRank.com 원문 페이지**(`genrank.com/ko-kr/e/…`, `/ko-kr/c/…`, `/ko-kr/q/…`)로 이어지는 링크가 붙어 있습니다.

### 2) 실시간 모드 — 로컬 서버 (임의 브랜드 검색·실시간 조회)
```
GENRANK_API_KEY=grk_... python3 server.py      →  http://127.0.0.1:8787
```
- `server.py`(표준 라이브러리만)가 정적 파일과 함께 `/live/api/*` 프록시를 제공합니다. 화면은 같은 API 라우트를 프록시로 받아 스냅샷과 같은 로직으로 진단서를 만듭니다.
- 키는 서버 환경변수에만 있습니다.

## 실행

```bash
# 1) 스냅샷 생성 (키는 환경변수로만)
GENRANK_API_KEY=grk_... python3 fetch/genrank.py --out data/snapshot.json

# 2) 정적 미리보기
python3 -m http.server 8787            # → http://127.0.0.1:8787

# 3) 실시간 모드(프록시)
GENRANK_API_KEY=grk_... python3 server.py --port 8787

# 4) 테스트
python3 -m unittest discover -s tests -t .
#    core.mjs 테스트: tests/core.test.html (브라우저) 또는 node: tests/core.test.mjs → runTests()
```

## 요청 예산 (API 한도 보호)

기본 키는 분당 10 / 하루 100 / 한 달 1,000회, 대회 참가 등록 키는 분당 30 / 하루 1,000 / 한 달 10,000회입니다.
스냅샷 1회 생성은 약 **35~45회** 요청으로 끝납니다.

- `/models` 1 + `/runs` 1
- 카테고리 후보 검색 6 (`치킨·카페·치과·미용실·헬스장·편의점`) → 상위 4개 카테고리 선택
- 카테고리당 5회(rankings·history·questions·citations·matrix) = 20
- 상위 브랜드 개요 최대 12개 = 12
- 429 응답은 `Retry-After`를 지켜 재시도(최대 2회), 요청 사이 150ms 간격

## 구성

```
genrank-checkup/
├─ index.html            화면 셸
├─ app.js                라우터·뷰(홈/진단서/비교/산식) — core.mjs 사용
├─ core.mjs              순수 계산: 점수·진단서 조립·처방전·비교 (브라우저·테스트 공용)
├─ styles.css            다크 테마 + 인쇄용 스타일
├─ fetch/genrank.py      GenRank API v2 → data/snapshot.json (표준 라이브러리)
├─ server.py             로컬 실시간 프록시 서버 (표준 라이브러리)
├─ data/snapshot.json    API 응답 스냅샷 (메타: week_start·generated_at·request_count)
├─ data/demo-snapshot.json  UI 미리보기용 예시(가상) 데이터 — 실제 응답 아님
├─ tests/test_genrank.py 모의 API로 fetch·server 검증 (unittest)
├─ tests/core.test.mjs / core.test.html  core.mjs 테스트
└─ docs/                 스크린샷
```

## 검색 노출 · 고유 주소 (정적 생성)

- `index.html`의 `<main id="app">` 안에 홈 화면 내용을 **프리렌더**해 첫 HTML에 본문이 들어 있습니다(JS 부팅 후 같은 내용으로 하이드레이션).
- `python3 fetch/build_static.py` 가 스냅샷으로 정적 페이지를 만듭니다:
  - `brand/<브랜드>/index.html` — 브랜드 12곳 각각의 고유 주소(정적 진단서 · 페이지별 title·description·og:image)
  - `category/<key>/index.html` — 카테고리 4개 각각의 고유 주소(순위 상위 20·질문·인용 출처)
  - `docs/og-image.png`, `brand/<slug>/og.png`, `category/<key>/og.png` — 공유 그림(1200×630)
  - `data/findings.json` — 홈의 "이번 주 데이터에서 찾은 것" 문장
  - `sitemap.xml` — 홈·브랜드·카테고리·시연 영상 주소
- `index.html`에 canonical·OG/Twitter 메타·JSON-LD(WebApplication), `llms.txt`(AI 검색·에이전트용 요약)를 함께 배포합니다.
- 별도 빌드·프레임워크 없이 정적 HTML/JS라 첫 응답이 빠르고, 화면의 모든 수치에 `출처: GenRank.com`과 측정 주를 표시합니다.

## 정직한 한계 고지

- 점수(0~100)와 처방전 문구는 이 도구가 만든 값이며 GenRank.com 공식 점수가 아닙니다.
- 스냅샷 모드는 분량을 제한해 상위 카테고리 4개·브랜드 12곳을 수록합니다(한도 보호). 실시간 모드는 전체 인덱스를 조회합니다.
- `data/demo-snapshot.json`은 화면 확인용 **가상** 데이터이며 실제 GenRank.com 응답이 아닙니다. 실제 배포는 `data/snapshot.json`(실제 API 응답)만 사용합니다.
- 이 도구는 GenRank.com과 별개의 비공식 출품작입니다.

## AI 사용 고지

기획·코드 작성·문구 다듬기에 AI 코딩 도구(Claude Code)를 사용했습니다. 데이터는 GenRank.com 공식 API v2만 사용합니다.

## 라이선스

MIT
