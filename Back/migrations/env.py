"""Environnement Alembic d'EventFlow.

Deux usages :
- bootstrap() (main.py) passe sa connexion dans `config.attributes['connection']` ;
- la ligne de commande (`alembic revision --autogenerate`, `alembic upgrade head`) se connecte à
  DATABASE_URL, comme l'API.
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
        # SQLite (tests) ne sait pas modifier une colonne en place : Alembic recrée la table.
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
