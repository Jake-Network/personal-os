"""Runtime paths around shared notes (PR #18 review): learning reflection never reuses a question's note consent.

Assertions inspect what the scripted provider received. Synthetic content only.
"""
import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest

from app.modules.documents import embedding
from app.modules.pages import indexer, page_manager
from app.schema.page_schema import PageCreate
from tests.test_agent_loop import FINAL, consult, env, outbound, package, reflect  # noqa: F401 (env is a fixture)

MARK = "NOTEMARK-RUNTIME-5K2"


@pytest.fixture(autouse=True)
def fast_index(monkeypatch):
    monkeypatch.setattr(page_manager, "INDEX_IDLE", timedelta(0))

    async def embed(texts):
        return [[1.0, 0.0, 0.0] for _ in texts]

    monkeypatch.setattr(embedding, "embed_texts", embed)
    monkeypatch.setattr(embedding, "embed_query", lambda text: [1.0, 0.0, 0.0])


def shared_note(database):
    with database.session() as session:
        page_manager.create(session, PageCreate(request_id=uuid4().hex, title="이직 고민", sharing_enabled=True,
            categories=["career"], content={"type": "doc", "content": [{"type": "paragraph", "content": [
                {"type": "text", "text": f"퇴사 후 이직 준비 {MARK}"}]}]}))
    while asyncio.run(indexer.process_one(database)):
        pass


def test_reflection_does_not_reuse_the_questions_note_search(env):
    client, database, provider = env
    shared_note(database)
    answer = {**FINAL, "answer": f"노트에 따르면 {MARK} 입니다."}
    run, requests = consult(client, database, provider, "note-src", "내 노트에서 이직 준비 내용을 알려줘",
                            replies=(answer,), note_search=True)
    assert run["status"] == "completed" and MARK in outbound(requests[0])
    provider.replies.append({"nothing_to_learn": True, "playbooks": [], "memories": []})
    job = reflect(client, database, run)
    assert job.status == "completed", job.last_error
    assert job.result["source_withheld"] is True
    assert MARK not in outbound(provider.requests[-1])
    assert package(provider.requests[-1])["document_scope"]["notes_enabled"] is False
    assert "search_notes" not in package(provider.requests[-1])["data"]
