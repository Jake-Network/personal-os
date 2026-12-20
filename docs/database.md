# DB 업그레이드와 복구

PostgreSQL만 지원한다. 실제 DB를 바꾸기 전에 앱과 worker의 쓰기를 멈추고, DB·문서(`app_data`)·토큰 암호화 키(`data/secret.key`)·설정을 함께 백업한다. PostgreSQL 백업은 자동으로 만들어지지 않는다. 스키마 불일치를 `alembic stamp head`, 테이블 재생성, 볼륨 삭제로 덮지 않는다.

## 업그레이드

**Docker:** 컨테이너가 DB 준비와 migration 잠금을 기다린 뒤 이미지에 포함된 Alembic `head`까지 업그레이드한다. 실패하면 서버를 시작하지 않는다. 대기 한도는 `PERSONAL_OS_MIGRATION_TIMEOUT_SECONDS`(기본 60초)이고, 정비 명령에서 자동 업그레이드를 건너뛰려면 `PERSONAL_OS_AUTO_MIGRATE=0`을 준다. Alembic 이력이 없는 DB나 이미지가 모르는 revision이면 시작을 거부하며, 자동 stamp나 downgrade는 하지 않는다.

**네이티브:** `uvicorn` 시작은 빈 DB만 초기화한다. 기존 DB는 다음 명령으로 올린다.

```bash
uv run python -m app.modules.database.migration_manager   # 읽기 전용 계획
uv run python -m app.modules.database.migration_manager --apply --backup-dir /encrypted/migration-backups --backup-key-dir /separate/private/migration-backup-keys
```

`--apply`는 `pg_dump`로 암호화된 복구 지점을 만들고 검증한 뒤에만 stamp·트리거·upgrade를 수행한다. PostgreSQL 클라이언트 도구가 없거나 백업이 실패하면 DB를 바꾸기 전에 멈춘다. `service=`나 `PGSERVICE`는 다른 DB를 고를 수 있어 거부하므로 명시적인 연결 설정을 쓴다. 백업 폴더와 키 폴더는 서로 분리하고 디렉터리 `0700`·파일 `0600` 권한의 암호화된 저장소에 둔다. 기본 위치는 데이터 폴더의 `migration-backups`와 `~/.local/share/personal-os/migration-backup-keys`다.

## 이력이 없는 기존 create_all DB

테이블은 있지만 Alembic 이력이 없는 DB는 Docker 자동 업그레이드가 시작을 거부한다. 백업하고 쓰기를 멈춘 뒤 새 앱 이미지를 빌드하고 검사한다.

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yml build app
make db-adopt-legacy             # 검사만
make db-adopt-legacy APPLY=1     # 검사한 옛 revision을 채택하고 최신까지 적용
```

검사는 frozen `0001`–`0004` revision을 재생한 스키마와 비교한다. 테이블·열·타입·제약·인덱스가 하나라도 다르면 아무것도 바꾸지 않고 거부한다. 이미 이력이 있는 DB는 덮어쓰지 않는다. 상태 확인은 `make db-current db-history db-check`로 한다.

## 롤백 주의

문서 기능의 첫 revision `6581e3048ce0` 이전으로 내리면 업로드 파일·문서 버전·본문·임베딩이 삭제된다. 필요한 문서는 미리 따로 보관한다.

## PostgreSQL 이미지와 collation

DB 이미지는 `postgres:17-alpine`(musl)에 고정한 pgvector를 빌드해 쓴다. 같은 PostgreSQL major 버전이라도 다른 libc·locale·ICU 환경에서 만든 볼륨을 그대로 연결하면 정렬 규칙과 텍스트 인덱스가 어긋날 수 있다. 이미 Debian/glibc 이미지(예: `pgvector/pgvector:pg17`)로 초기화한 볼륨도 Alpine에 직접 붙이지 않는다. OS·libc를 바꿀 때는 기존 환경에서 논리 백업을 만들고, 새 볼륨을 대상 이미지로 초기화한 뒤 `pg_dump`/`pg_restore`로 복원한다. 원래 볼륨은 복원 검증이 끝날 때까지 남겨 둔다.

`make db-collation-check`와 앱 시작 전 검사는 기록된 collation 버전과 실제 버전이 다르면 거부한다. 같은 provider에서 라이브러리 버전만 바뀐 경우에만, 영향을 확인한 뒤 인덱스를 재구축하고 버전을 갱신한다. 앱은 이를 자동으로 실행하지 않는다. `REFRESH VERSION`만 실행하면 경고만 사라지고 인덱스는 복구되지 않는다.

```sql
SELECT datname, datlocprovider, datcollate, datctype, datcollversion,
       pg_database_collation_actual_version(oid)
FROM pg_database WHERE datname = current_database();
-- 같은 provider에서 재구축이 적절함을 확인한 경우, 트랜잭션 밖에서:
REINDEX DATABASE personal_os;
ALTER DATABASE personal_os REFRESH COLLATION VERSION;
```
