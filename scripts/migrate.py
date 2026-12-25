"""Apply db/migrations/*.sql to the Neon Postgres database, in order, each once.

    python3 scripts/migrate.py            # DATABASE_URL_UNPOOLED from the environment or .env.local
    python3 scripts/migrate.py --status   # list applied / pending migrations

Migrations run over the direct (non-pooled) connection: PgBouncer's
transaction pooling breaks session state and DDL tools. Each file runs in its
own transaction together with its row in schema_migrations, so a failing
migration leaves nothing half-applied. Test on a branch first:
    neon branches create --name migrate-test   # then point DATABASE_URL_UNPOOLED at it
"""
import argparse
import os
import sys

import psycopg

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MIGRATIONS = os.path.join(ROOT, "db", "migrations")


def load_env_local():
    """KEY=value lines from .env.local (written by `neon link` / `neon env pull`)."""
    path = os.path.join(ROOT, ".env.local")
    if not os.path.exists(path):
        return
    for line in open(path):
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def direct_url():
    load_env_local()
    url = os.environ.get("DATABASE_URL_UNPOOLED") or os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("No DATABASE_URL_UNPOOLED / DATABASE_URL (run `neon env pull` or set it).")
    if "-pooler" in url:
        sys.exit("That's the pooled connection string; migrations need the direct one (no '-pooler' in the host).")
    return url


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--status", action="store_true")
    args = ap.parse_args()
    files = sorted(f for f in os.listdir(MIGRATIONS) if f.endswith(".sql"))
    with psycopg.connect(direct_url()) as conn:
        conn.execute("create table if not exists schema_migrations "
                     "(version text primary key, applied_at timestamptz not null default now())")
        conn.commit()
        done = {r[0] for r in conn.execute("select version from schema_migrations")}
        if args.status:
            for f in files:
                print(f"{'applied' if f in done else 'pending':8} {f}")
            return
        todo = [f for f in files if f not in done]
        if not todo:
            print("Database is up to date.")
        for f in todo:
            sql = open(os.path.join(MIGRATIONS, f)).read()
            with conn.transaction():
                conn.execute(sql)
                conn.execute("insert into schema_migrations (version) values (%s)", (f,))
            print(f"applied {f}")


if __name__ == "__main__":
    main()
