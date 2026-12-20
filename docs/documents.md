# 개인 문서 상담 설정

문서함(`/documents`)에는 PDF·Markdown·TXT를 올린다. 임베딩은 로컬 Ollama나 DenseCore에서 만들고 PostgreSQL pgvector로 검색한다. 답변은 설정에서 고른 LLM 연결로 만들기 때문에, 외부 제공자를 골랐다면 검색된 발췌문과 대화 이력이 그 제공자에게 전달된다. ChatGPT/Codex 구독 로그인은 임베딩에 쓰지 않으며, 임베딩이 실패해도 다른 서비스로 자동 전환하지 않는다.

지원 한도: 파일당 10MB, 추출 텍스트 50만 자, 500페이지·500조각. 스캔 PDF OCR과 암호화 PDF는 지원하지 않는다.

## Ollama (기본)

```sh
cp docker/env.sample docker/.env   # POSTGRES_PASSWORD 설정
docker compose --env-file docker/.env -f docker/docker-compose.yml --profile rag up -d --build
docker compose --env-file docker/.env -f docker/docker-compose.yml exec embeddings ollama pull bge-m3
```

모델은 처음 한 번 내려받으며 약 1.2GB를 쓰고 CPU로도 실행된다. Docker 앱의 기본 임베딩 주소는 내부 서비스 `http://embeddings:11434`다. 호스트에서 백엔드를 실행할 때는 Ollama를 따로 띄우고 다음 값을 쓴다.

```sh
export EMBEDDING_URL=http://127.0.0.1:11434
export EMBEDDING_PROVIDER=ollama
export EMBEDDING_MODEL=bge-m3
export EMBEDDING_DIMENSIONS=1024
```

## DenseCore와 Qwen3 임베딩

```sh
export EMBEDDING_PROVIDER=densecore
export EMBEDDING_URL=http://127.0.0.1:18080        # /v1 없이, 앱 컨테이너에서 닿는 주소
export EMBEDDING_MODEL=Qwen3-Embedding-0.6B
export EMBEDDING_DIMENSIONS=1024
export EMBEDDING_DENSECORE_MODEL_ID=Qwen3-Embedding-0.6B-Q8_0   # GET /v1/models의 data[0].id와 정확히 일치
```

앱은 색인 작업의 시작과 끝에 `/v1/models`로 로드된 모델을 확인하고, 도중에 모델이 바뀌면 작업을 실패시킨다. 이 ID는 파일명 기반이므로 실제 가중치까지 검증하지는 못한다. 한 서버를 임베딩 전용으로 쓰고 색인 도중 모델을 바꾸지 않는다.

## 모델을 바꿀 때

모델·양자화·차원을 바꾸면 `EMBEDDING_MODEL`에 구별되는 이름을 주고 기존 문서를 다시 색인한다. 그러지 않으면 서로 다른 벡터 공간이 섞인다. 이름이 다른 기존 벡터는 검색에서 빠진다. 문서 상세의 **다시 색인**(또는 `POST /api/documents/{id}/reindex`)은 저장된 파일을 다시 처리하며, 새 버전이 준비될 때까지 이전 버전으로 검색한다.

DB 이미지와 업그레이드는 [database.md](database.md)를 따른다.
