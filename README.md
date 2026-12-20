# Personal OS

로컬 단일 사용자용 개인 기록·의사결정 앱이다. FastAPI + PostgreSQL 백엔드와 Next.js 프런트엔드로 되어 있고, 상담은 사용자가 고른 모델 연결(ChatGPT 로그인, 로컬 OpenAI 호환 서버 등)로만 답하며 유료 API로 자동 전환하지 않는다.

| 문서 | 내용 |
| --- | --- |
| [docs/database.md](docs/database.md) | DB 업그레이드, 이력 없는 DB 전환, collation |
| [docs/finance.md](docs/finance.md) | Google 시세 연결 설정 |
| [docs/documents.md](docs/documents.md) | 문서 상담용 임베딩 서버 설정 |

설정은 환경 변수로 한다([.env.example](.env.example)). `.env`는 자동으로 읽지 않으므로 네이티브 실행에서는 셸 환경에 직접 넘긴다. 날짜 표현(오늘·이번 주)은 `PERSONAL_OS_TIMEZONE`(기본 `Asia/Seoul`)으로 해석한다.

## 개발 실행

```bash
cp docker/env.sample docker/.env        # POSTGRES_PASSWORD 설정
docker compose -f docker/docker-compose.yml up -d --build
cd frontend && corepack yarn install && corepack yarn dev   # http://127.0.0.1:5173, /api는 127.0.0.1:8000으로 프록시
```

- 컨테이너는 시작할 때 DB를 Alembic `head`까지 올리고, 실패하면 서버를 띄우지 않는다. 새 이미지를 올리기 전에 백업한다([database.md](docs/database.md)).
- 볼륨은 `db_data`(PostgreSQL)와 `app_data`(토큰 암호화 키)다. `down -v`는 둘 다 지운다.
- 포트는 `127.0.0.1`에만 연다. `API_PORT`를 바꾸면 OAuth redirect도 `http://127.0.0.1:${API_PORT}/auth/callback`으로 바뀐다. `FRONTEND_URL`은 브라우저 주소와 같아야 한다.
- WSL `/mnt/c` checkout에서는 파일 이벤트가 오지 않아 백엔드 reload와 Next dev 서버가 polling을 쓴다.

네이티브 백엔드:

```bash
uv sync
export DATABASE_URL=postgresql+psycopg://user:password@127.0.0.1:5432/personal_os
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-access-log   # 포트는 OAUTH_CALLBACK_PORT와 같아야 함
```

처음 열면 앱 비밀번호를 정한다. 앱은 시작할 때, 15분 동안 활동이 없을 때, 잠금 버튼을 눌렀을 때 잠긴다.

## 테스트

테스트는 운영 DB와 분리된 폐기용 PostgreSQL에서만 돈다. fixture가 실행마다 격리 스키마를 만들고 끝나면 지우며, `TEST_DATABASE_URL`이 `DATABASE_URL`과 같은 DB면 실패한다.

```bash
docker run -d --rm --name personal-os-test-pg -e POSTGRES_USER=personal_os -e POSTGRES_PASSWORD=personal_os \
  -e POSTGRES_DB=personal_os_test -p 127.0.0.1:55432:5432 pgvector/pgvector:pg17
docker exec personal-os-test-pg psql -U personal_os -d personal_os_test -c "CREATE EXTENSION IF NOT EXISTS vector"
export TEST_DATABASE_URL=postgresql+psycopg://personal_os:personal_os@127.0.0.1:55432/personal_os_test
uv run pytest -q tests/test_local_finance.py   # 작업 중: 바꾼 영역의 파일만
uv run pytest -q -n 8                          # 전체 (워커마다 스키마 하나)
```

`test_documents.py::test_postgresql_worker_leases_concurrent_recovery_and_stale_completion`은 3초 lease에 기대므로 CPU 부하에서 가끔 실패한다. 회귀로 보기 전에 단독으로 다시 돌린다.

프런트엔드(`frontend/`에서): `corepack yarn lint`, `typecheck`, `test`, `build`. 브라우저 스모크 테스트는 가짜 모델 제공자로 실제 백엔드를 띄우고, 이름이 `_e2e`로 끝나는 DB를 시작할 때 초기화한다. 5174 포트를 쓰므로 dev 서버와 겹치지 않으며, `narrow` 프로젝트가 390px 폭에서 모든 화면의 가로 스크롤을 검사한다.

```bash
docker exec personal-os-test-pg psql -U personal_os -d personal_os_test -c "CREATE DATABASE personal_os_e2e"
cd frontend && corepack yarn playwright install chromium   # 한 번만
corepack yarn e2e                                           # E2E_SKIP_BUILD=1이면 마지막 빌드 재사용
```

API 계약을 바꿨다면 OpenAPI를 저장한 뒤(인증이 필요해 실행 중인 서버에서 바로 받을 수 없다) 클라이언트를 다시 만든다.

```bash
uv run python -c 'import json; from pathlib import Path; from app.main import app; Path("/tmp/personal-os-openapi.json").write_text(json.dumps(app.openapi()))'
```
```bash
cd frontend && OPENAPI_TARGET=/tmp/personal-os-openapi.json corepack yarn generate-api
```

상담 golden set(`tests/fixtures/advisor_golden/`): `tests/test_advisor_golden.py`는 CI에서 가짜 제공자로 모델에 갈 패키지를 검사한다. `scripts/evaluate_advisor.py`는 같은 합성 사례를 앱에서 고른 실제 제공자로 돌려 답변까지 확인하며, 이름이 `_eval`로 끝나는 DB만 받는다. 로컬 모델을 쓰기 전에 이 스크립트로 확인한다.

## 모델·검색 연결

- **로컬 모델(DenseCore 등 OpenAI 호환 서버):** `LLM_LOCAL_URL`(기본 `http://127.0.0.1:18081`, loopback·사설망·컨테이너 서비스만 허용)과 `LLM_LOCAL_MODEL_ID`(서버 `GET /v1/models`의 ID)를 설정하고 `/settings/ai-provider`에서 고른다. 임베딩용 DenseCore와는 다른 인스턴스로 띄운다. 운영 compose의 egress 정책은 이 연결을 허용하지 않는다.
- **웹 검색:** `PERSONAL_OS_WEB_SEARCH_PROVIDER`로 고른다(기본 `brave`, 실패해도 자동 전환 없음). 운영 Docker(`PERSONAL_OS_PRODUCTION=true`)에서는 웹 수집을 거부한다.
  - Brave: `PERSONAL_OS_WEB_SEARCH_API_KEY`에 [Brave Search API 키](https://api-dashboard.search.brave.com/app/documentation/web-search/get-started)를 넣는다.
  - SearXNG(키 없음): `docker/.env`에 `SEARXNG_SECRET`(`python -c "import secrets; print(secrets.token_hex(32))"`)을 넣고 `docker compose --env-file docker/.env -f docker/docker-compose.yml --profile search up -d searxng`로 띄운 뒤 `PERSONAL_OS_WEB_SEARCH_PROVIDER=searxng`를 준다. 주소는 네이티브 `http://127.0.0.1:8888`, 개발 Docker `http://searxng:8080`이 기본값이다. 직접 운영하는 인스턴스는 [settings.yml](docker/searxng/settings.yml)처럼 `search.formats`에 `json`을 허용해야 한다.

## 운영 실행과 업데이트

```bash
cp docker/env.sample docker/.env   # 서버에서 비밀값 채우기
docker compose --env-file docker/.env -f docker/compose.production.yml up -d --build
```

nginx 게이트웨이만 `127.0.0.1:5173`을 열고 나머지는 내부 네트워크에 둔다. 외부 호출은 HTTPS 허용 목록 프록시만 거치며, 임베딩 모델은 미리 로컬에 받아 둬야 한다. 개인 데이터를 넣기 전에 DB·문서·키가 놓이는 디스크(Windows라면 WSL/Docker 가상 디스크 위치와 BitLocker)가 OS 수준에서 암호화되어 있는지 확인한다. `/settings/security`는 읽기 전용 진단이며, `unverified`는 암호화를 증명하지 않는다. loopback 밖으로 공개하려면 앞단에 인증·TLS 리버스 프록시가 필요하다([.env.example](.env.example)의 `PERSONAL_OS_ALLOWED_HOSTS` 주석 참고).

보안 업데이트에는 `uv.lock`·`frontend/yarn.lock`뿐 아니라 런타임 이미지도 포함한다. 재시작만으로는 이전 이미지가 그대로 쓰인다. 백업하고 쓰기를 멈춘 뒤 다음을 실행하고, 실행 중인 버전을 확인한다.

```bash
docker compose --env-file docker/.env -f docker/compose.production.yml build --pull
docker compose --env-file docker/.env -f docker/compose.production.yml pull embeddings
docker compose --env-file docker/.env -f docker/compose.production.yml up -d
```

`frontend/package.json`의 resolutions(`postcss-selector-parser` 7.x, `fast-uri`, Orval의 `undici`)는 보안 패치용이다. upstream이 고친 버전을 내기 전까지 유지한다.

## 백업

restic은 따로 설치한다. 앱과 worker를 멈추고, 쓰기가 멈춘 상태에서 custom-format `pg_dump`를 만든 뒤 암호화된 저장소에서 staging한다. 비밀번호 파일과 토큰 암호화 키는 백업 저장소 밖에 따로 보관한다.

```bash
export RESTIC_REPOSITORY=/absolute/local/encrypted-backups
export RESTIC_PASSWORD_FILE=/absolute/private/restic-password
uv run python scripts/local_backup.py backup --data-dir ./data --settings-file .env --postgres-dump /path/to/database.dump --staging-dir /encrypted/staging --confirm-app-stopped --init
uv run python scripts/local_backup.py restore-check --staging-dir /encrypted/staging --postgres-image personal-os-postgres-vector:17-alpine
```

복원 확인은 폐기용 디렉터리·DB에서만 하며 실행 중인 설치를 덮어쓰지 않는다. 네이티브 migration `--apply`가 자동으로 만든 암호화 백업을 복원 확인에 쓰려면 암호화된 staging에만 풀어서 위 도구에 넘긴다.

```bash
umask 077
uv run python -c 'from pathlib import Path; from cryptography.fernet import Fernet; import sys; Path(sys.argv[3]).write_bytes(Fernet(Path(sys.argv[2]).read_bytes()).decrypt(Path(sys.argv[1]).read_bytes()))' /path/to/archive.pgdump.fernet /separate/path/to/archive.key /encrypted/staging/database.dump
```
