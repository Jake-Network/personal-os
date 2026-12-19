"""Add derived page search blocks and mention links, and page favorites.

page_blocks and page_links are rebuilt from the page body on every save; this revision backfills them from the
bodies already stored (bodies saved before validation existed are read defensively). pages gains a nullable
favorited_at column; no existing value changes.
"""

import re

import sqlalchemy as sa
from alembic import op

revision = "0022_page_blocks_links"
down_revision = "0021_pages"
branch_labels = None
depends_on = None

TEXTBLOCKS = {"paragraph", "heading", "codeBlock", "detailsSummary"}


def _inline_text(node):
    parts = []
    for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
        if not isinstance(child, dict):
            continue
        if child.get("type") == "text" and isinstance(child.get("text"), str):
            parts.append(child["text"])
        elif child.get("type") == "hardBreak":
            parts.append("\n")
        elif child.get("type") == "recordMention":
            # Bodies saved before validation can hold any JSON here (a list or string for attrs).
            attrs = child.get("attrs")
            label = attrs.get("label") if isinstance(attrs, dict) else None
            parts.append(label if isinstance(label, str) else "")
    return "".join(parts)


def _derive(content):
    """A frozen copy of the app's derivation at this revision, so later code changes do not alter the backfill."""
    blocks, links = [], set()

    def walk(node, block_id):
        if not isinstance(node, dict):
            return
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        if node.get("type") == "recordMention":
            table, record_id = attrs.get("table"), attrs.get("id")
            if isinstance(table, str) and re.fullmatch(r"[a-z_]{1,40}", table) \
                    and isinstance(record_id, int) and not isinstance(record_id, bool) and 0 <= record_id < 2**31:
                links.add((table, record_id))
            return
        own = attrs.get("id")
        current = own if isinstance(own, str) and 0 < len(own) <= 64 else block_id
        if node.get("type") in TEXTBLOCKS:
            text = _inline_text(node).strip()
            if text:
                blocks.append((current, node["type"][:32], text[:200_000]))
        elif node.get("type") == "image":
            alt = attrs.get("alt")
            if isinstance(alt, str) and alt.strip():
                blocks.append((current, "image", alt.strip()[:500]))
            return
        # Children of a text block are inline: walking them collects its mentions.
        for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
            walk(child, current)

    walk(content, None)
    return blocks, links


def upgrade():
    op.add_column("pages", sa.Column("favorited_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "page_blocks",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("block_id", sa.String(64), nullable=True),
        sa.Column("type", sa.String(32), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
    )
    op.create_index("ix_page_blocks_page_id", "page_blocks", ["page_id"])
    op.create_table(
        "page_links",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("page_id", sa.Integer(), sa.ForeignKey("pages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("target_table", sa.String(40), nullable=False),
        sa.Column("target_id", sa.Integer(), nullable=False),
        sa.UniqueConstraint("page_id", "target_table", "target_id", name="uq_page_links_target"),
    )
    op.create_index("ix_page_links_target", "page_links", ["target_table", "target_id"])

    connection = op.get_bind()
    pages = sa.table("pages", sa.column("id", sa.Integer()), sa.column("content", sa.JSON()))
    blocks_table = sa.table("page_blocks", sa.column("page_id"), sa.column("position"), sa.column("block_id"),
                            sa.column("type"), sa.column("text"))
    links_table = sa.table("page_links", sa.column("page_id"), sa.column("target_table"), sa.column("target_id"))
    for page_id, content in connection.execute(sa.select(pages.c.id, pages.c.content)).all():
        blocks, links = _derive(content)
        if blocks:
            connection.execute(blocks_table.insert(), [
                {"page_id": page_id, "position": i, "block_id": b, "type": t, "text": x}
                for i, (b, t, x) in enumerate(blocks)])
        if links:
            connection.execute(links_table.insert(), [
                {"page_id": page_id, "target_table": table, "target_id": record_id}
                for table, record_id in sorted(links)])


def downgrade():
    op.drop_table("page_links")
    op.drop_table("page_blocks")
    op.drop_column("pages", "favorited_at")
