# 프런트엔드 작업별 상세 가이드

[frontend/AGENTS.md](../frontend/AGENTS.md)의 상시 지침을 보완한다. 해당 작업의 절만 읽고, 문서의 구현 설명은 현재 코드와 대조한다. 아래 소스 경로는 `frontend/` 기준이다.

<a id="navigation"></a>

## 사용자 경험의 목적

사용자가 자신의 자산·재무·커리어·일정·목표를 파악하고, 개인 데이터에 근거해 상담하고, 선택과 실행 결과를 확인하도록 만든다. 각 화면에는 현재 상태, 근거와 불확실성, 다음 행동이 드러나야 한다.

- 대시보드는 중요한 상태와 다가오는 일정을 빠르게 파악하는 곳이다. 요약에서 관련 데이터 관리·상담으로 이어지게 한다. 대시보드 조회를 위해 LLM을 호출하지 않는다.
- 상담은 질문·답변뿐 아니라 공유 범위, 사용한 데이터, 인용 근거와 승인할 제안을 함께 확인하는 작업 공간이다. 답변과 근거 패널의 연결을 유지한다.
- 재무 화면은 통화·기준일·출처·기록 범위를 보여주고, 커리어·일정·목표 화면은 진행 상태와 다음 행동을 보여준다. 각 도메인의 의미를 무시한 범용 표만으로 모든 경험을 대체하지 않는다.
- 기억은 `/settings/memory`의 `AI가 아는 나`, 결정·회고는 `/reflect`, 노트·일기는 `/reflect/notes`(아래 기록 워크스페이스), 플레이북은 `/reflect/playbooks`, 상담 방식·자동 학습·자동 기록 시작값은 `/settings/agent`에서 관리한다. 승인 대기·회고할 결정·알림은 `/review`(검토함) 한곳에 모으고 `/approvals`, `/inbox`는 이곳으로 연결한다. 알림은 이 기기 전용이며 신호·브리핑·학습 제안·예약 중지·실패를 서로 다른 상태로 표시하고 다음 행동 링크를 둔다. `/memory`, `/reflect/memory`는 기억 화면으로 연결한다. 장부는 `/finance/cashflow`에서 원본 종류와 ID를 함께 보존하며 `/finance/transactions`의 기존 링크도 이어받는다.
- 기억·의사결정 기록은 사용자의 확인과 회고를 돕는다. 모델이 제안한 기억, 확정된 기억, 예상 결과와 실제 결과를 구별한다.
- 한국어 UI와 기존 앱 셸을 기본으로 한다. 내비게이션은 영역(홈·상담·할 일·일정·자산·커리어·기록·회고·문서함·설정) 단위이며 영역 안의 화면은 라우트 탭(`AreaLayout`, `PageTabs`)으로 나눈다. DB 테이블을 그대로 메뉴로 노출하지 않는다. 좁은 화면에서는 하단 탭바와 더보기 메뉴를 쓰며, 상담 목록, 입력창과 근거를 사용할 수 있게 한다. 키보드 탐색, 입력 라벨, 포커스, dialog/sheet 제목과 아이콘 버튼의 접근 가능한 이름을 챙긴다.

- 기록 워크스페이스(`/reflect/notes`, `features/pages/`)는 영역 탭 화면이 아니라 전체 폭 레이아웃(왼쪽 페이지 트리 + 캔버스)을 쓰며 상단에 같은 기록·회고 탭을 둔다. 레이아웃(`NotesWorkspace`)이 트리·펼침 상태·빠른 검색(⌘/Ctrl+K, 편집기 안에서는 ⌘/Ctrl+P)을 소유한다. 페이지 편집은 `PageSession`이 스냅샷으로 시작하며 저장 후 캐시가 바뀌어도 편집기를 다시 만들지 않는다. 저장은 `hooks/save-queue.ts`(디바운스·요청 하나만 진행·응답 없는 저장은 같은 요청 ID로 재시도하며 백오프 동안에도 진행 중으로 남김·버전 충돌이면 멈추고 미저장 내용 보존·서버가 거절(4xx)한 저장은 고친 내용을 새 요청 ID로 보냄)를 거친다. `use-page-save.ts`는 저장 세션을 페이지별로 메모리에 두어 미저장 변경이 있으면 화면 이동 뒤에도 이어서 쓰고(브라우저 저장소에는 넣지 않음), 같은 탭의 이동·휴지통 복원은 `acknowledgePageWrite`로 버전을 맞춘다. 서버 본문을 읽는 동작(복제·내보내기)은 `whenSaved()`를 기다린다. 본문 마크다운의 원본은 서버 직렬화기이고 편집기 변환은 가져오기·미리보기용이다(`server-markdown.test.ts`가 표기를 맞춘다). 레코드 멘션의 칩 값은 `useRecordDirectory`(목표·할 일·프로젝트·지원·결정 목록 쿼리, 레코드 화면과 같은 캐시)가 `record-links.ts`의 변환으로 만든다. 본문에는 `{table, id, label}`만 두고 값을 복사하지 않는다. 목록을 불러온 뒤 없는 레코드는 "찾을 수 없음"으로, 불러오기 실패는 저장된 라벨로 남겨 둘을 구분한다. 레코드 화면의 "관련 기록"은 `RelatedNotes`(`RecordSheet`는 `NOTE_TABLE`의 리소스에 자동으로 붙음), 라이브 템플릿은 `PageTemplate.liveRecords`와 `templateContext`가 만들 때 한 번 읽는다. 상담 공유는 페이지 속성의 "상담 공유"(`sharing_enabled`)·"주제"(`categories`)이고, 상담 입력창의 "노트 검색"(`DraftOptions.noteSearch` → `note_search`, 새 초안마다 꺼짐)이 요청별 동의다. 근거 패널은 스냅샷의 `search_notes.citations`(고정된 수정본 발췌)를 보여 주며 현재 페이지 내용으로 바꾸지 않는다. 영구 삭제 확인은 `useConfirmChoice`로 "상담에 남은 근거도 삭제"를 함께 받는다.

<a id="ui"></a>

## 화면 패턴과 문구

- 페이지·탭 화면은 `PageHeader` 또는 `AreaLayout` 제목 하나와 최대 한 줄 설명을 둔다. 계산 방식·정책·보장 사항 설명은 상시 문단 대신 `InfoPopover`나 `docs/`에 둔다. 단, 문구를 줄여도 신호는 남긴다: 결측·부분 합계·오래됨·공유 제외·확인 필요는 해당 값 옆의 `QualityBadge`·배지·사유 문구로 표시한다.
- 섹션은 `Section`(제목·개수·우측 액션·구분선)으로 평평하게 두고, `Card`는 누르거나 조작하는 단위에만 쓴다. 상태 값은 `StatusBadge`, 데이터 품질은 `QualityBadge`로 통일한다.
- 보기 전환(목록/달력, 기간, 탭 안의 하위 보기)은 `components/toggle-group.tsx`의 `SegmentedControl`, 여러 개를 고르는 칩은 `ChipGroup`을 쓴다. 눌린 상태가 있는 단일 버튼은 `Button`에 `aria-pressed`를 준다.
- 클릭 가능한 리스트 행은 `components/page-container.tsx`의 `listRowClassName`에 배치 클래스(`items-center gap-2`, `flex-col gap-0.5` 등)만 더한다.
- 우측 Sheet의 폭은 `SheetContent`의 `size`(sm 380, md 480, lg 600, xl 760)로 정한다. 닫기 버튼과 본문 스크롤은 `SheetContent`가 갖고, 내용이 자체 닫기 버튼을 그리면 `closeButton={false}`를 준다.
- 설정·검토함·기록 화면의 본문 폭은 `max-w-reading`(820px), 상담 본문 폭은 760px이다.
- 글자 크기는 `text-xs`(12, 보조 정보), `text-ui`(13, 조밀한 컨트롤·표), `text-sm`(14, 본문), `text-title`(16, 섹션 제목), `text-xl`(20, 페이지 제목), `text-display`(28, 핵심 수치) 여섯 단계다. 굵은 글씨(`font-bold`)는 페이지 제목과 핵심 수치에 쓴다. 숫자는 body의 `tabular-nums`로 자릿수를 맞춘다.
- 페이지 위에 놓인 `Card`와 박스는 테두리로 구분한다. 그림자는 popover·dropdown·sheet·dialog·sticky 막대처럼 다른 내용 위에 뜨는 요소에 쓴다.
- 색은 `globals.css`의 토큰을 쓴다. 상태 색은 `destructive`·`warning`·`success`·`info`와 각 `-soft` 배경이다.
- 개인 레코드의 추가·수정은 `RecordSheet`(우측 Sheet + 스키마 폼) 하나로 한다. 미리 채울 값은 `defaults`, 내부 필드는 `hidden`으로 다룬다. 삭제·되돌릴 수 없는 동작은 `useConfirm`으로 범위를 설명하고 `window.confirm()`을 쓰지 않는다.
- 레코드 딥링크는 `?record=<id>`다. 서버 페이지가 `parseRecordParam`으로 읽어 넘기고 화면은 `useRecordParam`으로 Sheet를 연다. 홈·타임라인·상담 인용·달력이 이 링크를 쓴다.
- 데이터 없음은 `EmptyState`에 다음 행동 버튼을 함께 두고, 로딩은 `QueryStatus`/`Skeleton`, 실패는 다시 시도와 함께 표시한다.
- 달력은 `components/calendar/CalendarView`와 `features/plan/calendar-sources.ts`의 소스 어댑터, `features/plan/source-calendar.tsx`를 쓴다. 날짜 클릭·여러 날 드래그·주 보기 시간 드래그로 선택하면 해당 소스의 `RecordSheet`가 날짜를 채워 열린다. 날짜가 하나뿐인 레코드에 기간을 고르면 첫날만 쓰고 그 사실을 표시한다.
- 화면 문구는 한국어만 쓴다. 레코드 ID(`#12`), revision 번호, 모델명, 내부 상태 코드, `UTC`, 환경 변수·CLI 명령, 영문 기술 용어를 화면에 노출하지 않는다(고급 설정의 접힌 영역은 예외). 용어: revision → 수정 기록, Context Snapshot → 답변 당시 데이터, 감사 이력 → 변경 기록, 관측 평가 → 오늘 기준 평가, AI Provider → AI 연결, Decision Journal → 결정 기록.

<a id="api"></a>

## API 계약과 캐시

- 백엔드 OpenAPI를 계약의 원본으로 사용한다. 기존 생성 hooks를 우선 재사용하고, 수동 어댑터가 필요한 경로는 도메인의 `api.ts`와 공용 전송 계층을 따른다. 수동 타입도 백엔드 계약과 함께 확인한다.
- `src/features/personal-data/hooks/use-schema-fields.ts`와 `utils/schema-fields.ts`의 스키마 기반 입력 폼을 유지한다. 같은 필드 정의를 별도로 복제하지 않는다.
- 요청은 동일 출처의 `/api/*`, `/openapi.json`을 사용한다. `next.config.ts`의 rewrite와 서버 측 `SERVER_DOMAIN` 설정을 따른다. 브라우저 코드에 백엔드 절대 주소·OAuth 비밀·토큰을 넣지 않는다.
- 변경 후에는 영향을 받는 조회를 무효화한다. 생성된 query-key 함수를 재사용하고, 수동 API는 기존 키를 확인한다. 제안 승인 후 작업·일정·목표, 데이터 변경 후 대시보드, 연결 변경 후 포트폴리오 등의 갱신 범위를 검토한다.
- 재시도·폴링은 비용과 부작용을 고려한다. 개인 데이터나 Sheets 쓰기를 실패 여부가 불명확한 상태에서 새 요청 ID로 반복하지 않는다. 연결 계정이 바뀌면 이전 계정의 캐시를 현재 데이터처럼 표시하지 않는다.
- 오류는 공용 `ApiError`, `errorMessage`, 알림 패턴을 사용한다. 인증 만료, 공유 제한, 입력 오류, 서버 연결 실패와 부분 성공을 구별하고 필요한 다음 행동을 제시한다.

<a id="finance"></a>

## 재무 표시와 입력

- 금액·수량·환율의 API Decimal 문자열을 입력·저장까지 보존한다. 화면 좌표·포맷을 위한 변환과 재무 계산을 구분한다. 순자산·런웨이 등 업무 계산은 백엔드 결과를 사용한다.
- 금액 표시는 `src/lib/utils/format.ts`의 `money`(Decimal 문자열을 그대로 자릿수 구분, 결측 사유 라벨)·`moneyShort`를 쓰고, 재무 화면의 `src/features/finance/presentation.ts`(결측 = 확인 필요, 비율·차트 구간)와 `src/lib/labels.ts`를 재사용한다. 원본 정밀도가 필요한 금액을 표시 편의상 반올림한 값으로 저장하지 않는다.
- `null`, 빈 값, 수집 실패를 `0`으로 바꾸지 않는다. 실제 0은 0으로 표시하고, 알 수 없는 값은 확인 필요·미기록 상태로 표시한다. 부분 합계와 오래된 값에는 관련 표시를 유지한다.
- 월별 차트는 누락 월·알 수 없는 값 사이의 선을 끊는다. 누락 기간을 연속 추세나 수익률로 표현하지 않는다. 과거 기록 정정은 기존 revision과의 관계를 보여준다.
- 로컬 DB를 재무 원본으로 사용한다. Google 시세 연결이 없어도 입력을 허용한다. Google 전송에는 티커·통화쌍·생성 시세 수식만 포함한다. 로컬 저장·시세 대기·시세 실패를 구분하며 안정적인 position/request ID와 `expected_version`을 유지한다.
- 날짜만 있는 값과 시각이 있는 값을 구분하고 기존 포맷 함수를 사용한다. 브라우저 시간대가 백엔드의 `PERSONAL_OS_TIMEZONE`과 같다고 가정하지 않는다. `TimezoneGate`가 `/api/locale`의 시간대를 `setDisplayTimeZone`으로 설정하며, 시각 표시(`format.ts`)·`datetime-local` 입력 변환(`form-values.ts`)·달력 날짜 경계(`zoned.ts`)는 이 시간대를 쓴다. 날짜만 있는 값은 시간대로 이동시키지 않는다. 종일 일정은 `[첫날 00:00, 마지막 날 다음 00:00)`으로 저장하고 폼에서는 날짜로 편집한다. raw ISO 문자열이나 `slice()`로 날짜를 표시하지 않는다.

<a id="advisor"></a>

## 상담·문서·승인 UI

- `src/app/(main)/advisor/layout.tsx`가 `AdvisorWorkspace`를 유지하는 구조를 보호한다. 상담 실행은 서버가 소유하며 `useWorkspace`가 저장 상태와 순번이 있는 이벤트를 관찰한다. `/advisor`에서 `/advisor/[id]`로 이동하거나 화면을 떠나도 실행을 중복 생성하거나 취소하지 않는다.
- 실행 생성과 질문 응답은 별도 요청이다. 대기 질문에는 질문 ID·실행 revision·요청 ID를 전달한다. 구독 해제는 실행 중지가 아니며, 중지 요청 후 서버의 `cancelled` 상태를 확인한다. 대안 조건 변경은 부모 revision을 가진 새 버전과 새 분석을 생성한다.
- 현재 UI는 `/api/advisor/runs/{run_id}/events?after_seq=...`의 저장된 `RunEvent`(`run_id`, `seq`, `type`, `revision`, `payload`)를 관찰한다. `status`, `progress`, `clarification`, `data_operations`, `context`, `delta`, `done`, `error`를 보존하며 순번·답변 revision 기반 재연결과 중복 제거를 유지한다. `context` → `delta` → `done/error`만 전달하는 형태는 레거시 호환 경로다. 사용자 중단과 연결 종료, 늦은 이벤트와 대화 전환을 구분한다.
- `next.config.ts`의 압축 비활성화와 긴 proxy timeout은 실행 이벤트 전송을 위한 설정이다. 답변 본문은 검증 완료 후 표시하며, 변경 시 진행 이벤트·확인 질문이 완료 전에도 도착하는지 실제로 확인한다. 검증 전 JSON이나 모델 초안을 확정된 답변으로 표시하지 않는다.
- Context Inspector의 전송 미리보기와 답변 당시 스냅샷을 구별한다. 공유 토글·문서 선택과 요청 payload를 일치시키며 서버의 공유 정책을 UI만으로 대체하지 않는다.
- 공유 범위·문서·분석 옵션을 바꾼 전송은 이전 본문을 재사용하지 않는다. 응답이 유실된 요청은 저장 여부를 먼저 확인하고, 미리보기는 현재 입력과 설정에 해당하는 응답만 표시한다. 대화 이동 시 결정 초안은 초기화하며 과거 검색 결과에서 새 질문을 보내면 최신 대화로 전환한다.
- 웹 검색은 요청별 허용과 별도 공개 검색어를 전달한다. 확인 질문 답변에는 새 검색을 붙이지 않으며 검색어가 바뀌면 이전 요청 ID의 본문을 재사용하지 않는다. `web_sources`와 스냅샷의 `data.web_search.pages`는 당시 수집한 발췌로 표시하고 현재 웹 내용으로 교체하지 않는다.
- 문서 인용은 서버가 제공한 ref·버전·페이지·발췌로 연결한다. 과거 근거를 최신 파일로 대체하지 않는다. Markdown·외부 링크·업로드 내용은 신뢰하지 않는 입력으로 취급하며 임의 HTML 실행 경로를 열지 않는다.
- 문서의 업로드·처리 중·검색 가능·실패, 활성 버전과 새 버전 상태를 구별한다. 파일 교체·재시도·공유 해제 후 관련 목록과 근거 표시를 갱신한다.
- 플레이북 제안은 기준 버전과의 diff를 보여 주고, 그 사이 바뀐(stale) 제안이나 근거가 삭제된 제안은 승인 버튼을 막는다. `이 상담에서 배우기`는 메시지별 고정 요청 ID로 보내 중복 모델 호출을 만들지 않는다. 입력창의 `/slug`는 서버가 메시지에서 읽으므로 화면은 자동완성만 한다.
- 승인·거절과 기억 확인은 명시적 사용자 동작이어야 한다. 생성된 제안을 자동 승인하거나 성공 전 적용된 것으로 표시하지 않는다. 일괄 처리(`features/approvals/batch.ts`)는 화면에 내용을 보여 준 항목을 사용자가 고른 경우에만 보내고 미리 선택하지 않으며, 항목별 실패 사유를 표시한다. UI에서 중복 클릭을 막고 서버의 경합·검증 오류도 처리한다.
- 사용자가 직접 요청한 상담 CRUD의 서버 실행 결과는 승인 대기 제안과 구분해 표시한다. 답변 실패 뒤에도 이미 저장된 작업 결과를 표시하며 변경된 리소스·대시보드·타임라인 및 재무 캐시를 갱신한다. `자동 기록`의 초기 설정은 꺼짐이며 새 대화의 시작값은 저장된 `recording.default_enabled`를 따른다. 대화별로 토글을 바꾸면 그 선택을 사용하고 대화 전환 시 저장된 시작값으로 돌아간다(`use-advisor-send.ts`). 각 요청의 현재 선택을 `allow_data_recording`으로 전달한다.
- 삭제할 때 문서 원본, 과거 근거, 대화 텍스트의 삭제 범위를 분명히 설명한다. UI에서 제거된 항목이 캐시나 열려 있는 근거 패널에 남는지도 확인한다.

<a id="verification"></a>

## 검증과 문서 유지

검증 명령은 [프런트엔드 지침](../frontend/AGENTS.md#검증과-유지)을 참고하고 `frontend/`에서 실행한다. API 재생성은 실행 중인 백엔드의 `/openapi.json` 또는 `OPENAPI_TARGET`으로 지정한 저장된 스키마를 사용한다. 개인 운영 DB를 검증에 사용하지 않는다.

- 최소 검증은 변경 영향에 맞춰 선택한다. 포맷·시간대는 `src/lib/utils/format.test.ts`·`zoned.test.ts`, 달력은 `src/components/calendar/calendar-utils.test.ts`·`src/features/plan/calendar-sources.test.ts`, 레코드 갱신 payload는 `src/features/personal-data/hooks/use-resource.test.ts`, SSE는 `src/api-client/event-stream.test.ts`, 실행 이벤트 재연결은 `src/features/advisor/run-events.test.ts`, 오류는 `src/api-client/api-error.test.ts`, 재무 표시는 `src/features/finance/presentation.test.ts`, Sheets 입력은 `src/features/holdings/api.test.ts`, 스키마 폼은 `src/features/personal-data/utils/schema-fields.test.ts`, 기록 워크스페이스는 `src/features/pages/**/*.test.ts`(저장 큐, 트리, 보기·점검 목록, 편집기 마크다운 왕복, 서버 마크다운 표기, 레코드 라이브 값, 라이브 템플릿), 할 일 보드는 `src/features/plan/task-board.test.ts`와 `e2e/notes.spec.ts`를 출발점으로 삼는다.
- 화면을 변경했다면 가능한 환경에서 데스크톱·좁은 화면, 데이터 없음·로딩·실패, 긴 한국어 제목·큰 금액·중복 제출 등 관련 상태를 확인한다. 정적 검사와 단위 테스트 통과를 브라우저 검증으로 보고하지 않는다.
- 실시간 LLM·OAuth·Google Sheets 검증과 모킹된 테스트를 구별한다. 문서만 수정한 경우에는 링크·경로·명령과 코드의 일치 및 diff를 확인한다.
- 루트에는 공통 제품·보안·데이터 원칙을, `frontend/AGENTS.md`에는 핵심 프런트엔드 지침을, 이 문서에는 작업별 상세를 관리한다. 라우팅·공용 클라이언트·API 생성·주요 UX 변경 시 두 문서의 관련 항목을 함께 확인하고 오래된 지침을 수정한다.
