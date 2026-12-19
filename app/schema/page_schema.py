from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.enums.context_category import Category

PageKind = Literal["note", "journal", "project_log", "review", "meeting"]
PageStatus = Literal["active", "on_hold", "done"]
RequestId = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")


class PageFields(BaseModel):
    """Editable fixed properties and body. Unset fields are left unchanged on update."""
    title: str | None = Field(default=None, max_length=200)
    icon: str | None = Field(default=None, max_length=32)
    kind: PageKind | None = None
    record_date: date | None = None
    status: PageStatus | None = None
    tags: list[str] | None = Field(default=None, max_length=20)
    goal_id: int | None = None
    project_id: int | None = None
    application_id: int | None = None
    decision_id: int | None = None
    # Advisor sharing (D5): a page reaches a model only when shared here AND note search is on for the request.
    sharing_enabled: bool | None = None
    # Topics for topic exclusions; a shared page without topics is not sent while any exclusion applies.
    categories: list[Category] | None = Field(default=None, max_length=len(Category))
    # ProseMirror document JSON (design D2); the server validates and normalises it.
    content: dict[str, Any] | None = None


class PageCreate(PageFields):
    request_id: str = RequestId
    parent_id: int | None = None


class PagePatch(PageFields):
    request_id: str = RequestId
    expected_version: int = Field(ge=1)


class PageMove(BaseModel):
    request_id: str = RequestId
    expected_version: int = Field(ge=1)
    parent_id: int | None = None
    index: int = Field(ge=0)


class RevisionRestore(BaseModel):
    request_id: str = RequestId
    expected_version: int = Field(ge=1)


class PageDuplicate(BaseModel):
    request_id: str = RequestId


class PageFavorite(BaseModel):
    favorite: bool


class JournalOpen(BaseModel):
    record_date: date | None = None  # defaults to today in PERSONAL_OS_TIMEZONE


class PageSummary(BaseModel):
    id: int
    parent_id: int | None
    position: int
    title: str
    icon: str | None
    kind: str
    record_date: date | None
    status: str | None
    tags: list[str]
    goal_id: int | None
    project_id: int | None
    application_id: int | None
    decision_id: int | None
    version: int
    trashed_at: datetime | None
    favorited_at: datetime | None
    sharing_enabled: bool
    categories: list[str]
    # Note index for advisor search: pending | processing | ready | text_only (no embedding) | failed.
    index_status: str
    created_at: datetime
    updated_at: datetime


class PageSearchItem(PageSummary):
    # The first body block that matched, when the title did not; local display only.
    snippet: str | None = None
    block_id: str | None = None


class PageReference(BaseModel):
    """A page that mentions or links a record, with the text of the mentioning block."""
    page: PageSummary
    context: str | None = None


class PageDetail(PageSummary):
    content: dict[str, Any]


class JournalItem(BaseModel):
    page: PageDetail
    created: bool


class PageRevisionSummary(BaseModel):
    id: int
    page_id: int
    version: int
    title: str
    reason: str
    created_at: datetime
    updated_at: datetime


class PageRevisionDetail(PageRevisionSummary):
    content: dict[str, Any]


class PageAttachmentItem(BaseModel):
    id: int
    page_id: int
    filename: str
    content_type: str
    size: int
    sha256: str
    created_at: datetime
