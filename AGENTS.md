# AGENTS.md

Concise engineering guide and non-regression contract for **Multimodal Document Intelligence (AskMyNotes Studio)**.

## Repository Overview

- **Canonical Web App (Express + EJS + Tailwind CSS v4):** `server.js`, `routes/`, `controllers/`, `services/`, `views/`, `public/`
- **FastAPI Backend (Python 3.11+, SQLAlchemy Async, PostgreSQL/pgvector):** `backend/app/` (`api/`, `core/`, `db/`, `ingestion/`, `models/`, `parsers/`, `schemas/`, `services/`, `storage/`)
- **Tests:** Node.js `node:test` suite in `tests/*.test.js`; Python `pytest` suite in `backend/tests/test_*.py`

---

## 1. Exact Build & Test Commands

### Node.js Test Suite

Runs `node --test tests/*.test.js` (from repository root):

```bash
npm test
```

### Python Pytest Suite

Configured in `backend/pyproject.toml` (`asyncio_mode = "auto"`, `testpaths = ["tests"]`). Run from `backend/`:

```powershell
# Windows (PowerShell)
cd backend
.\.venv\Scripts\pytest.exe -v
```

```bash
# macOS / Linux
cd backend
.venv/bin/pytest -v
```

> Note: Integration tests in `backend/tests/` connect to PostgreSQL on port `5433` (see `backend/.env`); ensure PostgreSQL (`pgvector`) is running before executing DB-backed tests. Unit-only tests (e.g., `tests/test_diagrams.py`) run without a live database.

### Tailwind CSS v4 Build

Compiles `./public/input.css` to `./public/output.css` using `@tailwindcss/cli` (`package.json`):

```bash
# Production minified build
npm run build:css

# Watch mode during development
npm run tailwind
```

(Underlying command: `npx @tailwindcss/cli -i ./public/input.css -o ./public/output.css --minify`)

---

## 2. Hard Non-Regression Rules

1. **Mermaid v10 Layout Measurement (`views/partials/header.ejs`)**
   - **NEVER** re-add CSS rules hiding `[id^="dmermaid"]` (e.g. `display: none !important`) in `views/partials/header.ejs`. Mermaid v10 creates off-screen `#dmermaid*` containers to measure SVG node/text dimensions; hiding them collapses rendered diagrams.
   - Keep `header.ejs` error suppression scoped strictly to actual error graphics (`svg[aria-roledescription="error"]`, `.mermaid-diagram-card svg.error-icon`, `.mermaid-syntax-error`).

2. **Mermaid Sanitization (`backend/app/services/diagrams.py`, `public/js/chat.js`, `public/js/research.js`)**
   - **NEVER** strip or mangle valid `-->` arrows (or `==>`, `-.->`, `---`) or turn them into malformed `- -->` connectors.
   - **NEVER** strip valid bracketed node labels (`A["..."]`, `A{"..."}`, `A(["..."])`, `A(("..."))`, `A("...")`) or valid brackets/braces/colons/Unicode inside labels (`_clean_label_content` / `sanitize_mermaid_source` / `sanitizeMermaidCode`).

3. **Null-Byte Sanitization Before PostgreSQL/asyncpg (`backend/app/core/sanitizer.py`)**
   - **ALWAYS** sanitize `0x00` (`\x00` / `\u0000`) null bytes recursively via `sanitize_null_bytes` and `sanitize_text` across strings, dicts, lists, and tuples before any PostgreSQL/`asyncpg` insertion to prevent `CharacterNotInRepertoireError` while preserving valid Unicode.

4. **SQLAlchemy Transaction Rollbacks (`backend/app/db/session.py`, `backend/app/ingestion/pipeline.py`)**
   - **ALWAYS** roll back failed SQLAlchemy `AsyncSession` transactions (and nested savepoints) in `except` blocks (`await session.rollback()`) to prevent `PendingRollbackError` on subsequent operations or session reuse.

5. **Grounded Research Studio & BibTeX Integrity (`backend/app/services/research.py`)**
   - **NEVER** fabricate authors, DOIs, publication venues, years, page numbers, publishers, citations, or empirical metrics in Research Studio analyses (`breakdown`, `methodology`, `critique`, `citations`) or BibTeX blocks.
   - Omit unavailable fields from BibTeX entries and explicitly list missing/unverified fields under Metadata Verification rather than inventing values.

6. **Raw Extracted Evidence Presentation (`public/js/visualComponents.js`, `public/js/research.js`, `backend/app/services/research.py`)**
   - Clean OCR/PDF extraction markers (`clean_extracted_text`) out of primary analysis prose and keep detailed supporting evidence, citation pills, raw Mermaid source, and visual excerpts accessible behind expandable/collapsible UI sections or inspector modals (`AskMyNotesVisuals`, `renderExplainableCitationBlock`, section toggles) rather than dumping raw extraction markers inline in primary prose.

---

## 3. Verification Reporting Rule

Always separate verification claims into two distinct sections in status updates and final reports:

- **Code & Automated Tests Verified:** Exact files inspected/changed and exact commands executed with observed pass/fail counts and scope (e.g., mocked vs. live DB).
- **Live Browser Behavior Verified:** Only UI/DOM/network behavior directly observed in a running browser session; if not tested in a live browser, explicitly state that live browser behavior was not verified.
