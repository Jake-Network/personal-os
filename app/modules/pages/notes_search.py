"""The only way page text reaches the advisor (design D5-D7). Everything here fails closed.

A page is visible to the advisor when the user shared it (sharing_enabled), it is not in the trash, none of its topics
is excluded, and, while any topic exclusion applies, it has at least one topic (a page without topics is "topic
unknown"). Even then it is read only when the request turned note search on (notes_scope). Search reads only the
pinned revision the indexer froze, so a citation names a revision that never changes.
"""
import math
import re

from sqlalchemy import delete, func, or_, select, update

from app.config import settings
from app.modules.database.model import AdvisorMessage, ContextSnapshot, Page, PageChunk, PageRevision

MAX_CITATIONS = 6
PER_PAGE = 2
CANDIDATES = 60
SEARCHABLE = {"ready", "text_only"}


def _excluded_names(session, excluded) -> set[str]:
    from app.modules.context.privacy_manager import privacy_manager
    return {str(c) for c in privacy_manager.get_excluded(session)} | {str(c) for c in excluded or ()}


def _visible(page: Page | None, excluded: set[str]) -> bool:
    if page is None or not page.sharing_enabled or page.trashed_at is not None:
        return False
    topics = set(page.categories or [])
    if topics & excluded:
        return False
    return bool(topics) or not excluded


def visible_pages(session, excluded=frozenset(), page_ids=None) -> list[Page]:
    names = _excluded_names(session, excluded)
    query = select(Page).where(Page.sharing_enabled.is_(True), Page.trashed_at.is_(None))
    if page_ids is not None:
        query = query.where(Page.id.in_(list(page_ids)))
    return [page for page in session.scalars(query) if _visible(page, names)]


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[\w가-힣]{2,}", text.lower()))


def _cosine(left, right) -> float:
    denominator = math.hypot(*left) * math.hypot(*right)
    return sum(a * b for a, b in zip(left, right)) / denominator if denominator else 0.0


def search(session, query: str, excluded=frozenset(), limit: int = MAX_CITATIONS):
    """Shared notes matching the question: excerpts of pinned revisions, with refs and honest flags."""
    from app.modules.context.types import ToolResult
    from app.modules.documents import embedding

    result = ToolResult(data={"query": query, "citations": []})
    if not query.strip():
        return result
    pages = visible_pages(session, excluded)
    if not pages:
        result.flags.append({"code": "no_shared_notes", "category": "notes"})
        return result
    behind = [page for page in pages if page.index_status not in SEARCHABLE]
    if behind:
        # Recent edits or new pages not yet searchable: say so instead of answering as if they did not exist.
        result.flags.append({"code": "notes_index_pending", "category": "notes", "count": len(behind)})
    by_revision = {page.indexed_revision_id: page for page in pages if page.indexed_revision_id}
    if not by_revision:
        return result
    revision_ids = list(by_revision)
    tokens = _tokens(query)
    vector = None
    has_vectors = session.scalar(select(func.count()).select_from(PageChunk).where(
        PageChunk.revision_id.in_(revision_ids), PageChunk.embedding.is_not(None),
        PageChunk.embedding_model == settings.embedding_model))
    from app.modules.pages.indexer import embedding_is_local
    if has_vectors and embedding_is_local():
        try:
            vector = embedding.embed_query(query[:4000])
        except Exception:
            vector = None
    if vector is None:
        result.flags.append({"code": "note_semantic_search_unavailable", "category": "notes"})
    candidates = {}
    if vector is not None:
        dims = func.vector_dims(PageChunk.embedding)
        for chunk in session.scalars(select(PageChunk).where(
                PageChunk.revision_id.in_(revision_ids), PageChunk.embedding.is_not(None),
                PageChunk.embedding_model == settings.embedding_model, dims == len(vector))
                .order_by(PageChunk.embedding.cosine_distance(vector)).limit(CANDIDATES)):
            candidates[chunk.id] = chunk
    if tokens:
        conditions = [PageChunk.text.ilike("%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%",
                                           escape="\\") for t in sorted(tokens)[:12]]
        for chunk in session.scalars(select(PageChunk).where(PageChunk.revision_id.in_(revision_ids), or_(*conditions))
                                     .order_by(PageChunk.id).limit(CANDIDATES)):
            candidates[chunk.id] = chunk
    ranked = []
    for chunk in candidates.values():
        # Substring, not whole-token, matching: Korean words carry particles ("몰입" in "몰입에").
        lowered = chunk.text.lower()
        lexical = sum(token in lowered for token in tokens) / max(1, len(tokens))
        cosine = _cosine(vector, chunk.embedding) if vector is not None and chunk.embedding is not None and \
            chunk.embedding_model == settings.embedding_model and len(chunk.embedding) == len(vector) else None
        if cosine is None:
            if lexical == 0:
                continue
            score = lexical
        else:
            if cosine < 0.35 and lexical == 0:
                continue
            score = cosine * 0.7 + lexical * 0.3
        ranked.append((score, chunk))
    ranked.sort(key=lambda item: (-item[0], item[1].id))
    chosen, per_page = [], {}
    for _, chunk in ranked:
        if len(chosen) >= limit:
            break
        if per_page.get(chunk.page_id, 0) >= PER_PAGE:
            continue
        per_page[chunk.page_id] = per_page.get(chunk.page_id, 0) + 1
        chosen.append(chunk)
    revisions = {row.id: row for row in session.scalars(select(PageRevision).where(
        PageRevision.id.in_({chunk.revision_id for chunk in chosen})))} if chosen else {}
    for chunk in chosen:
        page, revision = by_revision[chunk.revision_id], revisions[chunk.revision_id]
        result.data["citations"].append({
            "ref": f"page_chunks:{chunk.id}", "page_id": page.id, "revision_id": revision.id, "chunk_id": chunk.id,
            "title": revision.title or ("일기" if page.kind == "journal" else "제목 없음"), "kind": page.kind,
            "record_date": page.record_date.isoformat() if page.record_date else None,
            "section": chunk.section, "text": chunk.text, "as_of": revision.updated_at.isoformat(),
        })
        result.refs.append({"table": "pages", "id": page.id, "revision_id": revision.id, "chunk_id": chunk.id,
                            "updated_at": revision.updated_at.isoformat()})
    if chosen:
        result.source_updated_at = max(revisions[chunk.revision_id].updated_at for chunk in chosen)
    else:
        result.flags.append({"code": "no_relevant_notes", "category": "notes"})
    return result


def citation_topics(session, citations) -> tuple[list[str], bool]:
    """(sorted topics of the cited pages, whether any cited page had no topic)."""
    ids = {c["page_id"] for c in citations}
    if not ids:
        return [], False
    pages = list(session.scalars(select(Page).where(Page.id.in_(ids))))
    topics = sorted({str(c) for page in pages for c in page.categories or []})
    return topics, any(not page.categories for page in pages) or len(pages) < len(ids)


def payload_evidence(payload: dict) -> list[dict]:
    """Every (page_id, revision_id) a snapshot's text depends on."""
    citations = payload.get("data", {}).get("search_notes", {}).get("citations", [])
    return [*payload.get("note_dependencies", []), *citations]


def evidence_allowed(session, evidence: list[dict], excluded=frozenset(), scope: dict | None = None) -> bool:
    """Cited notes may be sent (again) only while shared, live, topic-allowed and searched in this request.

    `scope` is the request's source scope; None (an internal check, not a send) skips only the request switch."""
    if not evidence:
        return True
    if scope is not None and not scope.get("notes_enabled", False):
        return False
    names = _excluded_names(session, excluded)
    for item in evidence:
        page_id, revision_id = item.get("page_id"), item.get("revision_id")
        if not isinstance(page_id, int) or not isinstance(revision_id, int):
            return False
        if not _visible(session.get(Page, page_id), names):
            return False
        revision = session.get(PageRevision, revision_id)
        if revision is None or revision.page_id != page_id:
            return False
    return True


def ref_allowed(session, ref: dict, excluded=frozenset(), scope: dict | None = None) -> bool:
    """A {table: "pages", id, revision_id} provenance reference."""
    revision_id = ref.get("revision_id")
    if not isinstance(revision_id, int):
        # A page reference without a pinned revision is not note evidence this module produced.
        return False
    return evidence_allowed(session, [{"page_id": ref.get("id"), "revision_id": revision_id}], excluded, scope)


def _citing_snapshots(session, page_ids) -> list[str]:
    wanted = {str(page_id) for page_id in page_ids}
    found = []
    for snapshot_id, refs, dependencies in session.execute(select(
            ContextSnapshot.id, ContextSnapshot.record_references, ContextSnapshot.payload["note_dependencies"])):
        hit = any(isinstance(ref, dict) and ref.get("table") == "pages" and str(ref.get("id")) in wanted
                  for ref in refs or [])
        hit |= any(isinstance(item, dict) and str(item.get("page_id")) in wanted for item in dependencies or [])
        if hit:
            found.append(snapshot_id)
    return found


def invalidate_evidence(session, page_ids, *, purge: bool = False) -> None:
    """Before pages are deleted: answers that cited them are never resent; with purge their captured context goes."""
    from app.modules.context.record_privacy import invalidate_deleted_source
    for page_id in page_ids:
        invalidate_deleted_source(session, "pages", page_id)
    if not purge:
        return
    from app.modules.context.evidence_lock import hold_evidence_lock
    from app.modules.documents.evidence import _purge_runtime_copies
    # Wait for contexts being assembled to commit; later ones see the deletion.
    hold_evidence_lock(session, exclusive=True)
    snapshot_ids = _copied_into(session, set(_citing_snapshots(session, page_ids)))
    if not snapshot_ids:
        return
    _purge_runtime_copies(session, list(snapshot_ids))
    session.execute(update(AdvisorMessage).where(AdvisorMessage.context_snapshot_id.in_(snapshot_ids))
                    .values(context_purged=True), execution_options={"synchronize_session": "fetch"})
    session.execute(delete(ContextSnapshot).where(ContextSnapshot.id.in_(snapshot_ids)),
                    execution_options={"synchronize_session": "fetch"})
    session.flush()


def _copied_into(session, cited: set[str]) -> set[str]:
    """The snapshots citing the notes plus every snapshot that copied their text, directly or through other turns:
    derived snapshots (plans, comparisons), replayed or searched answers (advisor_messages) and conversation summaries
    of those answers."""
    if not cited:
        return set()
    from app.modules.database.model import ConversationSummary
    message_snapshot = dict(session.execute(select(AdvisorMessage.id, AdvisorMessage.context_snapshot_id)
                                            .where(AdvisorMessage.context_snapshot_id.is_not(None))).all())
    summary_messages = {}
    for summary_id, references in session.execute(select(ConversationSummary.id, ConversationSummary.source_references)):
        summary_messages[summary_id] = {ref.get("id") for ref in references or []
                                        if isinstance(ref, dict) and ref.get("table") == "advisor_messages"}
    sources = {}
    for snapshot_id, references, derived in session.execute(select(
            ContextSnapshot.id, ContextSnapshot.record_references, ContextSnapshot.payload["derived_snapshot_ids"])):
        upstream = {value for value in derived or [] if isinstance(value, str)}
        for ref in references or []:
            if not isinstance(ref, dict):
                continue
            if ref.get("table") == "advisor_messages":
                upstream.add(message_snapshot.get(ref.get("id")))
            elif ref.get("table") == "conversation_summaries":
                upstream.update(message_snapshot.get(m) for m in summary_messages.get(ref.get("id"), ()))
        upstream.discard(None)
        if upstream:
            sources[snapshot_id] = upstream
    affected = set(cited)
    while True:
        more = {key for key, upstream in sources.items() if upstream & affected} - affected
        if not more:
            return affected
        affected |= more


# ---- approved advisor writes (note_append) ---------------------------------------------------------------

def append_target_ok(session, page_id: int) -> bool:
    """The advisor only saw shared, live pages; it may propose appending only to one of those.

    Checked again at approval under the page's row lock (apply_append), since sharing can be turned off meanwhile."""
    page = session.get(Page, page_id)
    return page is not None and page.sharing_enabled and page.trashed_at is None


def apply_append(session, *, page_id=None, record_date=None, text: str) -> dict:
    """Apply an approved append (the approval owns the transaction)."""
    from app.modules.pages import page_manager
    try:
        page = page_manager.append_text(session, page_id=page_id, record_date=record_date, text=text,
                                        require_shared=page_id is not None)
    except (page_manager.PageInvalid, page_manager.PageConflict, page_manager.PageNotFound) as exc:
        raise ValueError(str(exc)) from exc
    return {"table": "pages", "id": page.id}
