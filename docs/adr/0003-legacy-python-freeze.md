# ADR 0003: Freeze the Python service in `legacy-python/`

Status: accepted, 2026-12-23

## Decision

- Tag the last Python-only commit as `python-v1-ff40af7` (local tag; push it deliberately).
- On branch `node-saas`, `git mv` the Python tree into `legacy-python/` in a single commit so file history follows the moves: `app/`, `tests/`, `deployment/`, `requirements.txt`, `requirements-dev.txt`, `pytest.ini`, `.env.example`, `README.md`, `CONTRIBUTING.md`, `docs/`. `LICENSE` and `.gitignore` stay at the root.
- `legacy-python/` is read-only apart from fixes needed to keep the oracle running. It is the behavioural reference: `cd legacy-python && python -m pytest -q` reports 619 passed and the Node tests port its behaviour (parity checklist, plan 9.6).
- CI runs the Python tests in their own job until the cutover.
- `main` stays Python until plan Task 36. There is no production data, so there is no data migration.
- The two Meta fixtures under `legacy-python/tests/fixtures/meta/` are copied, not moved, when Node needs them.

## Consequences

The old Python docs now sit in `legacy-python/docs/`. The root `docs/` is for the Node side.
