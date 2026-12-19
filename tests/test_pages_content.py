"""Page body contract: server-side validation, derived search blocks and links, body search, backlinks,
favorites, duplication and the markdown export."""
import json
from pathlib import Path
from uuid import uuid4

from sqlalchemy import select

from app.modules.database.model import CareerRecord, Goal, Page, PageAttachment, PageBlock, PageLink, PageRevision, Task
from app.modules.pages import content as page_content
from app.modules.pages.markdown import page_markdown, to_markdown

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
BID = "0b6f1d2e-1111-4a2b-9c3d-000000000001"


def rid():
    return "req-" + uuid4().hex


def para(*inline, **attrs):
    node = {"type": "paragraph", "content": list(inline)}
    if attrs:
        node["attrs"] = attrs
    return node


def text(value, *marks):
    node = {"type": "text", "text": value}
    if marks:
        node["marks"] = [m if isinstance(m, dict) else {"type": m} for m in marks]
    return node


def mention(table, record_id, label):
    return {"type": "recordMention", "attrs": {"table": table, "id": record_id, "label": label}}


def doc(*blocks):
    return {"type": "doc", "content": list(blocks)}


def new(client, **body):
    response = client.post("/api/pages", json={"request_id": rid(), **body})
    assert response.status_code == 201, response.text
    return response.json()


def save(client, page, **body):
    response = client.patch(f"/api/pages/{page['id']}", json={
        "request_id": rid(), "expected_version": page["version"], **body})
    return response


# ---- validation --------------------------------------------------------------------------------------

def test_unknown_nodes_and_marks_are_rejected(client):
    page = new(client, title="검증")
    for bad in (doc({"type": "script", "content": []}),
                doc(para(text("x", "underline"))),
                doc({"type": "bulletList", "content": []}),
                doc(para({"type": "paragraph"})),
                {"type": "paragraph"},
                doc(para(mention("Goals;drop", 1, "x")))):
        response = save(client, page, content=bad)
        assert response.status_code == 422, bad
    assert client.get(f"/api/pages/{page['id']}").json()["version"] == 1


def test_unsafe_links_lose_the_link_and_keep_the_text(client):
    page = new(client)
    body = doc(para(text("나쁜", {"type": "link", "attrs": {"href": "javascript:alert(1)"}}),
                    text(" 좋은", {"type": "link", "attrs": {"href": "https://example.com", "onclick": "x"}}),
                    text(" 상대", {"type": "link", "attrs": {"href": "//evil.example"}})))
    saved = save(client, page, content=body).json()
    nodes = saved["content"]["content"][0]["content"]
    assert nodes[0] == {"type": "text", "text": "나쁜"}
    assert nodes[1]["marks"] == [{"type": "link", "attrs": {"href": "https://example.com"}}]
    assert nodes[2] == {"type": "text", "text": " 상대"}


def test_attributes_are_normalised_and_block_ids_kept(client):
    page = new(client)
    body = doc({"type": "heading", "attrs": {"id": BID, "level": 9, "style": "x"}, "content": [text("제목")]},
               {"type": "callout", "attrs": {"kind": "danger"}, "content": [para(text("c"))]},
               {"type": "codeBlock", "attrs": {"language": "py<script>"}, "content": [text("a = 1")]},
               para(text("")))
    saved = save(client, page, content=body).json()["content"]["content"]
    assert saved[0]["attrs"] == {"id": BID, "level": 1}
    assert saved[1]["attrs"] == {"kind": "note"}
    assert saved[2]["attrs"] == {"language": None}
    assert saved[3] == {"type": "paragraph"}


def test_images_refer_only_to_this_pages_attachments_and_store_no_address(client):
    page, other = new(client), new(client)
    mine = client.post(f"/api/pages/{page['id']}/attachments", files={"file": ("a.png", PNG, "image/png")}).json()
    theirs = client.post(f"/api/pages/{other['id']}/attachments", files={"file": ("b.png", PNG, "image/png")}).json()
    image = {"type": "image", "attrs": {"attachmentId": mine["id"], "src": "https://tracker.example/x.png",
                                        "alt": "그림"}}
    saved = save(client, page, content=doc(image)).json()
    assert saved["content"]["content"][0]["attrs"] == {"attachmentId": mine["id"], "alt": "그림", "title": None}
    page = saved
    stolen = {"type": "image", "attrs": {"attachmentId": theirs["id"]}}
    response = save(client, page, content=doc(stolen))
    assert response.status_code == 422 and "attachment_not_found" in response.text
    assert save(client, page, content=doc({"type": "image", "attrs": {"src": "/x.png"}})).status_code == 422
    # A new page has no attachments yet, so it cannot start with an image.
    assert client.post("/api/pages", json={"request_id": rid(), "content": doc(image)}).status_code == 422


def test_depth_is_bounded():
    node = para(text("x"))
    for _ in range(page_content.MAX_DEPTH + 2):
        node = {"type": "blockquote", "content": [node]}
    try:
        page_content.check(doc(node))
    except page_content.ContentInvalid as exc:
        assert str(exc) == "content_too_deep"
    else:
        raise AssertionError("deep document accepted")


def test_salvage_repairs_legacy_bodies_into_bodies_check_accepts():
    legacy = {"type": "doc", "content": [
        {"type": "paragraph", "content": [text("앞 "), {"type": "recordMention", "attrs": ["x"]}, 7,
                                          {"type": "text", "text": "굵게", "marks": [{"type": "underline"}]}]},
        {"type": "embed", "content": [para(text("모르는 블록"))]},
        {"type": "bulletList", "content": [para(text("항목이 아닌 문단"))]},
        {"type": "details", "content": [{"type": "detailsSummary", "content": [text("토글")]}]},
        {"type": "callout", "content": []},
        {"type": "image", "attrs": {"attachmentId": 41, "alt": "지운 그림"}},
        {"type": "image", "attrs": {"attachmentId": 42}},
    ]}
    salvaged = page_content.salvage(legacy, owned={42}).doc
    assert page_content.check(salvaged).doc == salvaged
    assert page_content.plain_text(salvaged).split("\n") == [
        "앞 굵게", "모르는 블록", "항목이 아닌 문단", "토글", f"{page_content.MISSING_IMAGE} 지운 그림"]
    assert salvaged["content"][-1] == {"type": "image", "attrs": {"attachmentId": 42, "alt": None, "title": None}}


def test_restoring_a_legacy_revision_or_one_with_a_deleted_image_leaves_the_page_saveable(client, session):
    page = new(client, title="복원")
    attachment = client.post(f"/api/pages/{page['id']}/attachments", files={"file": ("a.png", PNG, "image/png")}).json()
    page = save(client, page, content=doc(para(text("그림 위")), {"type": "image", "attrs": {
        "attachmentId": attachment["id"], "alt": "사진"}})).json()
    with_image = client.get(f"/api/pages/{page['id']}/revisions").json()[0]
    assert client.delete(f"/api/pages/attachments/{attachment['id']}").status_code == 204
    # A revision stored before validation existed: the previous API accepted any JSON body.
    legacy = PageRevision(page_id=page["id"], version=0, title="옛 본문", reason="edit", content={"type": "doc", "content": [
        {"type": "paragraph", "content": [text("옛 "), {"type": "recordMention", "attrs": "x"}]},
        {"type": "bulletList", "content": []}]})
    session.add(legacy)
    session.commit()

    for revision_id, expected in ((with_image["id"], ["그림 위", f"{page_content.MISSING_IMAGE} 사진"]),
                                  (legacy.id, ["옛"])):
        restored = client.post(f"/api/pages/{page['id']}/revisions/{revision_id}/restore",
                               json={"request_id": rid(), "expected_version": page["version"]})
        assert restored.status_code == 200, restored.text
        page = restored.json()
        assert page_content.plain_text(page["content"]).split("\n") == expected
        # An unrelated edit saves the restored body as it is.
        edited = save(client, page, content=doc(*page["content"]["content"], para(text("이어서"))))
        assert edited.status_code == 200, edited.text
        page = edited.json()


def test_backlinks_read_legacy_bodies_without_failing(client, session):
    target = new(client, title="대상")
    source = new(client, title="옛 노트")
    row = session.get(Page, source["id"])
    row.content = {"type": "doc", "content": [{"type": "paragraph", "content": [
        7, {"type": "recordMention", "attrs": ["x"]}, text("다시 "), mention("pages", target["id"], "대상")]}]}
    session.add(PageLink(page_id=source["id"], target_table="pages", target_id=target["id"]))
    session.commit()
    rows = client.get(f"/api/pages/{target['id']}/backlinks").json()
    assert [(r["page"]["id"], r["context"]) for r in rows] == [(source["id"], "다시 대상")]


# ---- derived blocks, body search ---------------------------------------------------------------------

def test_body_search_finds_blocks_with_snippets_and_ranks_title_matches_first(client, session):
    body_hit = new(client, title="회의록", content=doc(
        para(text("앞부분 " * 20 + "분기 목표 검토를 했다 " + "뒷부분 " * 30, "bold"), id=BID)))
    title_hit = new(client, title="분기 목표 정리")
    new(client, title="무관", content=doc(para(text("아무 내용"))))
    rows = client.get("/api/pages", params={"q": "분기 목표"}).json()
    assert [r["id"] for r in rows] == [title_hit["id"], body_hit["id"]]
    assert rows[0]["snippet"] is None
    assert rows[1]["block_id"] == BID and "분기 목표 검토" in rows[1]["snippet"]
    assert rows[1]["snippet"].startswith("…") and rows[1]["snippet"].endswith("…")
    # Edits rebuild the derived rows: the old text is no longer found.
    save(client, body_hit, content=doc(para(text("새 내용"))))
    assert [r["id"] for r in client.get("/api/pages", params={"q": "분기 목표"}).json()] == [title_hit["id"]]
    assert session.scalars(select(PageBlock.text).where(PageBlock.page_id == body_hit["id"])).all() == ["새 내용"]
    # Trashed pages drop out of body search too.
    client.post(f"/api/pages/{title_hit['id']}/trash")
    assert client.get("/api/pages", params={"q": "분기"}).json() == []


def test_search_escapes_like_wildcards_in_body(client):
    new(client, content=doc(para(text("100% 달성"))))
    new(client, content=doc(para(text("1000 달성"))))
    assert len(client.get("/api/pages", params={"q": "100%"}).json()) == 1


def test_blocks_cover_nested_text_mentions_tables_and_toggles():
    body = doc(
        {"type": "bulletList", "content": [{"type": "listItem", "attrs": {"id": "li-1"}, "content": [
            para(text("항목 "), mention("goals", 3, "이직"))]}]},
        {"type": "details", "attrs": {"id": "d-1"}, "content": [
            {"type": "detailsSummary", "content": [text("접힌 제목")]},
            {"type": "detailsContent", "content": [para(text("숨은 본문"))]}]},
        {"type": "table", "content": [{"type": "tableRow", "content": [
            {"type": "tableCell", "content": [para(text("칸"))]}]}]})
    blocks = page_content.blocks(body)
    assert [(b["block_id"], b["text"]) for b in blocks] == [
        ("li-1", "항목 이직"), ("d-1", "접힌 제목"), ("d-1", "숨은 본문"), (None, "칸")]
    assert page_content.links(body) == {("goals", 3)}


# ---- backlinks and references ------------------------------------------------------------------------

def test_backlinks_list_live_pages_mentioning_a_page_with_context(client, session):
    target = new(client, title="이직 계획")
    source = new(client, title="일기", content=doc(para(text("오늘 "), mention("pages", target["id"], "이직 계획"),
                                                           text("을 다시 봤다"))))
    new(client, title="자기 자신", content=doc(para(mention("pages", 999999, "없는 페이지"))))
    rows = client.get(f"/api/pages/{target['id']}/backlinks").json()
    assert [(r["page"]["id"], r["context"]) for r in rows] == [(source["id"], "오늘 이직 계획을 다시 봤다")]
    assert session.scalars(select(PageLink.target_id).where(PageLink.page_id == source["id"])).all() == [target["id"]]
    client.post(f"/api/pages/{source['id']}/trash")
    assert client.get(f"/api/pages/{target['id']}/backlinks").json() == []
    assert client.get("/api/pages/999999/backlinks").status_code == 404


def test_record_references_join_mentions_and_property_links(client, session):
    goal = Goal(title="합성 목표", category="personal")
    session.add(goal)
    session.commit()
    by_property = new(client, title="목표 노트", goal_id=goal.id)
    by_mention = new(client, title="회고", content=doc(para(mention("goals", goal.id, "합성 목표"))))
    rows = client.get("/api/pages/references", params={"table": "goals", "id": goal.id}).json()
    assert {r["page"]["id"] for r in rows} == {by_property["id"], by_mention["id"]}
    assert next(r for r in rows if r["page"]["id"] == by_mention["id"])["context"] == "합성 목표"
    assert client.get("/api/pages/references", params={"table": "Goals", "id": 1}).status_code == 422


def test_live_template_bodies_link_every_listed_record(client, session):
    """The weekly review and daily plan templates list records as mentions inside bullets; each becomes a reference,
    the export keeps only label and reference, and a trashed page stops listing as a reference."""
    goal = Goal(title="합성 목표", category="personal")
    task = Task(title="합성 할 일")
    project = CareerRecord(kind="project", title="합성 프로젝트")
    session.add_all([goal, task, project])
    session.commit()
    items = [mention("goals", goal.id, "합성 목표"), mention("tasks", task.id, "합성 할 일"),
             mention("career_records", project.id, "합성 프로젝트")]
    body = doc({"type": "bulletList", "content": [
        {"type": "listItem", "content": [para(item, text(" "))]} for item in items]})
    review = new(client, title="주간 회고", kind="review", content=body)
    for table, record_id in (("goals", goal.id), ("tasks", task.id), ("career_records", project.id)):
        rows = client.get("/api/pages/references", params={"table": table, "id": record_id}).json()
        assert [r["page"]["id"] for r in rows] == [review["id"]]
    exported = client.get(f"/api/pages/{review['id']}/export").text
    assert f"[합성 할 일](pos://tasks/{task.id})" in exported
    # A note about a project linked by property (the "노트 쓰기" button) is found the same way.
    about = new(client, title="합성 프로젝트", kind="project_log", status="active", project_id=project.id)
    rows = client.get("/api/pages/references", params={"table": "career_records", "id": project.id}).json()
    assert {r["page"]["id"] for r in rows} == {review["id"], about["id"]}
    client.post(f"/api/pages/{review['id']}/trash")
    assert client.get("/api/pages/references", params={"table": "tasks", "id": task.id}).json() == []


# ---- favorites, duplicate, export --------------------------------------------------------------------

def test_favorite_pins_without_changing_version(client):
    page = new(client, title="즐겨찾기")
    pinned = client.post(f"/api/pages/{page['id']}/favorite", json={"favorite": True}).json()
    assert pinned["favorited_at"] and pinned["version"] == page["version"]
    assert [p["id"] for p in client.get("/api/pages", params={"favorite": True}).json()] == [page["id"]]
    assert client.post(f"/api/pages/{page['id']}/favorite", json={"favorite": False}).json()["favorited_at"] is None
    client.post(f"/api/pages/{page['id']}/trash")
    assert client.post(f"/api/pages/{page['id']}/favorite", json={"favorite": True}).status_code == 409


def test_duplicate_copies_body_images_and_properties_after_the_original(client, session):
    parent = new(client, title="부모")
    first = new(client, title="원본", parent_id=parent["id"], tags=["태그"], status="active")
    last = new(client, title="뒤", parent_id=parent["id"])
    attachment = client.post(f"/api/pages/{first['id']}/attachments", files={"file": ("a.png", PNG, "image/png")}).json()
    first = save(client, first, content=doc(para(text("본문"), id=BID),
                                            {"type": "image", "attrs": {"attachmentId": attachment["id"]}})).json()
    request_id = rid()
    copy = client.post(f"/api/pages/{first['id']}/duplicate", json={"request_id": request_id})
    assert copy.status_code == 201, copy.text
    copy = copy.json()
    assert copy["title"] == "원본 (사본)" and copy["tags"] == ["태그"] and copy["status"] == "active"
    assert copy["parent_id"] == parent["id"] and copy["version"] == 1
    paragraph, image = copy["content"]["content"]
    assert paragraph["attrs"]["id"] != BID and paragraph["content"] == first["content"]["content"][0]["content"]
    copied = session.get(PageAttachment, image["attrs"]["attachmentId"])
    assert copied.page_id == copy["id"] and copied.id != attachment["id"]
    order = [p["id"] for p in client.get("/api/pages/tree").json() if p["parent_id"] == parent["id"]]
    assert order == [first["id"], copy["id"], last["id"]]
    again = client.post(f"/api/pages/{first['id']}/duplicate", json={"request_id": request_id}).json()
    assert again["id"] == copy["id"]
    assert client.get("/api/pages", params={"q": "본문"}).json()[0]["id"] in {first["id"], copy["id"]}


def test_duplicating_a_journal_makes_a_note(client):
    journal = client.post("/api/pages/journals", json={"record_date": "2026-12-01"}).json()["page"]
    copy = client.post(f"/api/pages/{journal['id']}/duplicate", json={"request_id": rid()}).json()
    assert copy["kind"] == "note" and copy["record_date"] == "2026-12-01"


def test_export_downloads_server_written_markdown(client):
    page = new(client, title="내보내기 *제목*", content=doc(
        {"type": "heading", "attrs": {"level": 2}, "content": [text("소제목")]},
        para(text("굵게", "bold"), text(" 와 "), mention("goals", 3, "목표"))))
    response = client.get(f"/api/pages/{page['id']}/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/markdown")
    assert "attachment;" in response.headers["content-disposition"]
    assert response.text == "# 내보내기 \\*제목\\*\n\n## 소제목\n\n**굵게** 와 [목표](pos://goals/3)\n"


# ---- serializer --------------------------------------------------------------------------------------

def test_markdown_notation_matches_the_editor_contract():
    body = doc(
        para(text("# 제목 아님")),
        para(),
        {"type": "callout", "attrs": {"kind": "warning"}, "content": [para(text("주의"))]},
        {"type": "details", "attrs": {"open": True}, "content": [
            {"type": "detailsSummary", "content": [text("<접기>")]},
            {"type": "detailsContent", "content": [para(text("안"))]}]},
        para(text("형광", "highlight"), text(" a==b")),
        {"type": "codeBlock", "attrs": {"language": "md"}, "content": [text("```\nx\n```")]},
        {"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": False}, "content": [para(text("할 일"))]}]},
        {"type": "orderedList", "attrs": {"start": 3}, "content": [
            {"type": "listItem", "content": [para(text("셋"))]}, {"type": "listItem", "content": [para(text("넷"))]}]},
        {"type": "table", "content": [
            {"type": "tableRow", "content": [{"type": "tableHeader", "content": [para(text("머리"))]},
                                             {"type": "tableHeader", "content": [para(text("a|b"))]}]},
            {"type": "tableRow", "content": [{"type": "tableCell", "content": [para(text("칸"))]},
                                             {"type": "tableCell", "content": [para()]}]}]},
        {"type": "image", "attrs": {"attachmentId": 7, "alt": "그림 [1]", "title": "제\"목"}},
        {"type": "horizontalRule"})
    assert to_markdown(body) == "\n\n".join([
        "\\# 제목 아님",
        "&nbsp;",
        "> [!WARNING]\n> 주의",
        "<details open>\n<summary>&lt;접기&gt;</summary>\n\n안\n\n</details>",
        "==형광== a\\=\\=b",
        "````md\n```\nx\n```\n````",
        "- [ ] 할 일",
        "3. 셋\n4. 넷",
        "| 머리  | a\\|b |\n| --- | ---- |\n| 칸   |      |",
        '![그림 \\[1\\]](/api/pages/attachments/7/content "제\\"목")',
        "---",
    ])


def test_model_mode_keeps_only_mention_labels():
    body = doc(para(text("확인: "), mention("accounts", 12, "급여통장")))
    assert to_markdown(body, "export") == "확인: [급여통장](pos://accounts/12)"
    assert to_markdown(body, "model") == "확인: 급여통장"
    assert page_markdown("", doc()) == "\n"
    assert to_markdown({"type": "doc"}) == "" and to_markdown("legacy") == ""


def test_shared_markdown_fixture_matches_the_serializer():
    """The frontend checks these against the editor's converter; regenerate with scripts.page_markdown_fixture."""
    cases = json.loads((Path(__file__).parent / "fixtures" / "page_markdown" / "cases.json").read_text(encoding="utf-8"))
    assert len(cases) >= 20
    for case in cases:
        assert to_markdown(case["doc"]) == case["markdown"], case["name"]
        page_content.check(case["doc"])  # every fixture body is a valid page body
