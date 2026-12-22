<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Personal OS — 프런트엔드

[루트 지침](../AGENTS.md)의 경계가 그대로 적용된다. 위 Next.js 블록은 `next dev`가 다시 쓰므로 지우지 않는다. 경로는 `frontend/` 기준이며 명령도 여기서 실행한다(`corepack yarn lint`, `typecheck`, `test`, `build`, `e2e`). `e2e`는 가짜 모델 제공자와 이름이 `_e2e`로 끝나는 폐기용 DB를 쓰고 시작할 때 그 DB를 초기화한다.

- `src/api-client/generated/`와 `model/`은 Orval 생성물이다. 백엔드 계약을 바꾼 뒤 저장한 OpenAPI 파일을 `OPENAPI_TARGET`으로 넘겨 `generate-api`로 다시 만든다([절차](../README.md#테스트)).
- 화면 문구는 한국어만 쓴다. 레코드 ID(`#12`), revision 번호, 모델명, 내부 상태 코드, `UTC`, 환경 변수, 영문 기술 용어는 노출하지 않는다. 고급 설정의 접힌 영역만 예외다. 용어는 revision → 수정 기록, Context Snapshot → 답변 당시 데이터, 감사 이력 → 변경 기록, 관측 평가 → 오늘 기준 평가, AI Provider → AI 연결, Decision Journal → 결정 기록으로 쓴다.
- 결측·공유 제외·오래됨·부분 성공·실패는 서로 다른 상태로 보여 준다(`QualityBadge`, `StatusBadge`). `null`이나 실패를 0으로 바꾸지 않는다.
- 금액은 API의 Decimal 문자열을 그대로 보존하고 계산은 백엔드 결과를 쓴다. 표시는 `src/lib/utils/format.ts`와 `features/finance/presentation.ts`를 쓴다.
- 시각은 `TimezoneGate`가 정한 앱 시간대로 `format.ts`·`zoned.ts`를 거쳐 표시한다. 브라우저 시간대를 가정하거나 ISO 문자열을 잘라 날짜를 만들지 않는다. 날짜만 있는 값은 시간대로 옮기지 않는다.
- 레코드 입력 폼은 백엔드 스키마에서 만든다(`features/personal-data/hooks/use-schema-fields.ts`, `RecordSheet`). 필드 정의를 복제하지 않는다.
- 상담 실행은 서버가 소유한다. 화면 이동과 구독 해제는 취소가 아니며, 이벤트는 `RunEvent`의 `seq`로 다시 연결한다. 공유 범위·문서·옵션을 바꾼 뒤에는 이전 요청 본문을 재사용하지 않는다. 저장 여부가 불명확한 쓰기는 새 요청 ID로 다시 보내기 전에 서버 상태부터 확인한다.
- 승인·거절·기억 확인은 사용자가 직접 누른 경우에만 보낸다. 자동으로 승인하거나 미리 선택해 두지 않는다.
- 화면을 바꿨다면 좁은 화면(390px)과 빈·로딩·실패 상태를 확인한다. 브라우저에서 직접 확인했는지는 따로 보고한다.
