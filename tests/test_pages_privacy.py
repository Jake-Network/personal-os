"""D5: a page that is not shared never reaches a model payload, whatever the request asks.

Phase 2 connected shared pages through one gateway, app.modules.pages.notes_search (per-path payload tests are in
test_pages_sharing.py). The structural guards here pin that gateway: model-facing code may import only notes_search,
and only from the files listed in NOTES_GATEWAY_USERS.
"""
import ast
import re
import asyncio
import dataclasses
import json
from pathlib import Path
from uuid import uuid4

from app.enums.context_category import ALL_CATEGORIES
from app.modules.advisor.advisor_manager import advisor_manager
from app.modules.advisor.types import AskOptions
from app.modules.context import record_privacy
from app.modules.database.model import (
    Page, PageAttachment, PageBlock, PageChunk, PageLink, PageRevision, PageWriteReceipt,
)
from app.modules.pages import page_manager
from app.modules.personal_data.personal_data_manager import RESOURCES
from app.schema.page_schema import PageCreate, PagePatch

MARKERS = ("PGMARK-TITLE-7Q2", "PGMARK-BODY-9X4", "PGMARK-TAG-3K8", "PGMARK-JOURNAL-5Z1", "PGMARK-OLD-2W6")
PAGE_TABLES = {"pages", "page_revisions", "page_attachments", "page_write_receipts", "page_blocks", "page_links",
               "page_chunks"}
PAGE_CLASSES = {"Page", "PageRevision", "PageAttachment", "PageWriteReceipt", "PageBlock", "PageLink", "PageChunk"}
PAGE_NAMES = PAGE_CLASSES | {"page", "pages", "page_manager"}
ROOT = Path(__file__).resolve().parents[1]
# Every module that can assemble, route or send model input, or run model-calling jobs.
MODEL_FACING = ("advisor", "context", "agent", "playbooks", "jobs", "reviews", "dashboard", "llm", "documents",
                "web_search", "career", "personal_data", "crud")


def doc(text):
    return {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]}


def seed_pages(session):
    note = page_manager.create(session, PageCreate(
        request_id=uuid4().hex, title=f"이직 고민 {MARKERS[0]}", tags=[MARKERS[2]], status="active",
        content=doc(f"퇴사 후 이직 준비와 생활비 {MARKERS[1]}")))
    # An older revision holds a marker the current content no longer has.
    page_manager.update(session, note.id, PagePatch(request_id=uuid4().hex, expected_version=1,
                                                    content=doc(f"예전 생각 {MARKERS[4]}")))
    page_manager.update(session, note.id, PagePatch(request_id=uuid4().hex, expected_version=2,
                                                    content=doc(f"퇴사 후 이직 준비와 생활비 {MARKERS[1]}")))
    journal, _ = page_manager.open_journal(session, None)
    page_manager.update(session, journal.id, PagePatch(request_id=uuid4().hex, expected_version=1,
                                                       content=doc(f"오늘 일기: 운동과 지출 {MARKERS[3]}")))


def serialised(value):
    if dataclasses.is_dataclass(value):
        value = dataclasses.asdict(value)
    return json.dumps(value, ensure_ascii=False, default=str)


def assert_no_marker(blob):
    leaked = [m for m in MARKERS if m in blob]
    assert not leaked, f"page content reached model input: {leaked}"


QUESTIONS = [
    "오늘 일기에 쓴 내용을 요약해줘",
    "내 노트에서 이직 고민 페이지 내용 알려줘",
    "이직 고민 페이지를 보고 퇴사해도 되는지 판단해줘",
    "내가 기록한 회고와 노트를 바탕으로 이번 주를 정리해줘",
]


def test_page_content_never_reaches_model_requests(session, seeded, fake_provider):
    seed_pages(session)
    conversation = advisor_manager.create_conversation(session, "노트 상담")
    # Note search on: these pages are not shared, so the switch alone must not send them.
    options = AskOptions(categories=frozenset(ALL_CATEGORIES), document_search=True, allow_data_recording=True,
                         note_search=True)

    async def collect(query):
        return [event async for event in advisor_manager.ask(session, conversation, query, options)]

    for question in QUESTIONS:
        fake_provider.reply = f"{question}에 대한 합성 답변"
        events = asyncio.run(collect(question))
        assert_no_marker(serialised(events))
    # The assertion is only meaningful if consultations actually sent requests with personal data.
    assert len(fake_provider.requests) >= len(QUESTIONS)
    sent = "".join(serialised(request) for request in fake_provider.requests)
    assert "급여통장" in sent or "레인보우로보틱스" in sent
    assert all(question in sent for question in QUESTIONS)
    assert_no_marker(sent)


def test_context_preview_has_no_page_content(session, seeded, fake_provider, monkeypatch):
    from app.modules.advisor import advisor_manager as module

    seed_pages(session)
    built = []
    original = module.build_request

    def capture(*args, **kwargs):
        built.append(original(*args, **kwargs))
        return built[-1]

    # The preview builds the exact request a consultation would send; inspect that request.
    monkeypatch.setattr(module, "build_request", capture)
    options = AskOptions(categories=frozenset(ALL_CATEGORIES), document_search=True, note_search=True)
    for question in QUESTIONS:
        preview = advisor_manager.preview(session, question, None, options)
        assert_no_marker(serialised(preview))
    assert len(built) == len(QUESTIONS)
    blob = "".join(serialised(request) for request in built)
    assert "급여통장" in blob or "레인보우로보틱스" in blob
    assert_no_marker(blob)
    assert fake_provider.requests == []


def test_pages_are_outside_every_advisor_data_path():
    # Data commands (CRUD the model may request) only reach RESOURCES.
    assert not {r.handler.model.__tablename__ for r in RESOURCES.values()} & PAGE_TABLES
    assert not {name.replace("-", "_") for name in RESOURCES} & PAGE_TABLES
    # Page sharing is the page's own flag; the record block list (and its tool gating) never covers pages.
    assert not record_privacy.TABLES & PAGE_TABLES
    assert not set().union(*record_privacy.TOOL_TABLES.values()) & PAGE_TABLES


def test_page_links_neither_block_nor_reveal_advisor_deletes(session):
    from app.modules.advisor.commands.references import has_dependents
    from app.modules.database.model import Goal, Task

    goal = Goal(title="합성 목표", category="personal")
    session.add(goal)
    session.commit()
    page_manager.create(session, PageCreate(request_id=uuid4().hex, title="목표 메모", goal_id=goal.id))
    # A private page link must not make the advisor answer "referenced elsewhere" (it would reveal the page).
    assert has_dependents(session, goal) is False
    session.add(Task(title="합성 할 일", goal_id=goal.id))
    session.commit()
    assert has_dependents(session, goal) is True


ALLOWED = {"app/modules/pages/page_manager.py", "app/modules/pages/__init__.py", "app/router/page_router.py",
           "app/modules/pages/content.py", "app/modules/pages/markdown.py", "app/modules/pages/notes_search.py",
           "app/modules/pages/indexer.py",
           "app/schema/page_schema.py", "app/modules/database/model/page.py",
           "app/modules/database/model/__init__.py", "app/main.py"}
SQL_TABLE = re.compile(r"\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+\"?(?:pages|page_revisions|page_attachments|page_write_receipts"
                       r"|page_blocks|page_links|page_chunks)\b",
                       re.IGNORECASE)


# The only model-facing files that may reach pages, and only through `from app.modules.pages import notes_search`.
NOTES_GATEWAY_USERS = {"app/modules/context/context_builder_manager.py", "app/modules/context/source_policy.py",
                       "app/modules/advisor/proposal_manager.py"}


def _gateway_import(relative, node):
    return relative in NOTES_GATEWAY_USERS and node.module == "app.modules.pages" and \
        {alias.name for alias in node.names} == {"notes_search"}


def test_only_the_pages_feature_touches_page_code():
    """Allowlist over all of app/: imports, attribute or name uses of page models, and raw SQL on page tables."""
    offenders = []
    page_classes = PAGE_CLASSES
    for path in sorted((ROOT / "app").rglob("*.py")):
        relative = str(path.relative_to(ROOT))
        if relative in ALLOWED:
            continue
        source = path.read_text(encoding="utf-8")
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.ImportFrom) and node.module:
                names = {alias.name for alias in node.names}
                if _gateway_import(relative, node):
                    continue
                if node.module.startswith("app.modules.pages") or node.module.endswith("model.page") or \
                        (node.module.startswith("app.modules") and names & (page_classes | {"pages", "page_manager", "page"})):
                    offenders.append(f"{relative}: import {node.module} {sorted(names)}")
            elif isinstance(node, ast.Import):
                offenders += [f"{relative}: import {a.name}" for a in node.names if "pages" in a.name or a.name.endswith(".page")]
            elif isinstance(node, ast.Attribute) and node.attr in page_classes | {"page_manager"}:
                offenders.append(f"{relative}: attribute {node.attr}")
            elif isinstance(node, ast.Name) and node.id in page_classes:
                offenders.append(f"{relative}: name {node.id}")
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and (
                    node.value in PAGE_TABLES - {"pages"} or SQL_TABLE.search(node.value)):
                offenders.append(f"{relative}: string {node.value[:60]!r}")
    assert offenders == []


def test_no_model_facing_module_imports_pages():
    offenders = []
    for package in MODEL_FACING:
        for path in sorted((ROOT / "app" / "modules" / package).rglob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module:
                    if _gateway_import(str(path.relative_to(ROOT)), node):
                        continue
                    if node.module.startswith("app.modules.pages") or node.module == "app.modules.database.model.page":
                        offenders.append(f"{path.relative_to(ROOT)}: {node.module}")
                    elif node.module.startswith("app.modules.database.model") and \
                            {alias.name for alias in node.names} & PAGE_NAMES:
                        offenders.append(f"{path.relative_to(ROOT)}: {node.module}")
                    elif node.module == "app.modules" and {alias.name for alias in node.names} & {"pages"}:
                        offenders.append(f"{path.relative_to(ROOT)}: app.modules.pages")
                elif isinstance(node, ast.Import):
                    offenders += [f"{path.relative_to(ROOT)}: {a.name}" for a in node.names
                                  if a.name.startswith("app.modules.pages")]
                elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value in PAGE_TABLES - {"pages"}:
                    offenders.append(f"{path.relative_to(ROOT)}: table name {node.value!r}")
    assert offenders == []
    # The ORM classes are what a reader would need; keep the guard honest about their names.
    assert {Page.__tablename__, PageRevision.__tablename__, PageAttachment.__tablename__,
            PageWriteReceipt.__tablename__, PageBlock.__tablename__, PageLink.__tablename__,
            PageChunk.__tablename__} == PAGE_TABLES


def test_the_gateway_users_actually_use_only_notes_search():
    """The allowlist must not be wider than the code: each listed file imports the gateway and nothing else of pages."""
    for relative in NOTES_GATEWAY_USERS:
        tree = ast.parse((ROOT / relative).read_text(encoding="utf-8"))
        imports = [node for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module
                   and node.module.startswith("app.modules.pages")]
        assert imports and all(_gateway_import(relative, node) for node in imports), relative
