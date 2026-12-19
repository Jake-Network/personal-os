"""Note index worker (design D7): freeze the page's current text as a pinned revision and chunk it for search.

Same lease pattern as the document worker. A page is claimed once its editing pauses (index_retry_after, set on every
save). The chunks come from the model-mode markdown (mentions as labels only, no record IDs). The pinned revision's
word chunks are published before embedding, so word search never waits for (or is lost to) a slow embedding server; the
lease is renewed while the embedding call runs. Vectors are made only by an embedding server on this host
(embedding_is_local, in every run mode); otherwise, or while that server is unavailable, the page stays word-searchable
(text_only) and transient failures retry with backoff. A failed run never removes the revision that was searchable
before.
"""
import asyncio
import logging
from contextlib import suppress
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.exc import SQLAlchemyError

from app.config import settings
from app.modules.database.model import Page, PageChunk, PageRevision
from app.modules.database.model.base import utcnow
from app.modules.documents import embedding
from app.modules.documents.job_failures import is_transient, retry_delay
from app.modules.documents.parsing import parse_chunks
from app.modules.pages.markdown import page_markdown

LEASE_SECONDS = 120
HEARTBEAT_SECONDS = 30
POLL_SECONDS = 20
MAX_ATTEMPTS = 4
MAX_MARKDOWN = 500_000


def embedding_is_local() -> bool:
    """Page text (shared or not) may go only to an embedding server on this host, in every run mode.

    Production startup already refuses a remote EMBEDDING_URL; a development run does not, so the note index checks
    it itself and keeps word search only when the address is not a loopback or the compose embeddings service."""
    from urllib.parse import urlsplit
    from app.modules.security.deployment_checks import local_service_host
    try:
        url = urlsplit(settings.embedding_url or "")
        return url.scheme in {"http", "https"} and local_service_host(url.hostname, "embeddings")
    except ValueError:
        return False


def _expired():
    return or_(Page.index_lease_until.is_(None), Page.index_lease_until <= utcnow())


def _eligible():
    now = utcnow()
    return and_(Page.trashed_at.is_(None), or_(
        and_(Page.index_status == "pending", or_(Page.index_retry_after.is_(None), Page.index_retry_after <= now)),
        and_(Page.index_status == "processing", _expired())))


def _owned(page_id, owner):
    return (Page.id == page_id, Page.index_status == "processing", Page.index_lease_owner == owner,
            Page.index_lease_until > utcnow())


# Index bookkeeping is not an edit: keep the page's edit time (updated_at would otherwise move on update).
def _values(**values):
    return {**values, "updated_at": Page.updated_at}


def claim(database, owner):
    with database.session() as session:
        page_id = session.scalar(select(Page.id).where(_eligible())
                                 .order_by(Page.index_retry_after.nulls_first(), Page.id).limit(1))
        if page_id is None:
            return None
        attempts = session.scalar(select(Page.index_attempts).where(Page.id == page_id)) or 0
        if attempts >= MAX_ATTEMPTS:
            session.execute(update(Page).where(Page.id == page_id, _eligible()).values(**_values(
                index_status="failed", index_error="indexing_attempts_exhausted", index_lease_owner=None,
                index_lease_until=None, index_retry_after=None)))
            session.commit()
            return False
        claimed = session.execute(update(Page).where(Page.id == page_id, _eligible()).values(**_values(
            index_status="processing", index_lease_owner=owner,
            index_lease_until=utcnow() + timedelta(seconds=LEASE_SECONDS), index_attempts=attempts + 1)))
        if not claimed.rowcount:
            session.rollback()
            return False
        page = session.get(Page, page_id)
        job = page_id, page.title, page.content, attempts + 1
        session.commit()
        return job


def _renew(database, page_id, owner) -> bool:
    with database.session() as session:
        result = session.execute(update(Page).where(*_owned(page_id, owner)).values(**_values(
            index_lease_until=utcnow() + timedelta(seconds=LEASE_SECONDS))))
        session.commit()
        return bool(result.rowcount)


async def _heartbeat(database, page_id, owner):
    """Keep the lease while a slow embedding call runs; ends (and so stops the job) once the lease is lost."""
    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)
        if not await asyncio.to_thread(_renew, database, page_id, owner):
            return


def chunks_for(title, content) -> list[dict]:
    markdown = page_markdown(title, content, mode="model")
    if len(markdown) > MAX_MARKDOWN:
        raise ValueError("page_text_too_large")
    try:
        return [{"text": chunk["text"], "section": chunk["section"]}
                for chunk in parse_chunks("page.md", markdown.encode())]
    except ValueError as exc:
        if str(exc) == "no_extractable_text_ocr_not_supported":
            return []  # an empty page is indexed as nothing to find
        raise


def publish(database, page_id, owner, title, content, chunks) -> int | None:
    """Pin the revision and make its word chunks searchable now, keeping the lease for the embedding step.

    Returns the pinned revision id, or None when the lease was lost or a save changed the page meanwhile (the page is
    then left pending for the newer text and the previously indexed revision stays searchable)."""
    with database.session() as session:
        page = session.scalar(select(Page).where(*_owned(page_id, owner)).with_for_update()
                              .execution_options(populate_existing=True))
        if page is None:
            session.rollback()
            return None
        if (page.title, page.content) != (title, content):
            session.execute(update(Page).where(Page.id == page_id).values(**_values(
                index_status="pending", index_lease_owner=None, index_lease_until=None, index_error=None)))
            session.commit()
            return None
        latest = session.scalar(select(PageRevision).where(PageRevision.page_id == page_id)
                                .order_by(PageRevision.id.desc()).limit(1).with_for_update())
        if latest is None or (latest.title, latest.content) != (title, content):
            latest = PageRevision(page_id=page_id, version=page.version, title=title, content=content,
                                  reason="index", created_at=utcnow(), updated_at=utcnow())
            session.add(latest)
        latest.pinned = True
        session.flush()
        session.execute(delete(PageChunk).where(PageChunk.page_id == page_id))
        session.add_all([PageChunk(page_id=page_id, revision_id=latest.id, ordinal=i, section=chunk["section"],
                                   text=chunk["text"]) for i, chunk in enumerate(chunks)])
        session.execute(update(Page).where(Page.id == page_id).values(**_values(indexed_revision_id=latest.id)))
        revision_id = latest.id
        session.commit()
        return revision_id


def finish(database, page_id, owner, *, status, error=None, retry_after=None, cancelled=False, revision_id=None,
           vectors=None):
    """Release the lease; with vectors, attach them to the chunks publish() stored for revision_id."""
    with database.session() as session:
        page = session.scalar(select(Page).where(*_owned(page_id, owner)).with_for_update()
                              .execution_options(populate_existing=True))
        if page is None:
            session.rollback()  # the lease was lost or a save re-queued the page: the newer job wins
            return
        values = dict(index_lease_owner=None, index_lease_until=None, index_retry_after=retry_after,
                      index_error=error, index_status=status)
        if cancelled:
            values.update(index_status="pending", index_attempts=Page.index_attempts - 1)
        if vectors is not None and revision_id is not None and page.indexed_revision_id == revision_id:
            chunks = session.scalars(select(PageChunk).where(PageChunk.revision_id == revision_id)
                                     .order_by(PageChunk.ordinal)).all()
            if len(chunks) == len(vectors):
                for chunk, vector in zip(chunks, vectors):
                    chunk.embedding, chunk.embedding_model = vector, settings.embedding_model
            else:
                values.update(index_status="text_only", index_error="embedding_count_mismatch")
        session.execute(update(Page).where(Page.id == page_id).values(**_values(**values)))
        session.commit()


async def process_one(database) -> bool:
    owner = str(uuid4())
    job = await asyncio.to_thread(claim, database, owner)
    if job is None:
        return False
    if job is False:
        return True
    page_id, title, content, attempt = job
    heartbeat = asyncio.create_task(_heartbeat(database, page_id, owner))
    try:
        try:
            chunks = await asyncio.to_thread(chunks_for, title, content)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            code = str(exc) if str(exc) == "page_text_too_large" else type(exc).__name__
            await asyncio.to_thread(finish, database, page_id, owner, status="failed", error=code)
            return True
        # Word search never waits for the embedding server.
        revision_id = await asyncio.to_thread(publish, database, page_id, owner, title, content, chunks)
        if revision_id is None:
            return True
        if not chunks:
            await asyncio.to_thread(finish, database, page_id, owner, status="ready")
            return True
        if not embedding_is_local():
            await asyncio.to_thread(finish, database, page_id, owner, status="text_only",
                                    error="embedding_not_local")
            return True
        embed = asyncio.create_task(embedding.embed_texts([chunk["text"] for chunk in chunks]))
        try:
            await asyncio.wait({embed, heartbeat}, return_when=asyncio.FIRST_COMPLETED)
        except asyncio.CancelledError:
            embed.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await embed
            raise
        if not embed.done():  # the lease was lost: another worker owns the page now
            embed.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await embed
            return True
        try:
            vectors = embed.result()
        except Exception as exc:
            # Words still find the note; semantic search waits for the embedding server.
            status, retry_after = "text_only", None
            if is_transient(exc) and attempt < MAX_ATTEMPTS:
                status, retry_after = "pending", utcnow() + retry_delay(attempt)
            await asyncio.to_thread(finish, database, page_id, owner, status=status, error="embedding_unavailable",
                                    retry_after=retry_after)
            return True
        await asyncio.to_thread(finish, database, page_id, owner, status="ready", revision_id=revision_id,
                                vectors=vectors)
        return True
    except asyncio.CancelledError:
        await asyncio.to_thread(finish, database, page_id, owner, status="pending", cancelled=True)
        raise
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def process_pending(database, stop_event):
    while not stop_event.is_set():
        try:
            if await process_one(database):
                continue
        except SQLAlchemyError:
            logging.getLogger(__name__).warning("note_index_database_unavailable")
        except Exception:  # never let one page end the worker; its lease lets it be reclaimed
            logging.getLogger(__name__).exception("note_index_iteration_failed")
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=POLL_SECONDS)
