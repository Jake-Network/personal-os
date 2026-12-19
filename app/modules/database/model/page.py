"""Editable pages: a tree of notes and journals whose body is one opaque editor JSON document.

Pages are local by default. Only a page the user shares (sharing_enabled) can reach the advisor, and only through
app.modules.pages.notes_search when a request turns note search on (design D5-D7).
"""
from datetime import date, datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import JSON, Boolean, Date, ForeignKey, Index, Integer, LargeBinary, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.database.model.base import Base, UTCDateTime, utcnow


class Page(Base):
    __tablename__ = "pages"
    # Links from local-only pages are SET NULL and never block or reveal anything to advisor deletes.
    local_only_links = True
    __table_args__ = (
        # One journal per local date, trashed journals included: restore never collides.
        Index("uq_pages_journal_date", "record_date", unique=True, postgresql_where=text("kind = 'journal'")),
        Index("ix_pages_parent_position", "parent_id", "position"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    # NO ACTION (not CASCADE): a subtree is only removed by an explicit purge of trashed pages.
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("pages.id"))
    position: Mapped[int] = mapped_column(Integer, default=0)
    title: Mapped[str] = mapped_column(String(200), default="")
    icon: Mapped[str | None] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(16))  # note | journal | project_log | review | meeting
    record_date: Mapped[date | None] = mapped_column(Date)  # local date in PERSONAL_OS_TIMEZONE
    status: Mapped[str | None] = mapped_column(String(16))  # active | on_hold | done
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    goal_id: Mapped[int | None] = mapped_column(ForeignKey("goals.id", ondelete="SET NULL"))
    project_id: Mapped[int | None] = mapped_column(ForeignKey("career_records.id", ondelete="SET NULL"))
    application_id: Mapped[int | None] = mapped_column(ForeignKey("job_applications.id", ondelete="SET NULL"))
    decision_id: Mapped[int | None] = mapped_column(ForeignKey("decision_journal.id", ondelete="SET NULL"))
    content: Mapped[dict] = mapped_column(JSON)
    version: Mapped[int] = mapped_column(Integer, default=1)
    trashed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), index=True)
    # The page whose trashing took this one along; restoring that page brings back only this group.
    trashed_with_id: Mapped[int | None] = mapped_column(Integer)
    # Set when the page is pinned to the sidebar's favorites; the time orders them.
    favorited_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    # Advisor sharing (D5): off by default; topics (Category values) for topic exclusions. A page without topics is
    # "topic unknown" and is never sent while any topic exclusion applies.
    sharing_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    categories: Mapped[list[str]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    # Note index job (D7), like document versions: one row-level lease, retries with backoff. index_retry_after is also
    # the idle delay after an edit, so a page is indexed once its editing pauses, not on every keystroke.
    index_status: Mapped[str] = mapped_column(String(16), default="pending", server_default=text("'pending'"))
    index_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    index_retry_after: Mapped[datetime | None] = mapped_column(UTCDateTime())
    index_lease_owner: Mapped[str | None] = mapped_column(String(64))
    index_lease_until: Mapped[datetime | None] = mapped_column(UTCDateTime())
    index_error: Mapped[str | None] = mapped_column(String(80))
    # The pinned revision whose chunks are searchable now; a failed index keeps the previous one.
    indexed_revision_id: Mapped[int | None] = mapped_column(ForeignKey("page_revisions.id", ondelete="SET NULL",
                                                                       use_alter=True, name="fk_pages_indexed_revision"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, onupdate=utcnow)


class PageBlock(Base):
    """Derived, disposable: the text of each block of the current body, rebuilt on every save (body search)."""
    __tablename__ = "page_blocks"
    id: Mapped[int] = mapped_column(primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    # The editor's block ID; it can change when a block is dragged or pasted, so nothing refers to it durably.
    block_id: Mapped[str | None] = mapped_column(String(64))
    type: Mapped[str] = mapped_column(String(32))
    text: Mapped[str] = mapped_column(Text)


class PageLink(Base):
    """Derived, disposable: the records (and pages) the current body mentions, rebuilt on every save (backlinks)."""
    __tablename__ = "page_links"
    __table_args__ = (
        UniqueConstraint("page_id", "target_table", "target_id", name="uq_page_links_target"),
        Index("ix_page_links_target", "target_table", "target_id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"))
    target_table: Mapped[str] = mapped_column(String(40))
    target_id: Mapped[int] = mapped_column(Integer)


class PageRevision(Base):
    """A saved title and body. Edits within a short window update the latest edit revision."""
    __tablename__ = "page_revisions"
    id: Mapped[int] = mapped_column(primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(200))
    content: Mapped[dict] = mapped_column(JSON)
    reason: Mapped[str] = mapped_column(String(16))  # create | edit | restore | index | append
    # Indexed (and so citable) revisions are frozen: later edits start a new revision instead of merging into them.
    pinned: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class PageChunk(Base):
    """Search chunks of a pinned revision's model-mode markdown. A citation names the revision, never the live page.

    embedding is null when the local embedding server was unavailable: the chunk is still found by words.
    """
    __tablename__ = "page_chunks"
    __table_args__ = (UniqueConstraint("revision_id", "ordinal", name="uq_page_chunk_ordinal"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    revision_id: Mapped[int] = mapped_column(ForeignKey("page_revisions.id", ondelete="CASCADE"), index=True)
    ordinal: Mapped[int] = mapped_column(Integer)
    section: Mapped[str | None] = mapped_column(String(200))
    text: Mapped[str] = mapped_column(Text)
    embedding: Mapped[list[float] | None] = mapped_column(Vector(), nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(String(200))


class PageAttachment(Base):
    __tablename__ = "page_attachments"
    id: Mapped[int] = mapped_column(primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(64))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    content: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class PageWriteReceipt(Base):
    """A retried request with the same ID returns the first outcome instead of writing again."""
    __tablename__ = "page_write_receipts"
    request_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    page_id: Mapped[int] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    operation: Mapped[str] = mapped_column(String(16))  # create | update | move | restore_revision
    payload_hash: Mapped[str] = mapped_column(String(64))
    result_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
