"""Safe atomic Fernet ENCRYPTION_KEY rotation utility for Vritthi SQLite storage."""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys

from cryptography.fernet import Fernet, InvalidToken


def rotate_database_key(db_path: str, old_key: str, new_key: str) -> int:
    if not old_key or not new_key:
        raise ValueError("Both old_key and new_key are required.")
    old_fernet = Fernet(old_key.strip().encode("utf-8"))
    new_fernet = Fernet(new_key.strip().encode("utf-8"))

    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Database not found: {db_path}")

    connection = sqlite3.connect(db_path, timeout=10.0)
    connection.row_factory = sqlite3.Row
    updated = 0
    try:
        rows = connection.execute("SELECT id, api_key_enc FROM provider").fetchall()
        for row in rows:
            try:
                plaintext = old_fernet.decrypt(row["api_key_enc"])
            except InvalidToken as exc:
                raise InvalidToken("OLD_ENCRYPTION_KEY failed to decrypt stored credentials; aborted without changes.") from exc
            re_encrypted = new_fernet.encrypt(plaintext)
            connection.execute("UPDATE provider SET api_key_enc = ? WHERE id = ?", (re_encrypted, row["id"]))
            updated += 1
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Rotate Vritthi Fernet ENCRYPTION_KEY safely.")
    parser.add_argument("--db", default=os.environ.get("VRITTHI_DB", "/data/vritthi.db"))
    parser.add_argument("--old-key", default=os.environ.get("OLD_ENCRYPTION_KEY", ""))
    parser.add_argument("--new-key", default=os.environ.get("NEW_ENCRYPTION_KEY", ""))
    args = parser.parse_args()

    try:
        count = rotate_database_key(args.db, args.old_key, args.new_key)
    except Exception as exc:
        print(f"Key rotation failed: {exc}", file=sys.stderr)
        return 1

    print(f"Successfully re-encrypted {count} provider credential row(s) in {args.db}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
