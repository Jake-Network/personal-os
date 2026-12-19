"""Editable pages: a tree of notes and journals whose body is one opaque editor JSON document.

Phase 1 keeps pages local: no advisor tool, sharing policy or index reads them.
"""
from datetime import date, datetime

from sqlalchemy import JSON, Date, ForeignKey, Index, Integer, LargeBinary, String, Text, UniqueConstraint, text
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
    reason: Mapped[str] = mapped_column(String(16))  # create | edit | restore
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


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
