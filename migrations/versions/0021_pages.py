"""Add editable pages, their revisions, attachments and write receipts.

All four tables are new; no existing row is read or changed.
"""

import sqlalchemy as sa
from alembic import op

revision = "0021_pages"
down_revision = "0020_cashflow_rules_recurring"
branch_labels = None
depends_on = None


def timestamp(name, nullable=False):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade():
    op.create_table(
        "pages",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("parent_id", sa.Integer(), sa.ForeignKey("pages.id"), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("icon", sa.String(32), nullable=True),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("record_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(16), nullable=True),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("goal_id", sa.Integer(), sa.ForeignKey("goals.id", ondelete="SET NULL"), nullable=True),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("career_records.id", ondelete="SET NULL"), nullable=True),
        sa.Column("application_id", sa.Integer(), sa.ForeignKey("job_applications.id", ondelete="SET NULL"),
                  nullable=True),
        sa.Column("decision_id", sa.Integer(), sa.ForeignKey("decision_journal.id", ondelete="SET NULL"),
                  nullable=True),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        timestamp("trashed_at", nullable=True),
        sa.Column("trashed_with_id", sa.Integer(), nullable=True),
        timestamp("created_at"),
        timestamp("updated_at"),
    )
    op.create_index("uq_pages_journal_date", "pages", ["record_date"], unique=True,
                    postgresql_where=sa.text("kind = 'journal'"))
    op.create_index("ix_pages_parent_position", "pages", ["parent_id", "position"])
    op.create_index("ix_pages_trashed_at", "pages", ["trashed_at"])
    op.create_table(
        "page_revisions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("reason", sa.String(16), nullable=False),
        timestamp("created_at"),
        timestamp("updated_at"),
    )
    op.create_index("ix_page_revisions_page_id", "page_revisions", ["page_id"])
    op.create_table(
        "page_attachments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("content_type", sa.String(64), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        timestamp("created_at"),
    )
    op.create_index("ix_page_attachments_page_id", "page_attachments", ["page_id"])
    op.create_table(
        "page_write_receipts",
        sa.Column("request_id", sa.String(128), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("operation", sa.String(16), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("result_version", sa.Integer(), nullable=False),
        timestamp("created_at"),
    )
    op.create_index("ix_page_write_receipts_page_id", "page_write_receipts", ["page_id"])


def downgrade():
    op.drop_table("page_write_receipts")
    op.drop_table("page_attachments")
    op.drop_table("page_revisions")
    op.drop_table("pages")
