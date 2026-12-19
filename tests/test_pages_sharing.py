"""Phase 2 (D5-D7): shared notes reach the advisor only behind both consents, and nothing else does.

Every test inspects what would leave the machine: the request the fake provider receives, or the snapshot that a
later turn would resend. Synthetic content only.
"""
import asyncio
import json
from datetime import date, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.enums.context_category import ALL_CATEGORIES, Category
from app.modules.advisor.advisor_manager import advisor_manager
from app.modules.advisor.proposal_manager import proposal_manager
from app.modules.advisor.errors import ProposalError
from app.modules.advisor.types import AskOptions
from app.modules.context.privacy_manager import privacy_manager
from app.modules.context.source_policy import source_allowed
from app.modules.database import db
from app.modules.database.model import AdvisorMessage, ContextSnapshot, Page, PageChunk, PageRevision
from app.modules.documents import embedding
from app.modules.pages import indexer, notes_search, page_manager
from app.schema.page_schema import PageCreate, PagePatch

SHARED = "NOTEMARK-SHARED-4H1"
PRIVATE = "NOTEMARK-PRIVATE-8P3"
ON = AskOptions(categories=frozenset(ALL_CATEGORIES), note_search=True)
OFF = AskOptions(categories=frozenset(ALL_CATEGORIES))


def doc(*paragraphs):
    return {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": p}]} for p in paragraphs]}


@pytest.fixture(autouse=True)
def fast_index(monkeypatch):
    monkeypatch.setattr(page_manager, "INDEX_IDLE", timedelta(0))

    async def embed(texts):
        return [[1.0, 0.0, 0.0] for _ in texts]

    monkeypatch.setattr(embedding, "embed_texts", embed)
    monkeypatch.setattr(embedding, "embed_query", lambda text: [1.0, 0.0, 0.0])


def index_all(session):
    while asyncio.run(indexer.process_one(db)):
        pass
    session.expire_all()


def new_page(session, title, text, **fields):
    return page_manager.create(session, PageCreate(request_id=uuid4().hex, title=title, content=doc(text), **fields))


def ask(session, conversation, query, options):
    async def collect():
        return [event async for event in advisor_manager.ask(session, conversation, query, options)]
    return asyncio.run(collect())


def sent(fake_provider):
    return json.dumps([request.input for request in fake_provider.requests], ensure_ascii=False)


def context(request):
    return json.loads(next(i["content"] for i in request.input if i["role"] == "developer"
                           and i["content"].startswith("Context Package")).split("\n", 1)[1])


@pytest.fixture
def notes(session):
    shared = new_page(session, "이직 고민", f"퇴사 후 이직 준비 {SHARED}", sharing_enabled=True, categories=["career"])
    private = new_page(session, "비공개 일기", f"이직 준비와 퇴사 고민 {PRIVATE}")
    index_all(session)
    return shared, private


# ---- indexing ----------------------------------------------------------------------------------------------

def test_index_pins_a_revision_without_touching_the_page(session):
    page = new_page(session, "회고", "이번 주 운동을 세 번 했다", sharing_enabled=True)
    edited_at, version = page.updated_at, page.version
    index_all(session)
    page = session.get(Page, page.id)
    assert (page.index_status, page.version, page.updated_at) == ("ready", version, edited_at)
    revision = session.get(PageRevision, page.indexed_revision_id)
    assert revision.pinned and revision.page_id == page.id
    chunk = session.scalar(select(PageChunk).where(PageChunk.revision_id == revision.id))
    assert "운동을 세 번" in chunk.text and chunk.embedding is not None
    # An edit inside the merge window starts a new revision: the cited one never changes.
    page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=version,
                                                    content=doc("이번 주 운동을 네 번 했다")))
    session.expire_all()
    assert session.get(PageRevision, revision.id).content == doc("이번 주 운동을 세 번 했다")
    assert session.get(Page, page.id).index_status == "pending"


def test_mentions_reach_the_index_as_labels_only(session):
    body = {"type": "doc", "content": [{"type": "paragraph", "content": [
        {"type": "text", "text": "목표 "}, {"type": "recordMention", "attrs": {"table": "goals", "id": 7, "label": "마라톤"}}]}]}
    page = page_manager.create(session, PageCreate(request_id=uuid4().hex, title="메모", content=body, sharing_enabled=True))
    index_all(session)
    text = session.scalar(select(PageChunk.text).where(PageChunk.page_id == page.id))
    assert "마라톤" in text and "pos://" not in text and "goals" not in text


def test_without_the_embedding_server_notes_stay_searchable_by_words(session, monkeypatch):
    async def down(texts):
        raise ValueError("embedding_model_mismatch")  # not transient: no retry, text_only at once

    monkeypatch.setattr(embedding, "embed_texts", down)
    page = new_page(session, "독서", "몰입에 관한 책을 읽었다", sharing_enabled=True)
    index_all(session)
    assert session.get(Page, page.id).index_status == "text_only"
    result = notes_search.search(session, "몰입 책")
    assert [c["page_id"] for c in result.data["citations"]] == [page.id]
    assert {"code": "note_semantic_search_unavailable", "category": "notes"} in result.flags


# ---- what is visible -----------------------------------------------------------------------------------------

def test_only_shared_live_topic_allowed_pages_are_searched(session, notes):
    shared, private = notes
    assert [c["page_id"] for c in notes_search.search(session, "이직 준비").data["citations"]] == [shared.id]
    # A topic exclusion hides pages on that topic, and pages without a topic (unknown).
    untagged = new_page(session, "메모", "이직 준비 체크리스트", sharing_enabled=True)
    index_all(session)
    assert {c["page_id"] for c in notes_search.search(session, "이직 준비").data["citations"]} == {shared.id, untagged.id}
    assert notes_search.search(session, "이직 준비", frozenset({Category.CAREER})).data["citations"] == []
    assert [c["page_id"] for c in notes_search.search(session, "이직 준비", frozenset({Category.HEALTH})).data["citations"]] \
        == [shared.id]
    privacy_manager.set_excluded(session, [Category.CAREER])
    assert notes_search.search(session, "이직 준비").data["citations"] == []
    privacy_manager.set_excluded(session, [])
    page_manager.trash(session, shared.id)
    assert [c["page_id"] for c in notes_search.search(session, "이직 준비").data["citations"]] == [untagged.id]


def test_pending_index_is_reported_not_hidden(session, notes):
    shared, _ = notes
    page_manager.update(session, shared.id, PagePatch(request_id=uuid4().hex, expected_version=shared.version,
                                                      content=doc("새로 쓴 내용")))
    result = notes_search.search(session, "이직 준비")
    assert {"code": "notes_index_pending", "category": "notes", "count": 1} in result.flags
    # The pinned revision is still what is found until the new one is indexed.
    assert [c["revision_id"] for c in result.data["citations"]] == [session.get(Page, shared.id).indexed_revision_id]


# ---- final payload -----------------------------------------------------------------------------------------

def test_note_text_is_sent_only_when_shared_and_searched(session, notes, fake_provider):
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", OFF)
    assert SHARED not in sent(fake_provider) and PRIVATE not in sent(fake_provider)
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    package = context(fake_provider.requests[-1])
    citation = package["data"]["search_notes"]["citations"][0]
    assert citation["ref"].startswith("page_chunks:") and SHARED in citation["text"]
    assert package["note_dependencies"] == [{"page_id": shared.id, "revision_id": citation["revision_id"]}]
    assert package["note_categories"] == ["career"] and package["document_scope"]["notes_enabled"] is True
    assert PRIVATE not in sent(fake_provider)


def test_preview_shows_the_same_note_citations(session, notes, fake_provider):
    preview = advisor_manager.preview(session, "이직 준비 노트 보여줘", None, ON)
    assert [c["page_id"] for c in preview["note_citations"]] == [notes[0].id]
    assert PRIVATE not in json.dumps(preview, ensure_ascii=False, default=str)
    assert fake_provider.requests == []


@pytest.mark.parametrize("change", ["none", "unshare", "trash", "exclude", "off", "purge"])
def test_a_turn_that_cited_a_note_is_not_resent_after_consent_changes(session, notes, fake_provider, change):
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    fake_provider.reply = f"노트에 따르면 {SHARED} 입니다."
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    answer = session.scalar(select(AdvisorMessage).where(AdvisorMessage.conversation_id == conversation.id,
                                                        AdvisorMessage.role == "assistant"))
    assert source_allowed(session, [{"table": "advisor_messages", "id": answer.id}], frozenset(),
                          document_scope={"enabled": True, "document_ids": [], "notes_enabled": True})
    options = ON
    if change == "unshare":
        page = session.get(Page, shared.id)
        page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=page.version,
                                                        sharing_enabled=False))
    elif change == "trash":
        page_manager.trash(session, shared.id)
    elif change == "exclude":
        privacy_manager.set_excluded(session, [Category.CAREER])
    elif change == "off":
        options = OFF
    elif change == "purge":
        page_manager.trash(session, shared.id)
        page_manager.purge(session, shared.id)
    fake_provider.reply = "새 답변"
    fake_provider.requests.clear()
    ask(session, conversation, "이어서 정리해줘", options)
    # Control: with consent unchanged the earlier answer is replayed, so the other cases are not vacuous.
    assert (SHARED in sent(fake_provider)) is (change == "none")


def test_purge_with_evidence_deletes_the_captured_context(session, notes, fake_provider):
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    snapshot_id = context(fake_provider.requests[-1])["context_snapshot_id"]
    page_manager.trash(session, shared.id)
    page_manager.purge(session, shared.id, purge_evidence=True)
    session.expire_all()
    assert session.get(ContextSnapshot, snapshot_id) is None
    messages = session.scalars(select(AdvisorMessage).where(AdvisorMessage.context_snapshot_id.is_(None),
                                                           AdvisorMessage.conversation_id == conversation.id)).all()
    assert all(m.context_purged for m in messages if m.role == "assistant")


def test_without_purge_evidence_the_snapshot_is_tainted(session, notes, fake_provider):
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    snapshot_id = context(fake_provider.requests[-1])["context_snapshot_id"]
    page_manager.trash(session, shared.id)
    page_manager.purge(session, shared.id)
    session.expire_all()
    assert session.get(ContextSnapshot, snapshot_id).payload["source_purged"] is True


# ---- approved writes -----------------------------------------------------------------------------------------

def test_note_append_is_a_proposal_until_approved(session, notes, fake_provider):
    shared, private = notes
    valid, dropped = proposal_manager.valid_proposals(session, [
        {"action": "note_append", "payload": {"page_id": shared.id, "text": "추가할 문장"}},
        {"action": "note_append", "payload": {"page_id": private.id, "text": "비공개 페이지에는 안 됨"}},
        {"action": "note_append", "payload": {"text": "  "}},
    ])
    assert len(valid) == 1 and dropped == 2
    with pytest.raises(ProposalError):
        proposal_manager.record(session, None, None, [
            {"action": "note_append", "payload": {"page_id": private.id, "text": "x"}}], [])
    session.rollback()
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    actions, _ = proposal_manager.record(session, conversation.id, None, [
        {"action": "note_append", "payload": {"record_date": "2026-12-01", "text": "첫 줄\n둘째 줄"}}], [])
    session.commit()
    assert session.scalar(select(Page).where(Page.kind == "journal", Page.record_date == date(2026, 12, 1))) is None
    ref = proposal_manager.approve(session, actions[0].id)
    journal = session.get(Page, ref["id"])
    texts = [b["content"][0]["text"] for b in journal.content["content"] if b.get("content")]
    assert journal.kind == "journal" and texts == ["첫 줄", "둘째 줄"] and journal.index_status == "pending"
    assert journal.sharing_enabled is False  # an appended journal stays private


def test_note_append_never_edits_existing_text(session, notes):
    shared, _ = notes
    before, version = session.get(Page, shared.id).content["content"], shared.version
    actions, _ = proposal_manager.record(session, None, None, [
        {"action": "note_append", "payload": {"page_id": shared.id, "text": "덧붙임"}}], [])
    session.commit()
    proposal_manager.approve(session, actions[0].id)
    page = session.get(Page, shared.id)
    assert page.content["content"][:len(before)] == before
    assert page.content["content"][-1]["content"][0]["text"] == "덧붙임"
    assert page.version == version + 1


def test_the_runtime_offers_note_search_only_when_turned_on():
    from types import SimpleNamespace

    from app.modules.advisor.runtime.adapters import read_tools
    assert "search_notes" in read_tools(SimpleNamespace(options=ON))
    assert "search_notes" not in read_tools(SimpleNamespace(options=OFF))


# ---- PR #18 review fixes -----------------------------------------------------------------------------------

def test_sharing_starts_at_the_current_text_not_an_older_index(session):
    """Text deleted before sharing is never searched, even though the unshared page was indexed with it."""
    page = new_page(session, "메모", f"이직 준비 {PRIVATE}")
    index_all(session)
    page = session.get(Page, page.id)
    page = page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=page.version,
                                                           content=doc("이직 준비 체크리스트")))
    page = page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=page.version,
                                                           sharing_enabled=True))
    result = notes_search.search(session, "이직 준비")
    assert result.data["citations"] == [] and {"code": "notes_index_pending", "category": "notes", "count": 1} in result.flags
    assert session.scalar(select(PageChunk.id).where(PageChunk.page_id == page.id)) is None
    index_all(session)
    citations = notes_search.search(session, "이직 준비").data["citations"]
    assert [c["page_id"] for c in citations] == [page.id] and PRIVATE not in json.dumps(citations, ensure_ascii=False)


def test_sharing_an_unchanged_indexed_page_is_searchable_at_once(session):
    page = new_page(session, "메모", "이직 준비 체크리스트")
    index_all(session)
    page = session.get(Page, page.id)
    indexed = page.indexed_revision_id
    page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=page.version,
                                                    sharing_enabled=True))
    assert [c["revision_id"] for c in notes_search.search(session, "이직 준비").data["citations"]] == [indexed]


def test_a_remote_embedding_address_keeps_notes_word_only(session, monkeypatch):
    from dataclasses import replace

    async def never(texts):
        raise AssertionError("page text must not reach a remote embedding server")

    monkeypatch.setattr(indexer, "settings", replace(indexer.settings, embedding_url="http://192.0.2.10:11434"))
    monkeypatch.setattr(embedding, "embed_texts", never)
    monkeypatch.setattr(embedding, "embed_query", lambda text: (_ for _ in ()).throw(AssertionError("query")))
    page = new_page(session, "독서", "몰입에 관한 책을 읽었다", sharing_enabled=True)
    unshared = new_page(session, "일기", "몰입이 안 되는 날")
    index_all(session)
    for row in (session.get(Page, page.id), session.get(Page, unshared.id)):
        assert (row.index_status, row.index_error) == ("text_only", "embedding_not_local")
    assert [c["page_id"] for c in notes_search.search(session, "몰입 책").data["citations"]] == [page.id]
    for url, local in [("http://127.0.0.1:11434", True), ("http://localhost:8080", True),
                       ("http://embeddings:8080", True), ("https://api.example.com", False), ("ftp://127.0.0.1", False)]:
        monkeypatch.setattr(indexer, "settings", replace(indexer.settings, embedding_url=url))
        assert indexer.embedding_is_local() is local


def test_a_slow_embedding_keeps_its_lease_and_words_are_searchable_meanwhile(session, monkeypatch):
    monkeypatch.setattr(indexer, "LEASE_SECONDS", 1)
    monkeypatch.setattr(indexer, "HEARTBEAT_SECONDS", 0.2)
    seen = {}

    async def slow(texts):
        with db.session() as other:
            seen["words"] = [c["page_id"] for c in notes_search.search(other, "운동 기록").data["citations"]]
        await asyncio.sleep(2.5)  # longer than the lease: only renewal keeps it
        return [[1.0, 0.0, 0.0] for _ in texts]

    monkeypatch.setattr(embedding, "embed_texts", slow)
    page = new_page(session, "운동", "이번 주 운동 기록", sharing_enabled=True)
    index_all(session)
    assert seen["words"] == [page.id]
    assert session.get(Page, page.id).index_status == "ready"
    assert session.scalar(select(PageChunk.embedding).where(PageChunk.page_id == page.id)) is not None


def test_a_turn_that_replayed_a_note_answer_inherits_its_dependency(session, notes, fake_provider):
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    fake_provider.reply = f"노트에 따르면 {SHARED} 입니다."
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    fake_provider.reply = "INDIRECT-ANSWER-7Q 앞 답변을 이어서 정리했습니다."
    ask(session, conversation, "앞 답변을 이어서 정리해줘", ON)
    follow_up = context(fake_provider.requests[-1])
    assert {d["page_id"] for d in follow_up.get("note_dependencies", [])} == {shared.id}
    fake_provider.requests.clear()
    fake_provider.reply = "새 답변"
    ask(session, conversation, "다른 이야기", OFF)  # neither answer is resent, and the request is not failed
    assert fake_provider.requests and "INDIRECT-ANSWER-7Q" not in sent(fake_provider) and SHARED not in sent(fake_provider)


def test_procedures_learned_from_notes_follow_the_request_scope(session, notes, fake_provider):
    from app.modules.advisor.types import source_scope
    from app.modules.context.source_policy import procedures_sendable
    from app.modules.database.model import Playbook, PlaybookRevision
    from app.modules.playbooks.selection import catalog_context, eligible_revisions
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    snapshot_id = context(fake_provider.requests[-1])["context_snapshot_id"]
    playbook = Playbook(slug="노트-절차", status="active", source="advisor")
    session.add(playbook)
    session.flush()
    revision = PlaybookRevision(playbook_id=playbook.id, revision=1, title="노트에서 배운 절차", summary="요약",
                                triggers=["이직"], categories=["career"], body="1. 확인한다.", status="active",
                                source="advisor", source_references=[{"table": "context_snapshots", "id": snapshot_id}])
    session.add(revision)
    session.commit()
    ref = [{"table": "playbook_revisions", "id": revision.id}]
    assert [r.id for _, r in eligible_revisions(session, frozenset(), scope=source_scope(ON))] == [revision.id]
    assert eligible_revisions(session, frozenset(), scope=source_scope(OFF)) == []
    assert catalog_context(session, frozenset(), "이직", scope=source_scope(OFF))[0]["items"] == {}
    assert procedures_sendable(session, ref, frozenset(), source_scope(ON))
    assert not procedures_sendable(session, ref, frozenset(), source_scope(OFF))
    fake_provider.requests.clear()
    ask(session, conversation, "이직 고민", OFF)
    assert "노트에서 배운 절차" not in sent(fake_provider)


def test_purging_a_note_follows_copies_through_messages_summaries_and_derivations(session, notes, fake_provider):
    from app.modules.database.model import AdvisorConversation, ConversationSummary
    shared, _ = notes
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    answer = session.scalar(select(AdvisorMessage).where(AdvisorMessage.conversation_id == conversation.id,
                                                        AdvisorMessage.role == "assistant"))
    other = AdvisorConversation(title="다른 상담")
    session.add(other)
    session.flush()
    summary = ConversationSummary(conversation_id=conversation.id, first_message_id=answer.id,
                                  last_message_id=answer.id, content="요약", generator="graph_summary_v1",
                                  source_references=[{"table": "advisor_messages", "id": answer.id}])
    session.add(summary)
    session.flush()

    def snapshot(key, refs=(), derived=()):
        session.add(ContextSnapshot(id=key, conversation_id=other.id, context_categories=[], record_references=list(refs),
                                    source_updated_at={}, data_quality_flags=[],
                                    payload={"data": {}, "derived_snapshot_ids": list(derived)}, content_hash=key))

    snapshot("via-message", [{"table": "advisor_messages", "id": answer.id}])
    snapshot("via-summary", [{"table": "conversation_summaries", "id": summary.id}])
    snapshot("via-derived", derived=["via-message"])
    snapshot("unrelated")
    session.commit()
    page_manager.trash(session, shared.id)
    page_manager.purge(session, shared.id, purge_evidence=True)
    session.expire_all()
    assert [session.get(ContextSnapshot, key) is None for key in ("via-message", "via-summary", "via-derived")] == \
        [True, True, True]
    assert session.get(ContextSnapshot, "unrelated") is not None


def test_a_note_purge_waits_for_a_context_being_assembled(session):
    from sqlalchemy import text
    from app.modules.context.evidence_lock import EVIDENCE_LOCK_KEY, hold_evidence_lock
    with db.session() as assembling, db.session() as purging:
        hold_evidence_lock(assembling)
        assert purging.scalar(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": EVIDENCE_LOCK_KEY}) is False
        assembling.commit()
        assert purging.scalar(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": EVIDENCE_LOCK_KEY}) is True
        purging.rollback()


def test_note_append_rechecks_sharing_and_fixes_the_journal_day(session, notes, monkeypatch):
    shared, _ = notes
    actions, _ = proposal_manager.record(session, None, None, [
        {"action": "note_append", "payload": {"page_id": shared.id, "text": "덧붙임"}},
        {"action": "note_append", "payload": {"text": "오늘 일기"}}], [])
    session.commit()
    page = session.get(Page, shared.id)
    page_manager.update(session, page.id, PagePatch(request_id=uuid4().hex, expected_version=page.version,
                                                    sharing_enabled=False))
    with pytest.raises(ProposalError):
        proposal_manager.approve(session, actions[0].id)
    assert "덧붙임" not in json.dumps(session.get(Page, shared.id).content, ensure_ascii=False)
    proposed_day = date.fromisoformat(actions[1].payload["record_date"])
    from app.modules.finance import clock
    monkeypatch.setattr(clock, "local_today", lambda: proposed_day + timedelta(days=1))  # approved after midnight
    journal = session.get(Page, proposal_manager.approve(session, actions[1].id)["id"])
    assert journal.record_date == proposed_day


def test_note_citations_are_checked_against_the_excerpts_sent(session, notes, fake_provider):
    from types import SimpleNamespace
    from app.modules.advisor.requests import build_request
    from app.modules.advisor.runtime.nodes import answer as answer_node
    from app.modules.advisor.runtime.schemas import FinalAnswer
    from app.modules.context.snapshots import to_package
    from app.modules.context.types import HistoryDecision
    from app.modules.llm.errors import AdvisorError
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    ask(session, conversation, "내 노트에서 이직 준비 내용을 알려줘", ON)
    package = context(fake_provider.requests[-1])
    sent_ref = package["data"]["search_notes"]["citations"][0]["ref"]
    snapshot = session.get(ContextSnapshot, package["context_snapshot_id"])

    def run(text):
        async def progress(*args, **kwargs):
            return None

        async def call(*args, **kwargs):
            return FinalAnswer(answer=text, proposals=[], memories=[])
        ctx = SimpleNamespace(session=session, progress=progress, call=call)
        state = {"model_calls": 0, "limitations": [], "results": {}, "scenarios": [], "query": "질문",
                 "snapshot_id": snapshot.id}
        return asyncio.run(answer_node.finish(ctx, state))

    assert run(f"노트에 적혀 있습니다 [{sent_ref}]")["answer"]
    with pytest.raises(AdvisorError) as error:
        run("노트에 적혀 있습니다 [page_chunks:987654]")
    assert error.value.provider_code == "invalid_citation"
    # Replayed later without that excerpt, the old note citation is dropped from the resent text.
    old = SimpleNamespace(id=1, role="assistant", content=f"앞선 답변 [{sent_ref}]")
    empty = to_package(snapshot, False)
    empty = type(empty)(**{**empty.__dict__, "payload": {**empty.payload, "data": {}}})
    request = build_request("m", HistoryDecision([old], [], []), empty, "질문", frozenset())
    replayed = next(item["content"] for item in request.input if item["role"] == "assistant")
    assert sent_ref not in replayed and "[과거 노트 근거 생략]" in replayed
