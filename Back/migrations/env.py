"""EventFlow Alembic environment.

Two uses:
- bootstrap() (main.py) passes its connection in `config.attributes['connection']`;
- the command line (`alembic revision --autogenerate`, `alembic upgrade head`) connects to
  DATABASE_URL, like the API.
"""
from alembic import context

import main

config = context.config
target_metadata = main.Base.metadata


def run(connection):
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
        # SQLite (tests) cannot alter a column in place: Alembic recreates the table.
        render_as_batch=connection.dialect.name == 'sqlite',
    )
    with context.begin_transaction():
        context.run_migrations()


connection = config.attributes.get('connection')
if connection is not None:
    run(connection)
else:
    with main.engine.connect() as connection:
        run(connection)
