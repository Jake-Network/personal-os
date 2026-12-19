"""Pages: tree, trash, versioned saves, revisions, journals and attachments.

Each public function is one unit of work and commits it. Saves compare an expected version under a
row lock and record a request receipt in the same transaction, so a retried request never writes
twice and a stale editor never overwrites a newer save.

Pages are local by default. The advisor reads only shared pages, through notes_search over the pinned revisions the
indexer (pages/indexer.py) freezes; nothing here is called by the advisor except the approved append (note_append).
"""
import hashlib
import json
from datetime import date, timedelta

from uuid import uuid4

from sqlalchemy import case, cast, delete, func, or_, select
from sqlalchemy import update as sql_update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.enums.context_category import Category
from app.modules.database.model import (
    CareerRecord, DecisionJournalEntry, Goal, JobApplication, Page, PageAttachment, PageBlock, PageChunk, PageLink,
    PageRevision, PageWriteReceipt,
)
from app.modules.database.model.base import utcnow
from app.modules.finance.clock import local_today
from app.modules.pages import content as page_content
from app.modules.pages.markdown import page_markdown

MAX_CONTENT_BYTES = 2 * 1024 * 1024
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
REVISION_MERGE_WINDOW = timedelta(minutes=10)
# A page is indexed for note search once its editing has paused this long (D7: "유휴 후 한 번만").
INDEX_IDLE = timedelta(seconds=45)
MAX_APPEND_CHARS = 4000
MAX_TAG_LENGTH = 40
LINKS = {"goal_id": (Goal, None), "project_id": (CareerRecord, "project"),
         "application_id": (JobApplication, None), "decision_id": (DecisionJournalEntry, None)}
# Fixed-property links by the linked record's table, for "pages about this record".
PROPERTY_TABLES = {"goals": "goal_id", "career_records": "project_id", "job_applications": "application_id",
                   "decision_journal": "decision_id"}
SNIPPET_BEFORE, SNIPPET_AFTER = 40, 100
EMPTY_DOC = {"type": "doc", "content": []}
# Structural changes (create, move, trash, restore, purge) are serialised by one transaction lock:
# concurrent moves cannot form a cycle, deadlock on sibling rows, or race a trash/purge.
TREE_LOCK = 0x70616765  # "page"
# Clock seam for revision-window tests.
now = utcnow


class PageNotFound(LookupError):
    pass


class PageConflict(Exception):
    def __init__(self, code: str, **extra):
        super().__init__(code)
        self.code, self.extra = code, extra

    def detail(self):
        return {"code": self.code, **self.extra}


class PageInvalid(ValueError):
    pass


# ---- reading -----------------------------------------------------------------------------------

def get(session: Session, page_id: int, *, lock: bool = False) -> Page:
    query = select(Page).where(Page.id == page_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    page = session.scalar(query)
    if page is None:
        raise PageNotFound(f"page:{page_id} not found")
    return page


def tree(session: Session) -> list[Page]:
    return list(session.scalars(select(Page).where(Page.trashed_at.is_(None)).order_by(
        Page.parent_id.nulls_first(), Page.position, Page.id)))


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def snippet(text: str, term: str) -> str:
    """The part of a block around the first match, with ellipses where it was cut."""
    at = text.lower().find(term.lower())
    if at < 0:
        return text[:SNIPPET_BEFORE + SNIPPET_AFTER] + ("…" if len(text) > SNIPPET_BEFORE + SNIPPET_AFTER else "")
    start, end = max(0, at - SNIPPET_BEFORE), min(len(text), at + len(term) + SNIPPET_AFTER)
    return ("…" if start else "") + text[start:end].replace("\n", " ") + ("…" if end < len(text) else "")


def search(session: Session, *, q: str | None = None, kind: str | None = None, status: str | None = None,
           tag: str | None = None, date_from: date | None = None, date_to: date | None = None,
           favorite: bool | None = None, limit: int = 50) -> list[tuple[Page, str | None, str | None]]:
    """Title and body search with property filters over pages outside the trash. Dates are [from, to).

    Returns (page, snippet, block_id): the snippet is the first body block that matched, if the title did not.
    Title matches rank first, then the most recently edited.
    """
    query = select(Page).where(Page.trashed_at.is_(None))
    term = (q or "").strip()
    order = [Page.updated_at.desc(), Page.id.desc()]
    if term:
        pattern = f"%{_escape_like(term)}%"
        title_match = Page.title.ilike(pattern, escape="\\")
        in_body = select(PageBlock.page_id).where(PageBlock.text.ilike(pattern, escape="\\"))
        query = query.where(or_(title_match, Page.id.in_(in_body)))
        order = [case((title_match, 0), else_=1), *order]
    if favorite is not None:
        query = query.where(Page.favorited_at.is_not(None) if favorite else Page.favorited_at.is_(None))
    if kind:
        query = query.where(Page.kind == kind)
    if status:
        query = query.where(Page.status == status)
    if tag:
        query = query.where(cast(Page.tags, JSONB).contains([tag.strip()]))
    if date_from:
        query = query.where(Page.record_date >= date_from)
    if date_to:
        query = query.where(Page.record_date < date_to)
    pages = list(session.scalars(query.order_by(*order).limit(limit)))
    if not term:
        return [(page, None, None) for page in pages]
    hits: dict[int, tuple[str, str | None]] = {}
    rows = session.execute(select(PageBlock.page_id, PageBlock.text, PageBlock.block_id).where(
        PageBlock.page_id.in_([p.id for p in pages]),
        PageBlock.text.ilike(f"%{_escape_like(term)}%", escape="\\")).order_by(PageBlock.page_id, PageBlock.position))
    for page_id, text, block_id in rows:
        hits.setdefault(page_id, (snippet(text, term), block_id))
    return [(page, *hits.get(page.id, (None, None))) for page in pages]


def _mention_context(content: dict, table: str, record_id: int) -> str | None:
    """Text of the first block that mentions the record."""
    found: list[str] = []

    def walk(node):
        if found or not isinstance(node, dict):
            return
        if node.get("type") in page_content.TEXTBLOCKS:
            for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
                # Bodies from before validation are read as they were stored: anything may sit here.
                if not isinstance(child, dict):
                    continue
                attrs = child.get("attrs") if isinstance(child.get("attrs"), dict) else {}
                if child.get("type") == "recordMention" and attrs.get("table") == table and attrs.get("id") == record_id:
                    found.append(page_content.inline_text(node).strip()[:SNIPPET_BEFORE + SNIPPET_AFTER * 2])
                    return
            return
        for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
            walk(child)

    walk(content)
    return found[0] if found else None


def backlinks(session: Session, page_id: int) -> list[tuple[Page, str | None]]:
    """Live pages whose body mentions this page, with the mentioning block's text."""
    get(session, page_id)
    return references(session, "pages", page_id, properties=False)


def references(session: Session, table: str, record_id: int, *, properties: bool = True) -> list[tuple[Page, str | None]]:
    """Live pages that mention a record in their body or link it through a fixed property."""
    if not page_content.TABLE_NAME.match(table):
        raise PageInvalid("invalid_table")
    mentioned = select(PageLink.page_id).where(PageLink.target_table == table, PageLink.target_id == record_id)
    condition = Page.id.in_(mentioned)
    field = PROPERTY_TABLES.get(table) if properties else None
    if field:
        condition = or_(condition, getattr(Page, field) == record_id)
    query = select(Page).where(Page.trashed_at.is_(None), condition)
    if table == "pages":
        query = query.where(Page.id != record_id)
    pages = session.scalars(query.order_by(Page.updated_at.desc(), Page.id.desc()).limit(200))
    return [(page, _mention_context(page.content, table, record_id)) for page in pages]


def trash_roots(session: Session) -> list[Page]:
    return list(session.scalars(select(Page).where(Page.trashed_at.is_not(None), Page.trashed_with_id == Page.id)
                                .order_by(Page.trashed_at.desc(), Page.id.desc())))


def revisions(session: Session, page_id: int) -> list[PageRevision]:
    get(session, page_id)
    return list(session.scalars(select(PageRevision).where(PageRevision.page_id == page_id)
                                .order_by(PageRevision.id.desc())))


def revision(session: Session, page_id: int, revision_id: int) -> PageRevision:
    row = session.get(PageRevision, revision_id)
    if row is None or row.page_id != page_id:
        raise PageNotFound(f"page_revision:{revision_id} not found")
    return row


# ---- validation ----------------------------------------------------------------------------------

def _tags(values: list[str]) -> list[str]:
    out = []
    for value in values:
        tag = value.strip()
        if not tag or len(tag) > MAX_TAG_LENGTH:
            raise PageInvalid("invalid_tag")
        if tag not in out:
            out.append(tag)
    return out


def _check_content(session: Session, content, page_id: int | None) -> dict:
    """The normalised body. Images may only refer to attachments of this page."""
    if not isinstance(content, dict):
        raise PageInvalid("content_must_be_object")
    if len(json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_CONTENT_BYTES:
        raise PageInvalid("content_too_large")
    try:
        checked = page_content.check(content)
    except page_content.ContentInvalid as exc:
        raise PageInvalid(str(exc)) from exc
    if checked.attachment_ids:
        owned = set() if page_id is None else set(session.scalars(select(PageAttachment.id).where(
            PageAttachment.page_id == page_id, PageAttachment.id.in_(checked.attachment_ids))))
        if checked.attachment_ids - owned:
            raise PageInvalid("attachment_not_found")
    return checked.doc


def _restorable(session: Session, content, page_id: int) -> dict:
    """A revision's body as a body the next save accepts: one saved before validation is repaired, and an image
    whose attachment was deleted since becomes a placeholder, so restoring never leaves the page unsaveable."""
    owned = set(session.scalars(select(PageAttachment.id).where(PageAttachment.page_id == page_id)))
    try:
        doc = page_content.salvage(content, owned).doc
    except page_content.ContentInvalid as exc:
        raise PageInvalid(str(exc)) from exc
    if len(json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_CONTENT_BYTES:
        raise PageInvalid("content_too_large")
    return doc


def queue_index(page: Page, delay: timedelta | None = None) -> None:
    """Queue the note index job to run once editing pauses; a running job sees the newer version and starts over."""
    page.index_status = "pending"
    page.index_attempts = 0
    page.index_error = None
    page.index_retry_after = now() + (INDEX_IDLE if delay is None else delay)


def _share_from_current(session: Session, page: Page) -> None:
    """Sharing (first or again) starts at the text shared now.

    Unshared pages are indexed too, so the index may hold an older revision, including text the user deleted before
    sharing. Unless the index already matches the current text, it is dropped: the page is searched only once the
    current text is indexed (notes_index_pending until then, and never if indexing fails)."""
    indexed = session.get(PageRevision, page.indexed_revision_id) if page.indexed_revision_id else None
    if indexed is not None and indexed.page_id == page.id and (indexed.title, indexed.content) == (page.title, page.content):
        return
    page.indexed_revision_id = None
    session.execute(delete(PageChunk).where(PageChunk.page_id == page.id))
    queue_index(page, delay=timedelta(0))


def _reindex(session: Session, page: Page) -> None:
    """Rebuild the derived search blocks and mention links from the current body."""
    session.execute(delete(PageBlock).where(PageBlock.page_id == page.id))
    session.execute(delete(PageLink).where(PageLink.page_id == page.id))
    for position, block in enumerate(page_content.blocks(page.content)):
        session.add(PageBlock(page_id=page.id, position=position, **block))
    for table, record_id in sorted(page_content.links(page.content)):
        session.add(PageLink(page_id=page.id, target_table=table, target_id=record_id))


def _apply(session: Session, page: Page, values: dict) -> None:
    """Set validated fields; values holds only the fields the request set."""
    # Validation queries must not flush a half-applied change (e.g. a duplicate journal date).
    with session.no_autoflush:
        _apply_fields(session, page, values)


def _apply_fields(session: Session, page: Page, values: dict) -> None:
    if "sharing_enabled" in values and values["sharing_enabled"] is None:
        raise PageInvalid("sharing_enabled_required")
    if "categories" in values:
        values["categories"] = sorted({str(Category(c)) for c in values["categories"] or []})
    if "tags" in values:
        values["tags"] = _tags(values["tags"] or [])
    if "content" in values:
        if values["content"] is None:
            raise PageInvalid("content_must_be_object")
        values["content"] = _check_content(session, values["content"], page.id)
    if "kind" in values and values["kind"] is None:
        raise PageInvalid("kind_required")
    if "title" in values:
        values["title"] = (values["title"] or "").strip()
    for field, (model, kind) in LINKS.items():
        target = values.get(field)
        if target is not None:
            row = session.get(model, target)
            if row is None or (kind and row.kind != kind):
                raise PageInvalid("linked_record_not_found")
    for field, value in values.items():
        setattr(page, field, value)
    if page.kind == "journal":
        if page.record_date is None:
            raise PageInvalid("journal_requires_record_date")
        _check_journal_free(session, page.record_date, page.id)


def _check_journal_free(session: Session, record_date: date, page_id: int | None) -> None:
    query = select(Page).where(Page.kind == "journal", Page.record_date == record_date)
    if page_id is not None:
        query = query.where(Page.id != page_id)
    existing = session.scalar(query)
    if existing is not None:
        raise PageConflict("journal_exists", page_id=existing.id, trashed=existing.trashed_at is not None)


def _journal_race(session: Session, record_date: date | None):
    """After a unique-index violation, report the journal another request created."""
    if record_date is not None:
        existing = session.scalar(select(Page).where(Page.kind == "journal", Page.record_date == record_date))
        if existing is not None:
            return PageConflict("journal_exists", page_id=existing.id, trashed=existing.trashed_at is not None)
    return None


def _check_live(page: Page) -> None:
    if page.trashed_at is not None:
        raise PageConflict("page_in_trash", page_id=page.id)


def _check_version(page: Page, expected: int) -> None:
    if page.version != expected:
        raise PageConflict("version_conflict", current_version=page.version)


# ---- receipts ------------------------------------------------------------------------------------

def _hash(operation: str, page_id: int | None, body: dict) -> str:
    raw = json.dumps({"operation": operation, "page_id": page_id, "body": body}, sort_keys=True, default=str,
                     ensure_ascii=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def _replay(session: Session, request_id: str, digest: str) -> Page | None:
    """The first outcome of a retried request. If the page changed since, report a conflict instead of
    handing back someone else's newer state as if it were this request's result."""
    receipt = session.get(PageWriteReceipt, request_id, populate_existing=True)
    if receipt is None:
        return None
    if receipt.payload_hash != digest:
        raise PageConflict("request_id_reused")
    page = session.get(Page, receipt.page_id, populate_existing=True)
    if page.version != receipt.result_version:
        raise PageConflict("version_conflict", current_version=page.version, page_id=page.id)
    return page


def _lock_tree(session: Session) -> None:
    session.execute(select(func.pg_advisory_xact_lock(TREE_LOCK)))


def _commit(session: Session, page: Page, request_id: str, operation: str, digest: str,
            record_date: date | None = None) -> Page:
    session.add(PageWriteReceipt(request_id=request_id, page_id=page.id, operation=operation,
                                 payload_hash=digest, result_version=page.version))
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        # A concurrent request with the same ID finished first, or another journal took the date.
        replay = _replay(session, request_id, digest)
        if replay is not None:
            return replay
        raise _journal_race(session, record_date) or PageConflict("concurrent_write")
    return page


def _body(model) -> dict:
    return model.model_dump(mode="json", exclude_unset=True, exclude={"request_id"})


# ---- writing -------------------------------------------------------------------------------------

def _end_position(session: Session, parent_id: int | None) -> int:
    query = select(func.max(Page.position)).where(Page.trashed_at.is_(None))
    query = query.where(Page.parent_id.is_(None) if parent_id is None else Page.parent_id == parent_id)
    current = session.scalar(query)
    return 0 if current is None else current + 1


def _live_parent(session: Session, parent_id: int | None) -> None:
    if parent_id is not None:
        parent = session.get(Page, parent_id)
        if parent is None:
            raise PageInvalid("parent_not_found")
        _check_live(parent)


def _add_revision(session: Session, page: Page, reason: str) -> None:
    session.add(PageRevision(page_id=page.id, version=page.version, title=page.title, content=page.content,
                             reason=reason, created_at=now(), updated_at=now()))


def create(session: Session, body) -> Page:
    digest = _hash("create", None, _body(body))
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _lock_tree(session)
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    values = body.model_dump(exclude_unset=True, exclude={"request_id", "parent_id"})
    values.setdefault("kind", "note")
    values.setdefault("content", dict(EMPTY_DOC))
    values.setdefault("title", "")
    values.setdefault("tags", [])
    _live_parent(session, body.parent_id)
    page = Page(parent_id=body.parent_id, position=_end_position(session, body.parent_id), version=1)
    _apply(session, page, values)
    session.add(page)
    try:
        session.flush()
    except IntegrityError:
        session.rollback()
        replay = _replay(session, body.request_id, digest)
        if replay is not None:
            return replay
        raise _journal_race(session, values.get("record_date")) or PageConflict("concurrent_write")
    _add_revision(session, page, "create")
    _reindex(session, page)
    queue_index(page)
    return _commit(session, page, body.request_id, "create", digest, page.record_date)


def update(session: Session, page_id: int, body) -> Page:
    digest = _hash("update", page_id, _body(body))
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    page = get(session, page_id, lock=True)
    # A concurrent retry of this request may have committed while we waited for the row lock.
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _check_live(page)
    _check_version(page, body.expected_version)
    values = body.model_dump(exclude_unset=True, exclude={"request_id", "expected_version"})
    before = (page.title, page.content)
    was_shared = page.sharing_enabled
    _apply(session, page, values)
    page.version += 1
    page.updated_at = now()
    if (page.title, page.content) != before:
        _revise(session, page)
        queue_index(page)
    if page.content != before[1]:
        _reindex(session, page)
    if page.sharing_enabled and not was_shared:
        _share_from_current(session, page)
    return _commit(session, page, body.request_id, "update", digest, page.record_date)


def _revise(session: Session, page: Page) -> None:
    latest = session.scalar(select(PageRevision).where(PageRevision.page_id == page.id)
                            .order_by(PageRevision.id.desc()).limit(1))
    # A pinned revision may be cited by an answer: it never changes, so the edit starts a new revision.
    if latest is not None and latest.reason == "edit" and not latest.pinned and \
            now() - latest.created_at < REVISION_MERGE_WINDOW:
        latest.version, latest.title, latest.content, latest.updated_at = page.version, page.title, page.content, now()
    else:
        _add_revision(session, page, "edit")


def restore_revision(session: Session, page_id: int, revision_id: int, body) -> Page:
    digest = _hash("restore_revision", page_id, {"revision_id": revision_id, **_body(body)})
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    page = get(session, page_id, lock=True)
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _check_live(page)
    _check_version(page, body.expected_version)
    source = revision(session, page_id, revision_id)
    page.title, page.content = source.title, _restorable(session, source.content, page.id)
    page.version += 1
    page.updated_at = now()
    _add_revision(session, page, "restore")
    _reindex(session, page)
    queue_index(page)
    return _commit(session, page, body.request_id, "restore_revision", digest)


def append_text(session: Session, *, page_id: int | None = None, record_date: date | None = None, text: str,
                require_shared: bool = False) -> Page:
    """Append paragraphs at the end of a page, or of the journal for a local date (today by default), creating that
    journal if needed. Used only for an advisor proposal the user approved; it never edits existing blocks.

    Does not commit: the approval that calls it owns the transaction (and its audit record)."""
    text = (text or "").replace("\r\n", "\n").strip()
    if not text or len(text) > MAX_APPEND_CHARS:
        raise PageInvalid("append_text_invalid")
    if page_id is not None:
        page = get(session, page_id, lock=True)
        _check_live(page)
        # Checked under the row lock: sharing turned off after the proposal was made blocks the approval.
        if require_shared and not page.sharing_enabled:
            raise PageInvalid("append_target_not_shared")
    else:
        record_date = record_date or local_today()
        _lock_tree(session)
        page = session.scalar(select(Page).where(Page.kind == "journal", Page.record_date == record_date)
                              .with_for_update().execution_options(populate_existing=True))
        if page is None:
            page = Page(kind="journal", record_date=record_date, title=record_date.isoformat(), tags=[],
                        content=dict(EMPTY_DOC), version=1, position=_end_position(session, None))
            session.add(page)
            session.flush()
            _add_revision(session, page, "create")
        else:
            _check_live(page)
    blocks = []
    for line in text.split("\n"):
        block = {"type": "paragraph", "attrs": {"id": str(uuid4())}}
        if line.strip():
            block["content"] = [{"type": "text", "text": line}]
        blocks.append(block)
    existing = page.content.get("content") if isinstance(page.content, dict) else None
    body = {"type": "doc", "content": [*(existing if isinstance(existing, list) else []), *blocks]}
    page.content = _check_content(session, body, page.id)
    page.version += 1
    page.updated_at = now()
    _add_revision(session, page, "append")
    _reindex(session, page)
    queue_index(page)
    session.flush()
    return page


def _subtree_ids(session: Session, root_id: int) -> list[int]:
    """Root first, then descendants breadth-first."""
    ids, seen, frontier = [root_id], {root_id}, [root_id]
    while frontier:
        frontier = [i for i in session.scalars(select(Page.id).where(Page.parent_id.in_(frontier))) if i not in seen]
        seen.update(frontier)
        ids += frontier
    return ids


def move(session: Session, page_id: int, body) -> Page:
    digest = _hash("move", page_id, _body(body))
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _lock_tree(session)
    page = get(session, page_id, lock=True)
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _check_live(page)
    _check_version(page, body.expected_version)
    _live_parent(session, body.parent_id)
    if body.parent_id is not None and body.parent_id in _subtree_ids(session, page.id):
        raise PageInvalid("cannot_move_into_own_subtree")
    siblings_query = select(Page).where(Page.trashed_at.is_(None), Page.id != page.id).order_by(Page.position, Page.id)
    siblings_query = siblings_query.where(
        Page.parent_id.is_(None) if body.parent_id is None else Page.parent_id == body.parent_id)
    siblings = list(session.scalars(siblings_query.with_for_update()))
    siblings.insert(min(body.index, len(siblings)), page)
    for position, sibling in enumerate(siblings):
        sibling.position = position
    page.parent_id = body.parent_id
    page.version += 1
    page.updated_at = now()
    return _commit(session, page, body.request_id, "move", digest)


def trash(session: Session, page_id: int) -> Page:
    _lock_tree(session)
    page = get(session, page_id, lock=True)
    if page.trashed_at is not None:
        return page
    at = now()
    for row in session.scalars(select(Page).where(Page.id.in_(_subtree_ids(session, page.id)),
                                                  Page.trashed_at.is_(None))):
        row.trashed_at, row.trashed_with_id = at, page.id
    session.commit()
    return page


def restore(session: Session, page_id: int) -> Page:
    """Restore the page and what was trashed together with it; pages trashed separately stay in the trash."""
    _lock_tree(session)
    page = get(session, page_id, lock=True)
    if page.trashed_at is None:
        return page
    group = page.trashed_with_id
    for row in session.scalars(select(Page).where(Page.id.in_(_subtree_ids(session, page.id)),
                                                  Page.trashed_with_id == group)):
        row.trashed_at = row.trashed_with_id = None
    parent = session.get(Page, page.parent_id) if page.parent_id is not None else None
    if page.parent_id is not None and (parent is None or parent.trashed_at is not None):
        page.parent_id = None
    # Siblings were renumbered while it was away; put it last instead of sharing a position.
    with session.no_autoflush:
        page.position = _end_position(session, page.parent_id)
    page.version += 1
    page.updated_at = now()
    session.commit()
    return page


def purge(session: Session, page_id: int, *, purge_evidence: bool = False) -> None:
    """Permanently delete a trashed page with its subtree, revisions, chunks, attachments and receipts.

    Answers that cited a deleted page are tainted first (never resent); purge_evidence also deletes their captured
    context, as document deletion does."""
    _lock_tree(session)
    page = get(session, page_id, lock=True)
    if page.trashed_at is None:
        raise PageConflict("page_not_in_trash")
    ids = _subtree_ids(session, page.id)
    if session.scalar(select(func.count()).select_from(Page).where(Page.id.in_(ids), Page.trashed_at.is_(None))):
        raise PageConflict("subtree_not_in_trash")
    # Only the batch trashed together with it goes; descendants trashed separately stay in the trash as roots.
    doomed = list(session.scalars(select(Page.id).where(Page.id.in_(ids), Page.trashed_with_id == page.trashed_with_id)))
    session.execute(sql_update(Page).where(Page.parent_id.in_(doomed), Page.id.not_in(doomed)).values(parent_id=None))
    from app.modules.pages import notes_search
    notes_search.invalidate_evidence(session, doomed, purge=purge_evidence)
    # Revisions, chunks, attachments and receipts cascade; the parent FK is checked at statement end.
    session.execute(delete(Page).where(Page.id.in_(doomed)))
    session.commit()


def open_journal(session: Session, record_date: date | None) -> tuple[Page, bool]:
    """Open the journal for a local date, creating it once. A trashed journal must be restored instead."""
    record_date = record_date or local_today()
    _lock_tree(session)
    existing = session.scalar(select(Page).where(Page.kind == "journal", Page.record_date == record_date))
    if existing is not None:
        if existing.trashed_at is not None:
            raise PageConflict("journal_exists", page_id=existing.id, trashed=True)
        return existing, False
    page = Page(kind="journal", record_date=record_date, title=record_date.isoformat(), tags=[],
                content=dict(EMPTY_DOC), version=1, position=_end_position(session, None))
    session.add(page)
    try:
        session.flush()
        _add_revision(session, page, "create")
        queue_index(page)
        session.commit()
    except IntegrityError:
        session.rollback()
        existing = session.scalar(select(Page).where(Page.kind == "journal", Page.record_date == record_date))
        if existing is None:
            raise PageConflict("concurrent_write") from None
        if existing.trashed_at is not None:
            raise PageConflict("journal_exists", page_id=existing.id, trashed=True) from None
        return existing, False
    return page, True


def set_favorite(session: Session, page_id: int, favorite: bool) -> Page:
    """Pin or unpin a page in the sidebar. Not a content change: the version and edit time stay."""
    page = get(session, page_id, lock=True)
    _check_live(page)
    if favorite and page.favorited_at is None:
        page.favorited_at = now()
    elif not favorite:
        page.favorited_at = None
    session.commit()
    return page


def duplicate(session: Session, page_id: int, body) -> Page:
    """A copy placed right after the original: same properties and body, new block IDs, copied images.

    Sub-pages are not copied. A journal copy becomes a note (one journal per date).
    """
    digest = _hash("duplicate", page_id, _body(body))
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    _lock_tree(session)
    replay = _replay(session, body.request_id, digest)
    if replay is not None:
        return replay
    source = get(session, page_id)
    _check_live(source)
    session.execute(sql_update(Page).where(
        Page.trashed_at.is_(None), Page.position > source.position,
        Page.parent_id.is_(None) if source.parent_id is None else Page.parent_id == source.parent_id,
    ).values(position=Page.position + 1))
    title = f"{source.title or '제목 없음'} (사본)"[:200]
    copy = Page(parent_id=source.parent_id, position=source.position + 1, title=title, icon=source.icon,
                kind="note" if source.kind == "journal" else source.kind, record_date=source.record_date,
                status=source.status, tags=list(source.tags or []), goal_id=source.goal_id,
                project_id=source.project_id, application_id=source.application_id, decision_id=source.decision_id,
                content=dict(EMPTY_DOC), version=1)
    session.add(copy)
    session.flush()
    mapping = {}
    for row in session.scalars(select(PageAttachment).where(PageAttachment.page_id == source.id)):
        clone = PageAttachment(page_id=copy.id, filename=row.filename, content_type=row.content_type, size=row.size,
                               sha256=row.sha256, content=row.content)
        session.add(clone)
        session.flush()
        mapping[row.id] = clone.id
    copy.content = page_content.remap(source.content, mapping, lambda: str(uuid4()))
    # Sharing is a per-page decision: a copy starts private.
    copy.categories = list(source.categories or [])
    _add_revision(session, copy, "create")
    _reindex(session, copy)
    queue_index(copy)
    return _commit(session, copy, body.request_id, "duplicate", digest)


def export(session: Session, page_id: int) -> tuple[str, str]:
    """(file name, markdown) for downloading a page."""
    page = get(session, page_id)
    name = (page.title or "제목 없음").replace("/", "_").replace("\\", "_").strip()[:120] or "page"
    return f"{name}.md", page_markdown(page.title, page.content)


# ---- attachments ---------------------------------------------------------------------------------

def _sniff(content: bytes) -> str | None:
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "image/webp"
    return None


def add_attachment(session: Session, page_id: int, filename: str, content: bytes) -> PageAttachment:
    page = get(session, page_id)
    _check_live(page)
    if not content:
        raise PageInvalid("attachment_empty")
    if len(content) > MAX_ATTACHMENT_BYTES:
        raise PageInvalid("attachment_too_large")
    content_type = _sniff(content)
    if content_type is None:
        raise PageInvalid("attachment_type_not_allowed")
    name = (filename or "").replace("/", "_").replace("\\", "_").strip()[:255] or "attachment"
    attachment = PageAttachment(page_id=page.id, filename=name, content_type=content_type, size=len(content),
                                sha256=hashlib.sha256(content).hexdigest(), content=content)
    session.add(attachment)
    session.commit()
    return attachment


def attachments(session: Session, page_id: int) -> list[PageAttachment]:
    get(session, page_id)
    return list(session.scalars(select(PageAttachment).where(PageAttachment.page_id == page_id)
                                .order_by(PageAttachment.id)))


def attachment(session: Session, attachment_id: int) -> PageAttachment:
    row = session.get(PageAttachment, attachment_id)
    if row is None:
        raise PageNotFound(f"page_attachment:{attachment_id} not found")
    return row


def delete_attachment(session: Session, attachment_id: int) -> None:
    session.delete(attachment(session, attachment_id))
    session.commit()
