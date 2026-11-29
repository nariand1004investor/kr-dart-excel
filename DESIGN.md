# 국내 상장사 10년 재무제표 엑셀 다운로더 웹앱 개발설계서 (OpenDART 기반)

## 1. 프로젝트 개요 및 기술 스택
- **목표**: 국내 상장기업의 최근 공시된 사업보고서 기준 **최근 10개년 3대 재무제표(재무상태표, 손익계산서, 현금흐름표)**를 조회하고, 분석에 바로 쓸 수 있는 다중 시트 엑셀(`.xlsx`)로 1클릭 다운로드하는 공개 웹앱 구축. (자본변동표 `SCE` 제외)
- **기술 스택**:
  - Framework: Next.js 15+ (App Router, TypeScript)
  - Styling: Tailwind CSS
  - Excel 생성: `exceljs` (서버 사이드 버퍼 생성 및 스트리밍 다운로드)
  - OpenDART XML 파싱: `adm-zip`, `fast-xml-parser`
  - 배포 환경: Vercel (Serverless Functions, `maxDuration = 30` 설정)
- **환경 변수 (`.env.local`)**:
  - `DART_API_KEY`: OpenDART 인증키 (절대 클라이언트에 노출 금지, 서버 라우트 전용)

---

## 2. 디렉토리 구조
```text
├── data/
│   └── listed_corps.json          # 빌드 전 스크립트로 생성된 상장사 검색 인덱스 (~200KB)
├── scripts/
│   └── sync-corp-codes.ts         # OpenDART corpCode.xml 다운로드 및 상장사 필터링 스크립트
├── src/
│   ├── app/
│   │   ├── page.tsx               # 메인 UI (검색, 옵션, 탭별 미리보기, 엑셀 다운로드)
│   │   └── api/
│   │       ├── search/route.ts    # 종목명/종목코드 자동완성 검색 API
│   │       ├── financials/route.ts# 10년 치 재무제표 JSON 조회 API
│   │       └── export/route.ts    # 10년 치 재무제표 .xlsx 다운로드 API
│   └── lib/
│       ├── dart/
│       │   ├── client.ts          # OpenDART API 호출기 (타임아웃·재시도·에러코드 처리)
│       │   ├── fetcher.ts         # 최근 연도 자동 탐지 및 10년 치 병렬 수집 로직
│       │   ├── normalizer.ts      # IS/CIS 통합, 비표준 계정 병합, 정렬, 정합성 검증
│       │   └── types.ts           # 공통 타입 정의
│       └── excel/
│           └── builder.ts         # ExcelJS 4개 시트 생성 및 서식 적용
```

---

## 3. 핵심 데이터 파이프라인 및 예외 처리 규칙

### 3.1 상장사 고유번호(corp_code) 인덱스 생성 (scripts/sync-corp-codes.ts)
- OpenDART https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key={KEY} 호출 → ZIP 압축 해제 → CORPCODE.xml 파싱.
- stock_code가 6자리 숫자인 상장기업만 필터링 (비상장사 제외).
- data/listed_corps.json에 경량 배열로 저장: [{ corp_code, corp_name, stock_code }].
- Vercel 콜드 스타트 시 매번 20MB XML을 파싱하지 않도록 정적 JSON을 기본 참조. (package.json에 "sync:corps": "tsx scripts/sync-corp-codes.ts" 스크립트 등록)

### 3.2 최근 공시 연도 자동 탐지 및 10년 치 병렬 수집 (src/lib/dart/fetcher.ts)
- 호출 엔드포인트: https://opendart.fss.or.kr/api/fnlttSinglAcntAll.json
  - 고정 파라미터: reprt_code=11011 (사업보고서)
- 최근 기준 연도(latestYear) 탐지:
  1. currentYear - 1을 대상으로 조회 시도.
  2. 응답 status === "013"(조회된 데이터 없음)이면 currentYear - 2로 자동 폴백(1~3월 사업보고서 제출 전 시기 대응).
- 연결(CFS) / 별도(OFS) 처리:
  - 옵션 fsMode: 'AUTO'(기본값, 연결 우선) | 'CFS' | 'OFS'.
  - 'AUTO'일 때 CFS로 먼저 조회하고, 013 반환 시 해당 연도는 OFS로 자동 재조회.
  - 각 연도별로 실제 적용된 재무제표 구분(CFS 또는 OFS)을 메타데이터에 기록.
- 10년 치 수집 최적화 (소급 재작성 우선 + 누락 연도 보완):
  - 사업보고서 1회 응답에는 당기(thstrm_amount, Y), 전기(frmtrm_amount, Y-1), 전전기(bfefrmtrm_amount, Y-2) 3개년 데이터가 포함됨.
  - latestYear 확정 후 3년 간격 4개 연도([Y, Y-3, Y-6, Y-9])를 Promise.all로 병렬 호출 (총 10~12개년 커버, API 쿼터 절약 및 응답 속도 2~4초 이내 유지).
  - 최신 보고서 우선 원칙: 동일 연도 데이터가 여러 보고서에 겹칠 경우 더 최근 사업보고서의 수치를 우선 채택(회계기준 변경·소급 재작성 반영).
  - 누락 연도 자동 보완(Gap-fill): 일부 기업에서 bfefrmtrm_amount가 비어 있어 [Y-9 .. Y] 구간 중 데이터가 완전히 빈 연도가 발견되면, 해당 연도만 추가 병렬 호출하여 보완.
  - 최종 결과는 [latestYear - 9 .. latestYear] 정확히 10개년으로 슬라이싱.

### 3.3 재무제표 필터링 및 계정과목 정규화 (src/lib/dart/normalizer.ts)
- 대상 재무제표(sj_div): BS, IS, CIS, CF만 수집. SCE(자본변동표)는 완전히 제외.
- IS / CIS 통합 규칙 (손익계산서 시트):
  - 연도별로 IS 행이 존재하면 IS를 사용.
  - IS 행이 없는 연도(포괄손익계산서 단일 공시 기업)는 CIS를 손익계산서로 자동 매핑.
- 비표준 계정과목 병합 규칙 (치명적 오류 방지):
  - account_id가 표준 코드(ifrs-full_*, dart_* 등)인 경우: account_id를 병합 키로 사용. 표시명은 가장 최근 연도의 account_nm 채택.
  - account_id가 "-표준계정코드 미사용-"이거나 공백인 경우: 절대 account_id로 병합하지 않음. custom:${normalizeAccountName(account_nm)}을 병합 키로 사용.
  - normalizeAccountName: 앞뒤 공백, 로마숫자/번호 접두어(Ⅰ., 1., (1) 등), 불필요한 공백 제거.
  - 동일 연도·동일 키에 중복 행이 존재할 경우 account_detail이 "-"이거나 첫 번째 출현(상위 요약 행)을 우선 유지하고, 세부 내역은 별도 키로 분리하여 덮어쓰기 방지.
- 금액 파싱: 콤마(,) 제거 후 number | null로 변환 ("", "-" → null).
- 행 정렬 순서: 가장 최근 연도의 ord(공시 표시 순서)를 기준으로 오름차순 정렬. 과거 연도에만 존재하던 계정은 당시 인접한 ord 위치에 자연스럽게 배치.
- 대차평균 정합성 검증: 각 연도별 BS에서 자산총계와 부채총계 + 자본총계(또는 부채와자본총계) 일치 여부를 계산하여 validation 메타데이터로 반환.

---

## 4. API 엔드포인트 명세

1. GET /api/search?q={query}
   - listed_corps.json에서 회사명(부분 일치, 대소문자 무시) 또는 종목코드(접두 일치)로 최대 15건 반환.
2. GET /api/financials?corpCode={8자리}&fsMode={AUTO|CFS|OFS}
   - 정규화된 10개년 BS, IS, CF 테이블 데이터 + 연도별 fsDiv 메타데이터 + 정합성 검증 결과 JSON 반환.
   - OpenDART 오류 코드(013, 020 일일 한도 초과 등)를 사용자 친화적 한글 에러 메시지로 매핑.
3. GET /api/export?corpCode={8자리}&fsMode={AUTO|CFS|OFS}&unit={1|1000000|100000000}&order={asc|desc}
   - exceljs로 .xlsx 버퍼 생성 후 Content-Disposition: attachment; filename*=UTF-8''... 헤더로 스트리밍 반환.

---

## 5. 엑셀(.xlsx) 출력 명세 (src/lib/excel/builder.ts)

- 파일명: {회사명}_{종목코드}_{연결|별도|혼합}_{시작연도}-{종료연도}_재무제표.xlsx
- 시트 구성 (총 4개, 자본변동표 제외):
  1. 기업요약: 기업명, 종목코드, 고유번호, 기준 연도 범위, 표시 단위, 생성 일시, 연도별 재무제표 구분(CFS/OFS), 연도별 대차평균 검증 결과(일치/차이 발생/확인불가).
  2. 재무상태표 (BS)
  3. 손익계산서 (IS/CIS 통합)
  4. 현금흐름표 (CF)
- 셀 서식 및 분석 편의성:
  - 순수 숫자 값 저장: 선택한 단위(원=1, 백만원=1e6, 억원=1e8)로 나눈 순수 number 타입으로 기록(문자열 포맷 금지 → 엑셀 수식 즉시 사용 가능).
  - 표시 서식: 원은 #,##0;-#,##0;"-", 백만원/억원은 #,##0.0;-#,##0.0;"-".
  - 열 구성: [계정과목] | [표준코드(XBRL)] | [연도1] | [연도2] | ... | [연도10] (기본 연도 오름차순 2016 → 2025, 옵션으로 내림차순 지원).
  - 스타일: 헤더 배경색(#1E293B) + 흰색 볼드체, 1행·A열 틀 고정(views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }]), 주요 합계 계정(자산총계, 유동자산, 비유동자산, 부채총계, 자본총계, 매출액/수익, 영업이익, 당기순이익, 영업활동현금흐름, 투자활동현금흐름, 재무활동현금흐름) 굵은 글씨 + 연한 회색 배경 강조, 컬럼 너비 자동 계산.

---

## 6. 프론트엔드 UI/UX (src/app/page.tsx)

- 검색 바: 상장사명 또는 종목코드 입력 시 실시간 자동완성 드롭다운 (키보드 화살표 및 Enter 선택 지원).
- 옵션 바:
  - 재무제표 구분: 자동 (연결 우선) / 연결(CFS) / 별도(OFS)
  - 금액 단위: 억원 (기본값) / 백만원 / 원
  - 연도 정렬: 과거 → 최신 (기본값) / 최신 → 과거
- 결과 영역:
  - 상단 기업 정보 카드: 회사명, 종목코드, 조회된 10개년 범위, 연도별 연결/별도 뱃지, 대차평균 검증 상태 뱃지, 우측 상단 강조된 [엑셀 다운로드 (.xlsx)] 버튼.
  - 3개 탭(재무상태표 / 손익계산서 / 현금흐름표): 가로 스크롤 가능한 고정 첫 열(sticky left-0) 미리보기 테이블 + 테이블 내 계정과목 필터 검색 input.
- 로딩 및 에러 상태: OpenDART 다년도 병렬 수집 중 스켈레톤 UI 표시, 데이터 미존재/신규상장(10년 미만) 기업은 보유 연도만 깔끔하게 표시하고 안내 문구 출력.

---

## 7. 필수 검증 및 테스트 시나리오 (완료 기준)
구현 완료 후 반드시 아래 4개 케이스로 검증하고 통과해야 함.
1. 대형 연결 기업 (삼성전자 005930): 10개년 BS/IS/CF 전 항목 정상 추출, 대차평균 일치 확인.
2. CIS 단일 공시 기업: IS가 비어 있을 때 CIS가 손익계산서 시트에 누락 없이 매핑되는지 확인.
3. 별도 재무제표 전용 기업 (종속회사 없음): AUTO 모드에서 CFS 013 응답 후 OFS로 자동 폴백 및 배지 표시 확인.
4. 엑셀 검증: 다운로드된 .xlsx를 파싱하여 4개 시트 존재, SCE 미포함, 금액 셀 타입이 number인지 자동 테스트 스크립트로 검증.
