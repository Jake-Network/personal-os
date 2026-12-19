"""Connect pages to the advisor behind a sharing gate: sharing flag, topics, note index state and search chunks.

Every existing page stays private (sharing_enabled false) with no topics, and is queued for indexing. Revisions gain
a pinned flag (false for all existing rows). No existing value changes.
"""

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector

revision = "0023_page_sharing_chunks"
down_revision = "0022_page_blocks_links"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("pages", sa.Column("sharing_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.add_column("pages", sa.Column("categories", sa.JSON(), nullable=False, server_default=sa.text("'[]'")))
    op.add_column("pages", sa.Column("index_status", sa.String(16), nullable=False, server_default=sa.text("'pending'")))
    op.add_column("pages", sa.Column("index_attempts", sa.Integer(), nullable=False, server_default=sa.text("0")))
    op.add_column("pages", sa.Column("index_retry_after", sa.DateTime(timezone=True), nullable=True))
    op.add_column("pages", sa.Column("index_lease_owner", sa.String(64), nullable=True))
    op.add_column("pages", sa.Column("index_lease_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("pages", sa.Column("index_error", sa.String(80), nullable=True))
    op.add_column("pages", sa.Column("indexed_revision_id", sa.Integer(), nullable=True))
    op.add_column("page_revisions", sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.create_foreign_key("fk_pages_indexed_revision", "pages", "page_revisions", ["indexed_revision_id"], ["id"],
                          ondelete="SET NULL")
    op.create_table(
        "page_chunks",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("revision_id", sa.Integer(), sa.ForeignKey("page_revisions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ordinal", sa.Integer(), nullable=False),
        sa.Column("section", sa.String(200), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("embedding", Vector(), nullable=True),
        sa.Column("embedding_model", sa.String(200), nullable=True),
        sa.UniqueConstraint("revision_id", "ordinal", name="uq_page_chunk_ordinal"),
    )
    op.create_index("ix_page_chunks_page_id", "page_chunks", ["page_id"])
    op.create_index("ix_page_chunks_revision_id", "page_chunks", ["revision_id"])


def downgrade():
    op.drop_table("page_chunks")
    op.drop_constraint("fk_pages_indexed_revision", "pages", type_="foreignkey")
    op.drop_column("page_revisions", "pinned")
    for column in ("indexed_revision_id", "index_error", "index_lease_until", "index_lease_owner", "index_retry_after",
                   "index_attempts", "index_status", "categories", "sharing_enabled"):
        op.drop_column("pages", column)
