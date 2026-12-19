"""Pages: local notes and journals. A page reaches the advisor only when shared and searched (notes_search)."""
from datetime import date
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from sqlalchemy.orm import Session

from app.modules.database import get_session
from app.modules.pages import page_manager as manager
from app.schema.page_schema import (
    JournalItem, JournalOpen, PageAttachmentItem, PageCreate, PageDetail, PageDuplicate, PageFavorite, PageKind,
    PageMove, PagePatch, PageReference, PageRevisionDetail, PageRevisionSummary, PageSearchItem, PageStatus,
    PageSummary, RevisionRestore,
)

router = APIRouter(prefix="/api/pages", tags=["pages"])


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except manager.PageNotFound as exc:
        raise HTTPException(404, str(exc)) from exc
    except manager.PageConflict as exc:
        raise HTTPException(409, exc.detail()) from exc
    except manager.PageInvalid as exc:
        raise HTTPException(422, str(exc)) from exc


def _references(rows) -> list[PageReference]:
    return [PageReference(page=PageSummary.model_validate(page, from_attributes=True), context=context)
            for page, context in rows]


@router.get("", response_model=list[PageSearchItem])
def list_pages(q: str | None = Query(None, max_length=200), kind: PageKind | None = None,
               status: PageStatus | None = None, tag: str | None = Query(None, max_length=40),
               date_from: date | None = None, date_to: date | None = None, favorite: bool | None = None,
               limit: int = Query(50, ge=1, le=200), session: Session = Depends(get_session)):
    rows = manager.search(session, q=q, kind=kind, status=status, tag=tag, date_from=date_from,
                          date_to=date_to, favorite=favorite, limit=limit)
    return [PageSearchItem(**PageSummary.model_validate(page, from_attributes=True).model_dump(),
                           snippet=snippet, block_id=block_id) for page, snippet, block_id in rows]


@router.get("/references", response_model=list[PageReference])
def list_record_references(table: str = Query(..., min_length=1, max_length=40), id: int = Query(..., ge=0),
                           session: Session = Depends(get_session)):
    """Pages that mention a record (goal, project, application, decision, page...) or link it by property."""
    return _references(_call(manager.references, session, table, id))


@router.get("/tree", response_model=list[PageSummary])
def get_page_tree(session: Session = Depends(get_session)):
    return manager.tree(session)


@router.get("/trash", response_model=list[PageSummary])
def list_trashed_pages(session: Session = Depends(get_session)):
    return manager.trash_roots(session)


@router.post("/journals", response_model=JournalItem)
def open_journal(body: JournalOpen, response: Response, session: Session = Depends(get_session)):
    page, created = _call(manager.open_journal, session, body.record_date)
    if created:
        response.status_code = 201
    return JournalItem(page=PageDetail.model_validate(page, from_attributes=True), created=created)


@router.get("/attachments/{attachment_id}/content")
def get_page_attachment_content(attachment_id: int, session: Session = Depends(get_session)):
    row = _call(manager.attachment, session, attachment_id)
    return Response(row.content, media_type=row.content_type, headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(row.filename)}",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
        "Cache-Control": "private, no-store",
    })


@router.delete("/attachments/{attachment_id}", status_code=204)
def delete_page_attachment(attachment_id: int, session: Session = Depends(get_session)):
    _call(manager.delete_attachment, session, attachment_id)


@router.post("", response_model=PageDetail, status_code=201)
def create_page(body: PageCreate, session: Session = Depends(get_session)):
    return _call(manager.create, session, body)


@router.get("/{page_id}", response_model=PageDetail)
def get_page(page_id: int, session: Session = Depends(get_session)):
    return _call(manager.get, session, page_id)


@router.patch("/{page_id}", response_model=PageDetail)
def update_page(page_id: int, body: PagePatch, session: Session = Depends(get_session)):
    return _call(manager.update, session, page_id, body)


@router.get("/{page_id}/backlinks", response_model=list[PageReference])
def list_page_backlinks(page_id: int, session: Session = Depends(get_session)):
    return _references(_call(manager.backlinks, session, page_id))


@router.post("/{page_id}/favorite", response_model=PageDetail)
def set_page_favorite(page_id: int, body: PageFavorite, session: Session = Depends(get_session)):
    return _call(manager.set_favorite, session, page_id, body.favorite)


@router.post("/{page_id}/duplicate", response_model=PageDetail, status_code=201)
def duplicate_page(page_id: int, body: PageDuplicate, session: Session = Depends(get_session)):
    return _call(manager.duplicate, session, page_id, body)


@router.get("/{page_id}/export")
def export_page(page_id: int, session: Session = Depends(get_session)):
    """The page as markdown, written by the server's serializer (never by the browser)."""
    filename, text = _call(manager.export, session, page_id)
    return Response(text, media_type="text/markdown; charset=utf-8", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    })


@router.post("/{page_id}/move", response_model=PageDetail)
def move_page(page_id: int, body: PageMove, session: Session = Depends(get_session)):
    return _call(manager.move, session, page_id, body)


@router.post("/{page_id}/trash", response_model=PageDetail)
def trash_page(page_id: int, session: Session = Depends(get_session)):
    return _call(manager.trash, session, page_id)


@router.post("/{page_id}/restore", response_model=PageDetail)
def restore_page(page_id: int, session: Session = Depends(get_session)):
    return _call(manager.restore, session, page_id)


@router.delete("/{page_id}", status_code=204)
def purge_page(page_id: int, purge_evidence: bool = Query(False), session: Session = Depends(get_session)):
    """Permanently delete a trashed page. Answers that cited it are never resent; with purge_evidence their captured
    context (snapshots, run copies) is deleted too, as for documents."""
    _call(manager.purge, session, page_id, purge_evidence=purge_evidence)


@router.get("/{page_id}/revisions", response_model=list[PageRevisionSummary])
def list_page_revisions(page_id: int, session: Session = Depends(get_session)):
    return _call(manager.revisions, session, page_id)


@router.get("/{page_id}/revisions/{revision_id}", response_model=PageRevisionDetail)
def get_page_revision(page_id: int, revision_id: int, session: Session = Depends(get_session)):
    return _call(manager.revision, session, page_id, revision_id)


@router.post("/{page_id}/revisions/{revision_id}/restore", response_model=PageDetail)
def restore_page_revision(page_id: int, revision_id: int, body: RevisionRestore,
                          session: Session = Depends(get_session)):
    return _call(manager.restore_revision, session, page_id, revision_id, body)


@router.get("/{page_id}/attachments", response_model=list[PageAttachmentItem])
def list_page_attachments(page_id: int, session: Session = Depends(get_session)):
    return _call(manager.attachments, session, page_id)


@router.post("/{page_id}/attachments", response_model=PageAttachmentItem, status_code=201)
async def upload_page_attachment(page_id: int, file: UploadFile = File(...), session: Session = Depends(get_session)):
    content = await file.read(manager.MAX_ATTACHMENT_BYTES + 1)
    return _call(manager.add_attachment, session, page_id, file.filename or "", content)
