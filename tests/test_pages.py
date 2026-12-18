"""Pages: versioned saves, receipts, revisions, tree, trash, journals, properties, title search, attachments."""
import threading
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.modules.database import db
from app.modules.database.model import (
    CareerRecord, DecisionJournalEntry, Goal, JobApplication, Page, PageAttachment, PageRevision, PageWriteReceipt,
)
from app.modules.pages import page_manager as manager
from app.schema.page_schema import PageCreate, PagePatch

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
DOC = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "합성 본문"}]}]}


def doc_text(value):
    return {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": value}]}]}


def rid():
    return "req-" + uuid4().hex


def new(client, **body):
    response = client.post("/api/pages", json={"request_id": rid(), **body})
    assert response.status_code == 201, response.text
    return response.json()


def save(client, page, request_id=None, **body):
    return client.patch(f"/api/pages/{page['id']}", json={
        "request_id": request_id or rid(), "expected_version": page["version"], **body})


def move(client, page, parent_id, index):
    response = client.post(f"/api/pages/{page['id']}/move", json={
        "request_id": rid(), "expected_version": client.get(f"/api/pages/{page['id']}").json()["version"],
        "parent_id": parent_id, "index": index})
    return response


# ---- create, save, receipts ------------------------------------------------------------------------

def test_create_defaults_and_detail(client):
    page = new(client, title="  합성 노트  ")
    assert page["title"] == "합성 노트" and page["kind"] == "note" and page["version"] == 1
    assert page["content"] == {"type": "doc", "content": []} and page["tags"] == []
    assert client.get(f"/api/pages/{page['id']}").json() == page
    assert client.get("/api/pages/999999").status_code == 404


def test_create_retry_with_same_request_id_creates_one_page(client, session):
    body = {"request_id": rid(), "title": "한 번만", "content": DOC}
    first = client.post("/api/pages", json=body)
    second = client.post("/api/pages", json=body)
    assert first.status_code == second.status_code == 201
    assert first.json()["id"] == second.json()["id"]
    assert session.scalar(select(Page.id).where(Page.title == "한 번만").limit(2)) == first.json()["id"]
    assert len(session.scalars(select(Page)).all()) == 1
    reused = client.post("/api/pages", json={**body, "title": "다른 내용"})
    assert reused.status_code == 409 and reused.json()["detail"]["code"] == "request_id_reused"


def test_save_increments_version_and_retry_is_idempotent(client):
    page = new(client, title="초안")
    request_id = rid()
    first = save(client, page, request_id, title="수정", content=DOC)
    assert first.status_code == 200 and first.json()["version"] == 2
    retry = save(client, page, request_id, title="수정", content=DOC)
    assert retry.status_code == 200 and retry.json()["version"] == 2
    assert client.get(f"/api/pages/{page['id']}").json()["content"] == DOC
    other = save(client, page, request_id, title="다른 수정")
    assert other.status_code == 409 and other.json()["detail"]["code"] == "request_id_reused"


def test_stale_expected_version_is_rejected_without_overwriting(client):
    page = new(client, title="원본")
    assert save(client, page, title="다른 탭에서 저장").status_code == 200
    stale = save(client, page, title="오래된 편집기", content=DOC)
    assert stale.status_code == 409
    assert stale.json()["detail"] == {"code": "version_conflict", "current_version": 2}
    current = client.get(f"/api/pages/{page['id']}").json()
    assert current["title"] == "다른 탭에서 저장" and current["content"] != DOC


def test_concurrent_saves_on_same_version_let_exactly_one_win(session):
    page = manager.create(session, PageCreate(request_id=rid(), title="경합"))
    barrier = threading.Barrier(2)
    results = []

    def writer(title):
        with db.session() as own:
            barrier.wait()
            try:
                manager.update(own, page.id, PagePatch(request_id=rid(), expected_version=1, title=title))
                results.append("ok")
            except manager.PageConflict as exc:
                results.append(exc.code)

    threads = [threading.Thread(target=writer, args=(t,)) for t in ("가", "나")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["ok", "version_conflict"]
    session.expire_all()
    assert session.get(Page, page.id).version == 2


def test_content_must_be_object_and_bounded(client, monkeypatch):
    assert client.post("/api/pages", json={"request_id": rid(), "content": ["x"]}).status_code == 422
    page = new(client)
    assert save(client, page, content=None).status_code == 422
    monkeypatch.setattr(manager, "MAX_CONTENT_BYTES", 100)
    big = save(client, page, content={"type": "doc", "text": "가" * 100})
    assert big.status_code == 422 and big.json()["detail"] == "content_too_large"
    assert client.post("/api/pages", json={"request_id": "bad id!"}).status_code == 422


def test_trashed_page_rejects_saves(client):
    page = new(client)
    client.post(f"/api/pages/{page['id']}/trash")
    response = save(client, page, title="휴지통 저장")
    assert response.status_code == 409 and response.json()["detail"]["code"] == "page_in_trash"


def test_retry_after_another_save_reports_conflict_instead_of_newer_state(client):
    page = new(client, title="원본")
    request_id = rid()
    first = save(client, page, request_id, title="탭 A")  # suppose this response was lost
    assert first.json()["version"] == 2
    assert save(client, first.json(), title="탭 B").json()["version"] == 3
    retry = save(client, page, request_id, title="탭 A")
    assert retry.status_code == 409
    assert retry.json()["detail"] == {"code": "version_conflict", "current_version": 3, "page_id": page["id"]}


def test_retry_waiting_on_the_row_lock_gets_the_first_result(session):
    """The retry checks receipts before the lock, then the original commits while it waits on the row."""
    import time

    page = manager.create(session, PageCreate(request_id=rid(), title="재시도"))
    body = PagePatch(request_id=rid(), expected_version=1, title="한 번")
    result = []

    def retry():
        with db.session() as own:
            try:
                result.append(manager.update(own, page.id, body).version)
            except manager.PageConflict as exc:
                result.append(exc.code)

    with db.session() as original:
        locked = manager.get(original, page.id, lock=True)
        worker = threading.Thread(target=retry)
        worker.start()
        time.sleep(0.5)  # the retry passed its first receipt check and now waits on the row
        locked.title, locked.version = "한 번", 2
        digest = manager._hash("update", page.id, manager._body(body))
        original.add(PageWriteReceipt(request_id=body.request_id, page_id=page.id, operation="update",
                                      payload_hash=digest, result_version=2))
        original.commit()
    worker.join()
    assert result == [2]


# ---- revisions ------------------------------------------------------------------------------------

def test_revisions_merge_within_window_and_split_after(client, monkeypatch):
    clock = [datetime(2026, 12, 19, 0, 0, tzinfo=UTC)]
    monkeypatch.setattr(manager, "now", lambda: clock[0])
    page = new(client, title="v1")
    page = save(client, page, title="v2").json()
    clock[0] += timedelta(minutes=5)
    page = save(client, page, title="v3").json()
    revisions = client.get(f"/api/pages/{page['id']}/revisions").json()
    assert [(r["reason"], r["title"], r["version"]) for r in revisions] == [("edit", "v3", 3), ("create", "v1", 1)]
    clock[0] += timedelta(minutes=11)
    page = save(client, page, title="v4").json()
    assert [r["title"] for r in client.get(f"/api/pages/{page['id']}/revisions").json()] == ["v4", "v3", "v1"]
    # Property-only saves bump the version but leave the history alone.
    page = save(client, page, status="active", tags=["점검"]).json()
    assert page["version"] == 5
    assert len(client.get(f"/api/pages/{page['id']}/revisions").json()) == 3


def test_restore_revision_saves_a_new_version_and_keeps_history(client):
    page = new(client, title="처음", content=DOC)
    first = client.get(f"/api/pages/{page['id']}/revisions").json()[0]
    page = save(client, page, title="나중", content={"type": "doc", "content": []}).json()
    body = {"request_id": rid(), "expected_version": page["version"]}
    restored = client.post(f"/api/pages/{page['id']}/revisions/{first['id']}/restore", json=body)
    assert restored.status_code == 200
    assert restored.json()["title"] == "처음" and restored.json()["content"] == DOC
    assert restored.json()["version"] == page["version"] + 1
    retry = client.post(f"/api/pages/{page['id']}/revisions/{first['id']}/restore", json=body)
    assert retry.json()["version"] == restored.json()["version"]
    history = client.get(f"/api/pages/{page['id']}/revisions").json()
    assert [r["reason"] for r in history] == ["restore", "edit", "create"]
    detail = client.get(f"/api/pages/{page['id']}/revisions/{history[1]['id']}").json()
    assert detail["title"] == "나중"
    stale = client.post(f"/api/pages/{page['id']}/revisions/{first['id']}/restore",
                        json={"request_id": rid(), "expected_version": page["version"]})
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "version_conflict"
    other = new(client)
    assert client.get(f"/api/pages/{other['id']}/revisions/{first['id']}").status_code == 404


# ---- tree and move --------------------------------------------------------------------------------

def test_children_are_ordered_and_move_renumbers_siblings(client):
    parent = new(client, title="부모")
    a, b, c = (new(client, title=t, parent_id=parent["id"]) for t in "abc")
    assert [p["position"] for p in (a, b, c)] == [0, 1, 2]
    moved = move(client, c, parent["id"], 0)
    assert moved.status_code == 200 and moved.json()["version"] == 2
    children = [p["title"] for p in client.get("/api/pages/tree").json() if p["parent_id"] == parent["id"]]
    assert children == ["c", "a", "b"]
    assert move(client, a, None, 99).json()["parent_id"] is None
    roots = [p["title"] for p in client.get("/api/pages/tree").json() if p["parent_id"] is None]
    assert roots == ["부모", "a"]


def test_move_rejects_cycles_missing_and_trashed_parents(client):
    root = new(client, title="root")
    child = new(client, title="child", parent_id=root["id"])
    grandchild = new(client, title="grandchild", parent_id=child["id"])
    assert move(client, root, grandchild["id"], 0).json()["detail"] == "cannot_move_into_own_subtree"
    assert move(client, root, root["id"], 0).status_code == 422
    assert move(client, child, 999999, 0).json()["detail"] == "parent_not_found"
    other = new(client, title="other")
    client.post(f"/api/pages/{other['id']}/trash")
    assert move(client, child, other["id"], 0).status_code == 409
    assert client.post("/api/pages", json={"request_id": rid(), "parent_id": other["id"]}).status_code == 409
    stale = client.post(f"/api/pages/{child['id']}/move", json={
        "request_id": rid(), "expected_version": 99, "parent_id": None, "index": 0})
    assert stale.json()["detail"]["code"] == "version_conflict"


def run_together(*calls):
    barrier = threading.Barrier(len(calls))
    results = [None] * len(calls)

    def run(index, call):
        with db.session() as own:
            barrier.wait()
            try:
                results[index] = call(own)
            except (manager.PageConflict, manager.PageInvalid) as exc:
                results[index] = str(exc)
            except Exception as exc:  # deadlocks or other database errors must not happen
                results[index] = exc

    threads = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


def test_concurrent_cross_moves_cannot_create_a_cycle(session):
    from app.schema.page_schema import PageMove
    a = manager.create(session, PageCreate(request_id=rid(), title="A"))
    b = manager.create(session, PageCreate(request_id=rid(), title="B"))
    for _ in range(5):
        session.expire_all()
        a, b = session.get(Page, a.id), session.get(Page, b.id)
        if a.parent_id or b.parent_id:  # reset both to the root for the next round
            child = a if a.parent_id else b
            manager.move(session, child.id, PageMove(request_id=rid(), expected_version=child.version, parent_id=None, index=0))
            session.expire_all()
            a, b = session.get(Page, a.id), session.get(Page, b.id)
        results = run_together(
            lambda s, a=a, b=b: manager.move(s, a.id, PageMove(request_id=rid(), expected_version=a.version, parent_id=b.id, index=0)),
            lambda s, a=a, b=b: manager.move(s, b.id, PageMove(request_id=rid(), expected_version=b.version, parent_id=a.id, index=0)))
        assert sorted(type(r).__name__ for r in results) == ["Page", "str"], results
        assert "cannot_move_into_own_subtree" in [r for r in results if isinstance(r, str)]
        session.expire_all()
        assert not (session.get(Page, a.id).parent_id and session.get(Page, b.id).parent_id)


def test_concurrent_sibling_moves_do_not_deadlock(session):
    from app.schema.page_schema import PageMove
    parent = manager.create(session, PageCreate(request_id=rid(), title="부모"))
    kids = [manager.create(session, PageCreate(request_id=rid(), title=t, parent_id=parent.id)) for t in "abcd"]
    for _ in range(5):
        session.expire_all()
        first, last = session.get(Page, kids[0].id), session.get(Page, kids[-1].id)
        results = run_together(
            lambda s, p=first: manager.move(s, p.id, PageMove(request_id=rid(), expected_version=p.version, parent_id=parent.id, index=3)),
            lambda s, p=last: manager.move(s, p.id, PageMove(request_id=rid(), expected_version=p.version, parent_id=parent.id, index=0)))
        assert all(isinstance(r, Page) for r in results), results
    session.expire_all()
    positions = sorted(session.get(Page, k.id).position for k in kids)
    assert positions == [0, 1, 2, 3]


def test_restored_page_goes_last_among_live_siblings(client):
    parent = new(client, title="부모")
    a, b, c = (new(client, title=t, parent_id=parent["id"]) for t in "abc")
    client.post(f"/api/pages/{a['id']}/trash")
    move(client, c, parent["id"], 0)  # renumbers the live siblings to c=0, b=1
    restored = client.post(f"/api/pages/{a['id']}/restore").json()
    assert restored["position"] == 2
    children = [p["title"] for p in client.get("/api/pages/tree").json() if p["parent_id"] == parent["id"]]
    assert children == ["c", "b", "a"]


# ---- trash, restore, purge ------------------------------------------------------------------------

def test_trash_takes_subtree_and_restore_returns_only_its_group(client):
    root = new(client, title="루트")
    kept_out = new(client, title="먼저 버린 자식", parent_id=root["id"])
    child = new(client, title="자식", parent_id=root["id"])
    grandchild = new(client, title="손자", parent_id=child["id"])
    client.post(f"/api/pages/{kept_out['id']}/trash")
    client.post(f"/api/pages/{root['id']}/trash")
    assert client.get("/api/pages/tree").json() == []
    assert client.get("/api/pages", params={"q": "자식"}).json() == []
    assert [p["title"] for p in client.get("/api/pages/trash").json()] == ["루트", "먼저 버린 자식"]
    # Trashing again is a no-op.
    assert client.post(f"/api/pages/{root['id']}/trash").status_code == 200
    restored = client.post(f"/api/pages/{root['id']}/restore")
    assert restored.status_code == 200 and restored.json()["trashed_at"] is None
    assert {p["title"] for p in client.get("/api/pages/tree").json()} == {"루트", "자식", "손자"}
    assert [p["title"] for p in client.get("/api/pages/trash").json()] == ["먼저 버린 자식"]
    assert client.get(f"/api/pages/{grandchild['id']}").json()["parent_id"] == child["id"]


def test_restoring_child_of_trashed_parent_moves_it_to_root(client):
    root = new(client, title="루트")
    child = new(client, title="자식", parent_id=root["id"])
    client.post(f"/api/pages/{child['id']}/trash")
    client.post(f"/api/pages/{root['id']}/trash")
    restored = client.post(f"/api/pages/{child['id']}/restore").json()
    assert restored["parent_id"] is None and restored["trashed_at"] is None
    assert [p["title"] for p in client.get("/api/pages/tree").json()] == ["자식"]


def test_purge_requires_trash_and_removes_everything(client, session):
    root = new(client, title="지울 페이지", content=DOC)
    child = new(client, title="하위", parent_id=root["id"])
    save(client, child, title="하위 수정")
    assert client.post(f"/api/pages/{root['id']}/attachments", files={"file": ("a.png", PNG, "image/png")}).status_code == 201
    survivor = new(client, title="남는 페이지")
    refused = client.delete(f"/api/pages/{root['id']}")
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "page_not_in_trash"
    client.post(f"/api/pages/{root['id']}/trash")
    assert client.delete(f"/api/pages/{root['id']}").status_code == 204
    assert client.get(f"/api/pages/{child['id']}").status_code == 404
    session.expire_all()
    ids = {root["id"], child["id"]}
    for model in (PageRevision, PageAttachment, PageWriteReceipt):
        assert session.scalars(select(model).where(model.page_id.in_(ids))).all() == []
    assert session.get(Page, survivor["id"]) is not None
    assert session.scalars(select(PageRevision).where(PageRevision.page_id == survivor["id"])).all()


def test_purge_keeps_descendants_trashed_separately(client, session):
    root = new(client, title="루트")
    child = new(client, title="따로 버린 자식", parent_id=root["id"])
    grandchild = new(client, title="손자", parent_id=child["id"])
    sibling = new(client, title="같이 버린 자식", parent_id=root["id"])
    client.post(f"/api/pages/{child['id']}/trash")
    client.post(f"/api/pages/{root['id']}/trash")
    assert client.delete(f"/api/pages/{root['id']}").status_code == 204
    assert client.get(f"/api/pages/{sibling['id']}").status_code == 404
    assert [p["title"] for p in client.get("/api/pages/trash").json()] == ["따로 버린 자식"]
    restored = client.post(f"/api/pages/{child['id']}/restore").json()
    assert restored["parent_id"] is None and restored["trashed_at"] is None
    assert client.get(f"/api/pages/{grandchild['id']}").json()["parent_id"] == child["id"]


# ---- fixed properties -----------------------------------------------------------------------------

def test_fixed_properties_validate_and_normalise(client):
    page = new(client, kind="project_log", status="on_hold", tags=[" 회고 ", "회고", "건강"], icon="📓")
    assert page["tags"] == ["회고", "건강"] and page["status"] == "on_hold" and page["icon"] == "📓"
    assert client.post("/api/pages", json={"request_id": rid(), "kind": "database"}).status_code == 422
    assert client.post("/api/pages", json={"request_id": rid(), "status": "archived"}).status_code == 422
    assert client.post("/api/pages", json={"request_id": rid(), "tags": [" "]}).json()["detail"] == "invalid_tag"
    assert client.post("/api/pages", json={"request_id": rid(), "tags": ["x" * 41]}).status_code == 422
    assert client.post("/api/pages", json={"request_id": rid(), "tags": [str(i) for i in range(21)]}).status_code == 422
    cleared = save(client, page, status=None).json()
    assert cleared["status"] is None and cleared["kind"] == "project_log"
    assert save(client, cleared, kind=None).json()["detail"] == "kind_required"


def test_links_point_at_existing_records_and_are_cleared_on_delete(client, session):
    goal = Goal(title="합성 목표", category="personal")
    project = CareerRecord(kind="project", title="합성 프로젝트")
    employment = CareerRecord(kind="employment", title="합성 재직")
    application = JobApplication(company="합성 회사", role="합성 역할", status="applied")
    decision = DecisionJournalEntry(title="합성 결정", choice="A", rationale="합성 근거")
    session.add_all([goal, project, employment, application, decision])
    session.commit()
    page = new(client, goal_id=goal.id, project_id=project.id, application_id=application.id, decision_id=decision.id)
    assert (page["goal_id"], page["project_id"], page["application_id"], page["decision_id"]) == (
        goal.id, project.id, application.id, decision.id)
    for field, value in (("goal_id", 999999), ("project_id", employment.id), ("decision_id", 999999)):
        bad = client.post("/api/pages", json={"request_id": rid(), field: value})
        assert bad.status_code == 422 and bad.json()["detail"] == "linked_record_not_found", field
    session.delete(goal)
    session.commit()
    assert client.get(f"/api/pages/{page['id']}").json()["goal_id"] is None


# ---- journals -------------------------------------------------------------------------------------

def test_one_journal_per_date_through_every_path(client, session):
    opened = client.post("/api/pages/journals", json={"record_date": "2026-12-01"})
    assert opened.status_code == 201 and opened.json()["created"] is True
    journal = opened.json()["page"]
    assert journal["kind"] == "journal" and journal["record_date"] == "2026-12-01" and journal["title"] == "2026-12-01"
    again = client.post("/api/pages/journals", json={"record_date": "2026-12-01"})
    assert again.status_code == 200 and again.json() == {"page": journal, "created": False}
    duplicate = client.post("/api/pages", json={"request_id": rid(), "kind": "journal", "record_date": "2026-12-01"})
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == {"code": "journal_exists", "page_id": journal["id"], "trashed": False}
    assert client.post("/api/pages", json={"request_id": rid(), "kind": "journal"}).json()["detail"] == \
        "journal_requires_record_date"
    note = new(client, record_date="2026-12-01")
    converted = save(client, note, kind="journal")
    assert converted.status_code == 409 and converted.json()["detail"]["code"] == "journal_exists"
    # Moving the journal to a free date is fine.
    assert save(client, journal, record_date="2026-12-02").status_code == 200
    # The database enforces it even when the API check is bypassed.
    session.add(Page(kind="journal", record_date=date(2026, 12, 2), title="", tags=[], content={}, version=1, position=0))
    with pytest.raises(IntegrityError):
        session.commit()
    session.rollback()


def test_trashed_journal_still_holds_its_date(client):
    journal = client.post("/api/pages/journals", json={"record_date": "2026-12-03"}).json()["page"]
    client.post(f"/api/pages/{journal['id']}/trash")
    blocked = client.post("/api/pages/journals", json={"record_date": "2026-12-03"})
    assert blocked.status_code == 409
    assert blocked.json()["detail"] == {"code": "journal_exists", "page_id": journal["id"], "trashed": True}
    client.post(f"/api/pages/{journal['id']}/restore")
    assert client.post("/api/pages/journals", json={"record_date": "2026-12-03"}).json()["page"]["id"] == journal["id"]


def test_today_journal_uses_personal_os_timezone(client, monkeypatch):
    from app.config import settings
    from app.modules.finance import clock

    instant = datetime(2026, 12, 18, 15, 30, tzinfo=UTC)  # already 2026-12-19 00:30 in Seoul

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz)

    monkeypatch.setattr(clock, "datetime", FixedDateTime)
    monkeypatch.setattr(clock, "settings", replace(settings, timezone="Asia/Seoul"))
    assert client.post("/api/pages/journals", json={}).json()["page"]["record_date"] == "2026-12-19"
    monkeypatch.setattr(clock, "settings", replace(settings, timezone="UTC"))
    assert client.post("/api/pages/journals", json={}).json()["page"]["record_date"] == "2026-12-18"


# ---- title search ---------------------------------------------------------------------------------

def test_title_search_filters_and_escapes_wildcards(client):
    new(client, title="주간 회고 100%", kind="review", tags=["회고"], status="active")
    new(client, title="주간_계획", kind="note", tags=["계획"])
    new(client, title="일기 아님", kind="note", record_date="2026-12-05")
    new(client, title="본문에만 키워드", content={"type": "doc", "text": "주간"})
    titles = lambda **params: sorted(p["title"] for p in client.get("/api/pages", params=params).json())
    assert titles(q="주간") == ["주간 회고 100%", "주간_계획"]
    assert titles(q="100%") == ["주간 회고 100%"]
    assert titles(q="%") == ["주간 회고 100%"]
    assert titles(q="_") == ["주간_계획"]
    assert titles(q="  ") == sorted(["주간 회고 100%", "주간_계획", "일기 아님", "본문에만 키워드"])
    assert titles(kind="review") == ["주간 회고 100%"]
    assert titles(tag="계획") == ["주간_계획"]
    assert titles(status="active") == ["주간 회고 100%"]
    assert titles(date_from="2026-12-05", date_to="2026-12-06") == ["일기 아님"]
    assert titles(date_from="2026-12-06") == []
    assert titles(date_to="2026-12-05") == []
    listed = client.get("/api/pages", params={"q": "주간"}).json()
    assert all("content" not in p for p in listed)


# ---- phase 1 flow, end to end over HTTP ---------------------------------------------------------

def test_phase1_flow_write_save_conflict_restore_search(client):
    """One user story: write, save, a second tab conflicts, reload, restore an old revision, find it, trash it."""
    created = new(client, title="이직 준비 노트", content=doc_text("첫 생각"))
    tab_a = client.get(f"/api/pages/{created['id']}").json()
    tab_b = client.get(f"/api/pages/{created['id']}").json()

    # Tab A saves twice; a retried request is not applied twice.
    first = {"request_id": rid(), "expected_version": tab_a["version"], "content": doc_text("두 번째 생각")}
    tab_a = client.patch(f"/api/pages/{created['id']}", json=first).json()
    assert client.patch(f"/api/pages/{created['id']}", json=first).json()["version"] == tab_a["version"] == 2
    tab_a = save(client, tab_a, title="이직 준비 계획", content=doc_text("세 번째 생각")).json()
    assert tab_a["version"] == 3

    # Tab B still holds version 1: its save is refused and nothing is overwritten.
    conflict = save(client, tab_b, content=doc_text("다른 탭의 생각"))
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == {"code": "version_conflict", "current_version": 3}
    assert client.get(f"/api/pages/{created['id']}").json()["content"] == doc_text("세 번째 생각")

    # Tab B reloads and saves on top of the latest version.
    tab_b = client.get(f"/api/pages/{created['id']}").json()
    tab_b = save(client, tab_b, content=doc_text("다른 탭의 생각")).json()
    assert tab_b["version"] == 4 and tab_b["title"] == "이직 준비 계획"

    # History keeps the first version; restoring it is a new save, not a rewrite of history.
    history = client.get(f"/api/pages/{created['id']}/revisions").json()
    original = next(r for r in history if r["reason"] == "create")
    assert client.get(f"/api/pages/{created['id']}/revisions/{original['id']}").json()["content"] == doc_text("첫 생각")
    restored = client.post(f"/api/pages/{created['id']}/revisions/{original['id']}/restore",
                           json={"request_id": rid(), "expected_version": tab_b["version"]}).json()
    assert restored["version"] == 5 and restored["title"] == "이직 준비 노트"
    assert restored["content"] == doc_text("첫 생각")
    assert len(client.get(f"/api/pages/{created['id']}/revisions").json()) == len(history) + 1

    # Title search finds the restored title, not the replaced one; trash hides it, restore brings it back.
    search = lambda q: [p["id"] for p in client.get("/api/pages", params={"q": q}).json()]
    assert search("준비 노트") == [created["id"]] and search("준비 계획") == []
    client.post(f"/api/pages/{created['id']}/trash")
    assert search("준비 노트") == []
    client.post(f"/api/pages/{created['id']}/restore")
    assert search("준비 노트") == [created["id"]]

    # Today's journal opens once and is found by date.
    journal = client.post("/api/pages/journals", json={}).json()
    assert journal["created"] is True
    assert client.post("/api/pages/journals", json={}).json() == {**journal, "created": False}
    day = journal["page"]["record_date"]
    listed = client.get("/api/pages", params={"kind": "journal", "date_from": day}).json()
    assert [p["id"] for p in listed] == [journal["page"]["id"]]


# ---- attachments ----------------------------------------------------------------------------------

def test_attachments_accept_images_by_content_and_serve_safely(client, monkeypatch):
    page = new(client)
    uploaded = client.post(f"/api/pages/{page['id']}/attachments", files={"file": ("../그림.png", PNG, "text/html")})
    assert uploaded.status_code == 201
    item = uploaded.json()
    assert item["content_type"] == "image/png" and item["size"] == len(PNG) and item["filename"] == ".._그림.png"
    content = client.get(f"/api/pages/attachments/{item['id']}/content")
    assert content.content == PNG and content.headers["content-type"] == "image/png"
    assert content.headers["x-content-type-options"] == "nosniff"
    assert content.headers["content-disposition"].startswith("inline; filename*=UTF-8''")
    assert client.get(f"/api/pages/{page['id']}/attachments").json() == [item]
    html = client.post(f"/api/pages/{page['id']}/attachments", files={"file": ("x.png", b"<html>", "image/png")})
    assert html.status_code == 422 and html.json()["detail"] == "attachment_type_not_allowed"
    monkeypatch.setattr(manager, "MAX_ATTACHMENT_BYTES", 16)
    big = client.post(f"/api/pages/{page['id']}/attachments", files={"file": ("b.png", PNG, "image/png")})
    assert big.json()["detail"] == "attachment_too_large"
    assert client.delete(f"/api/pages/attachments/{item['id']}").status_code == 204
    assert client.get(f"/api/pages/attachments/{item['id']}/content").status_code == 404
