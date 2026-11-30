# {{title}}: API

The Django + Postgres backend. It implements the contract in the spec repo, which is the source of truth: https://github.com/{{owner}}/{{name}}-spec. The frontend is in https://github.com/{{owner}}/{{name}}-web.

## Run it locally

You need Python 3.12+ and Docker (for Postgres). Use a virtual environment.

```
docker compose up -d --wait
python -m venv .venv && . .venv/bin/activate     # Windows: .venv\Scripts\activate
python -m pip install -r requirements-dev.txt
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app
python manage.py migrate
python manage.py runserver 4000                  # http://localhost:4000
```

## Checks

```
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app_test
python -m pytest
python -m ruff check . && python -m ruff format --check . && python -m mypy .
```

`mvpb.json` declares the commands MVP Builder runs to measure each story.
