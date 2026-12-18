"""0021_pages adds four tables without touching existing rows and matches the ORM models."""
from alembic import command
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

import pytest

from app.modules.database.migration_manager import alembic_config
from app.modules.database.model import Base

PAGE_TABLES = ("pages", "page_revisions", "page_attachments", "page_write_receipts")
PREVIOUS = "0020_cashflow_rules_recurring"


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
            connection.execute(text(
                "INSERT INTO pages (id, position, title, kind, record_date, tags, goal_id, content, version, "
                "created_at, updated_at) VALUES (1, 0, '합성 일기', 'journal', '2026-12-19', '[]', 41, "
                "'{\"type\": \"doc\"}', 1, '2026-12-19', '2026-12-19')"))
            connection.execute(text(
                "INSERT INTO pages (id, position, title, kind, record_date, tags, content, version, created_at, "
                "updated_at) VALUES (2, 1, '같은 날 노트', 'note', '2026-12-19', '[]', '{}', 1, "
                "'2026-12-19', '2026-12-19')"))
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
            tables = set(inspect(connection).get_table_names())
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
            assert {i["name"] for i in inspector.get_indexes(table)} == {i.name for i in model.indexes}, table
        journal = next(i for i in inspector.get_indexes("pages") if i["name"] == "uq_pages_journal_date")
        assert journal["unique"] and "journal" in journal["dialect_options"]["postgresql_where"]
    finally:
        engine.dispose()
