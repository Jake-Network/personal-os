"""Serialises evidence purges with context assembly.

A purge that deletes captured evidence (and every snapshot that copied it) takes this lock exclusively; assembling a
context takes it shared until its transaction commits the snapshot. So a purge never misses a snapshot being saved from
what it deletes, and an assembly that starts during a purge reads only what is left afterwards.
"""
from sqlalchemy import text

# pg_advisory_xact_lock key ("EVID"); held until the transaction ends.
EVIDENCE_LOCK_KEY = 0x45564944


def hold_evidence_lock(session, *, exclusive: bool = False) -> None:
    """Take the evidence lock for the rest of the current transaction (PostgreSQL only)."""
    function = "pg_advisory_xact_lock" if exclusive else "pg_advisory_xact_lock_shared"
    session.execute(text(f"SELECT {function}(:key)"), {"key": EVIDENCE_LOCK_KEY})
