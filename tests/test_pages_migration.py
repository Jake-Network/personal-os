"""0021_pages and 0022_page_blocks_links add page tables without touching existing rows and match the ORM models."""
from alembic import command
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

import pytest

from app.modules.database.migration_manager import alembic_config
from app.modules.database.model import Base

PAGE_TABLES = ("pages", "page_revisions", "page_attachments", "page_write_receipts", "page_blocks", "page_links",
               "page_chunks")
PREVIOUS = "0020_cashflow_rules_recurring"


def own_schema(connection):
    """The test's schema. Without it the inspector lists every table visible on the search path, public included."""
    return connection.execute(text("SELECT current_schema()")).scalar_one()


def test_upgrade_preserves_existing_rows_and_downgrade_removes_only_pages(postgres_url):
    config = alembic_config(postgres_url)
    command.upgrade(config, PREVIOUS)
    engine = create_engine(postgres_url)
    try:
        with engine.begin() as connection:
            connection.execute(text(
                "INSERT INTO goals (id, title, category, horizon, status, created_at, updated_at) "
                "VALUES (41, '합성 목표', 'personal', 'short', 'active', '2026-12-01', '2026-12-01')"))
        command.upgrade(config, "head")
        with engine.begin() as connection:
            assert connection.execute(text("SELECT title FROM goals WHERE id = 41")).scalar_one() == "합성 목표"
            assert connection.execute(text("SELECT COUNT(*) FROM page_chunks")).scalar_one() == 0
            connection.execute(text(
                "INSERT INTO pages (id, position, title, kind, record_date, tags, goal_id, content, version, "
                "created_at, updated_at) VALUES (1, 0, '합성 일기', 'journal', '2026-12-19', '[]', 41, "
                "'{\"type\": \"doc\"}', 1, '2026-12-19', '2026-12-19')"))
            connection.execute(text(
                "INSERT INTO pages (id, position, title, kind, record_date, tags, content, version, created_at, "
                "updated_at) VALUES (2, 1, '같은 날 노트', 'note', '2026-12-19', '[]', '{}', 1, "
                "'2026-12-19', '2026-12-19')"))
        with engine.begin() as connection:
            # 0023: a page written without the new columns stays private, has no topics and is queued for indexing.
            row = connection.execute(text("SELECT sharing_enabled, categories::text, index_status, index_attempts "
                                          "FROM pages WHERE id = 1")).one()
            assert (row[0], row[1], row[2], row[3]) == (False, "[]", "pending", 0)
        with pytest.raises(IntegrityError):
            with engine.begin() as connection:
                connection.execute(text(
                    "INSERT INTO pages (position, title, kind, record_date, tags, content, version, created_at, "
                    "updated_at) VALUES (2, '중복 일기', 'journal', '2026-12-19', '[]', '{}', 1, "
                    "'2026-12-19', '2026-12-19')"))
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM goals WHERE id = 41"))
            assert connection.execute(text("SELECT goal_id FROM pages WHERE id = 1")).scalar_one() is None
            connection.execute(text(
                "INSERT INTO goals (id, title, category, horizon, status, created_at, updated_at) "
                "VALUES (42, '남는 목표', 'personal', 'short', 'active', '2026-12-01', '2026-12-01')"))
        command.downgrade(config, PREVIOUS)
        with engine.begin() as connection:
            tables = set(inspect(connection).get_table_names(schema=own_schema(connection)))
            assert not tables & set(PAGE_TABLES)
            assert connection.execute(text("SELECT title FROM goals WHERE id = 42")).scalar_one() == "남는 목표"
    finally:
        engine.dispose()


def test_migrated_page_tables_match_models(postgres_url):
    command.upgrade(alembic_config(postgres_url), "head")
    engine = create_engine(postgres_url)
    try:
        inspector = inspect(engine)
        for table in PAGE_TABLES:
            model = Base.metadata.tables[table]
            columns = {c["name"]: c for c in inspector.get_columns(table)}
            assert set(columns) == set(model.columns.keys()), table
            for column in model.columns:
                assert columns[column.name]["nullable"] == column.nullable, (table, column.name)
            assert {(tuple(fk["constrained_columns"]), fk["referred_table"], fk["options"].get("ondelete"))
                    for fk in inspector.get_foreign_keys(table)} == {
                ((fk.parent.name,), fk.column.table.name, fk.ondelete) for fk in model.foreign_keys}, table
            # A unique constraint also shows up as an index; compare it with the model's constraints instead.
            assert {i["name"] for i in inspector.get_indexes(table) if not i.get("duplicates_constraint")} == {
                i.name for i in model.indexes}, table
            assert {u["name"] for u in inspector.get_unique_constraints(table)} == {
                c.name for c in model.constraints if c.__class__.__name__ == "UniqueConstraint"}, table
        journal = next(i for i in inspector.get_indexes("pages") if i["name"] == "uq_pages_journal_date")
        assert journal["unique"] and "journal" in journal["dialect_options"]["postgresql_where"]
    finally:
        engine.dispose()


def test_blocks_links_revision_backfills_existing_bodies_and_tolerates_legacy_json(postgres_url):
    config = alembic_config(postgres_url)
    command.upgrade(config, "0021_pages")
    engine = create_engine(postgres_url)
    body = ('{"type": "doc", "content": [{"type": "paragraph", "attrs": {"id": "b-1"}, "content": ['
            '{"type": "text", "text": "합성 본문 "}, {"type": "recordMention", "attrs": '
            '{"table": "goals", "id": 7, "label": "목표"}}]}, {"type": "paragraph", "content": "broken"}]}')
    try:
        with engine.begin() as connection:
            malformed = ('{"type": "doc", "content": [{"type": "paragraph", "content": ['
                         '{"type": "text", "text": "깨진 언급 "}, {"type": "recordMention", "attrs": ["x"]}, '
                         '{"type": "recordMention", "attrs": "label"}, 7, {"type": "text", "text": 3}]}, '
                         '{"type": "recordMention", "attrs": [1]}, {"type": "image", "attrs": "x"}]}')
            for page_id, content in ((1, body), (2, "{}"), (3, '{"type": "doc"}'), (4, "[1, 2]"), (5, malformed)):
                connection.execute(text(
                    "INSERT INTO pages (id, position, title, kind, tags, content, version, created_at, updated_at) "
                    "VALUES (:id, :id, '합성', 'note', '[]', CAST(:content AS json), 1, '2026-12-19', '2026-12-19')"),
                    {"id": page_id, "content": content})
        command.upgrade(config, "head")
        with engine.begin() as connection:
            blocks = connection.execute(text("SELECT page_id, position, block_id, type, text FROM page_blocks")).all()
            assert [tuple(b) for b in blocks] == [(1, 0, "b-1", "paragraph", "합성 본문 목표"),
                                                  (5, 0, None, "paragraph", "깨진 언급")]
            links = connection.execute(text("SELECT page_id, target_table, target_id FROM page_links")).all()
            assert [tuple(link) for link in links] == [(1, "goals", 7)]
            assert connection.execute(text("SELECT count(*) FROM pages WHERE favorited_at IS NULL")).scalar_one() == 5
        command.downgrade(config, "0021_pages")
        with engine.begin() as connection:
            assert not {"page_blocks", "page_links"} & set(inspect(connection).get_table_names(schema=own_schema(connection)))
            assert connection.execute(text("SELECT count(*) FROM pages")).scalar_one() == 5
    finally:
        engine.dispose()
