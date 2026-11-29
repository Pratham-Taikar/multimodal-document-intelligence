# AskMyNotes Studio — Local Setup & Running Guide

This document is the authoritative, verified engineering guide for setting up, configuring, running, testing, and troubleshooting the entire **AskMyNotes Studio — Multimodal Document Intelligence** platform on your local machine.

---

## 1. System Architecture & Port Allocation

AskMyNotes Studio is a hybrid multimodal learning platform composed of a canonical web interface, an asynchronous Python document intelligence microservice, and dedicated persistence layers.

| Service / Component | Default Port | Technology Stack | Role & Functionality |
| :--- | :--- | :--- | :--- |
| **Express Web App** *(Canonical UI)* | `3000` | Node.js, Express, EJS, Tailwind CSS | Primary user interface, auth session management, chat UI, Research Studio UI, visual modals, and API proxying. |
| **FastAPI Backend** | `8000` | Python 3.11+, FastAPI, Uvicorn, SQLAlchemy Async | Native & CPU OCR, multimodal visual extraction, evidence chunking, hybrid vector/lexical RAG, XAI citation provenance, and Research Studio. |
| **PostgreSQL 16/18** | `5433` | PostgreSQL, pgvector, Alembic | Relational persistence for subjects, documents, versions, evidence chunks, visual figure assets, assessments, and research analyses. |
| **MongoDB** | `27017` | MongoDB Community / Atlas, Mongoose | Legacy persistence and session store compatibility. |
| **Vite React Frontend** *(Optional / Target)* | `5173` | React 18, TypeScript, Tailwind CSS, Vite | Target single-page application scaffolding for modern component migration. |

---

## 2. Prerequisites

Ensure the following runtimes and tools are installed:

- **Node.js**: v18.0.0 or higher (`node -v`, `npm -v`)
- **Python**: v3.11, v3.12, or v3.13 (`python --version`)
- **PostgreSQL**: Version 16 or 18 (`postgres --version`, `pg_ctl --version`)
- **MongoDB**: Version 6.0+ Community Server (`mongod --version`)
- **Git**: (`git --version`)
- **Optional Local LLM**: [Ollama](https://ollama.com/) (recommended model: `llama3.2:1b`)

---

## 3. Environment Configuration

The application uses two environment configuration files:
1. Root `.env` — for the Express web server and legacy bridges.
2. `backend/.env` — for the FastAPI backend and SQLAlchemy persistence engine.

> [!IMPORTANT]
> Never commit real API keys or credentials to Git. Use the provided safe examples below as your baseline.

### Root `.env` (Express Application)
Create `.env` in the repository root:
```env
# Server Port
PORT=3000

# MongoDB Connection
MONGODB_URI=mongodb://localhost:27017/askmynotes

# Express Session Security
SESSION_SECRET=your_super_secret_session_key_change_in_production

# FastAPI Microservice URL
FASTAPI_BACKEND_URL=http://localhost:8000

# AI Cascade Configuration (Node.js fallback layer)
AI_PROVIDER_ORDER=gemini,groq,openrouter,ollama
GEMINI_API_KEY=your_gemini_api_key_here
GROQ_API_KEY=your_groq_api_key_here
OPENROUTER_API_KEY=your_openrouter_api_key_here
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.2:1b
```

### `backend/.env` (FastAPI Microservice)
Create `backend/.env`:
```env
# Application Environment
ENVIRONMENT=development
LOG_LEVEL=INFO
DEBUG=true

# Host & Ports
APP_HOST=0.0.0.0
APP_PORT=8000

# PostgreSQL Configuration (Port 5433)
POSTGRES_USER=mdi_user
POSTGRES_PASSWORD=mdi_password_local_dev
POSTGRES_DB=mdi_db
POSTGRES_HOST=localhost
POSTGRES_PORT=5433
DATABASE_URL=postgresql+asyncpg://mdi_user:mdi_password_local_dev@localhost:5433/mdi_db

# Local Storage Root
STORAGE_LOCAL_ROOT=./storage_data

# AI Provider Keys (for Python microservice cascade)
GEMINI_API_KEY=your_gemini_api_key_here
GROQ_API_KEY=your_groq_api_key_here
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.2:1b
```

---

## 4. Step-by-Step Installation & Database Setup

Follow these steps in exact order to prepare the environment.

### Step 4.1: Start PostgreSQL (Port 5433)

If you are using the repository's local cluster directory `.postgres_data`:

**Windows (PowerShell):**
```powershell
& "C:\Program Files\PostgreSQL\18\bin\postgres.exe" -D "e:\multimodal-document-intelligence\.postgres_data" -p 5433
```
*(Or start via `pg_ctl`:)*
```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe" -D "e:\multimodal-document-intelligence\.postgres_data" -o "-p 5433" start
```

**macOS / Linux:**
```bash
pg_ctl -D .postgres_data -o "-p 5433" start
```

### Step 4.2: Start MongoDB (Port 27017)

Ensure MongoDB service is running locally:
```powershell
net start MongoDB
# Or run standalone daemon:
mongod --port 27017 --dbpath "C:\data\db"
```

### Step 4.3: Setup Python Virtual Environment & Run Alembic Migrations

Navigate to the `backend` directory, install packages, and migrate the relational schema:

```powershell
cd backend

# Create virtual environment (if not already created)
python -m venv .venv

# Activate virtual environment
# Windows:
.\.venv\Scripts\Activate.ps1
# Linux/macOS:
# source .venv/bin/activate

# Install dependencies
pip install -e .

# Run database migrations to head
alembic upgrade head

# Verify current revision
alembic current
```
*(Expected output: `f2c84ce3df52 (head)`)*

---

## 5. Starting the Applications

To run the complete platform, start the services in separate terminal windows:

### Terminal 1: FastAPI Backend (`http://localhost:8000`)
```powershell
cd backend
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
- Interactive Swagger API Docs: [http://localhost:8000/docs](http://localhost:8000/docs)
- Health Check: [http://localhost:8000/health](http://localhost:8000/health)

### Terminal 2: Express Web App (`http://localhost:3000`)
From the project root:
```powershell
# Install Node dependencies
npm install

# Start Express server
npm start
```
- Web Application: [http://localhost:3000](http://localhost:3000)
- Global Research Studio: [http://localhost:3000/research](http://localhost:3000/research)

### Terminal 3 (Optional): Vite React Frontend (`http://localhost:5173`)
If developing React single-page components:
```powershell
cd frontend
npm install
npm run dev
```

---

## 6. Running the Test Suites

Execute the following commands to verify that every component is healthy:

### 1. Backend Pytest Suite (Python)
Runs 43 comprehensive tests covering endpoints, hybrid retrieval, OCR, diagrams, XAI provenance, and persistence:
```powershell
cd backend
.\.venv\Scripts\pytest.exe -v
```

### 2. Express & Integration Node Test Suite (JavaScript)
Runs 55 unit and bridge tests covering AI cascades, auth security, Mermaid sanitization, XAI citation rendering, and Research Studio:
```powershell
npm test
```

### 3. Frontend React Suite (TypeScript / Vitest)
```powershell
cd frontend
npm run typecheck
npm test
npm run build
```

---

## 7. Troubleshooting & FAQs

### Q1: `ConnectionRefusedError: [WinError 1225]` when connecting to PostgreSQL
**Cause:** PostgreSQL is not listening on port 5433 or the service was not started.  
**Resolution:**
1. Check if port 5433 is in use:
   ```powershell
   Get-NetTCPConnection -LocalPort 5433 -ErrorAction SilentlyContinue
   ```
2. Start PostgreSQL pointing to `.postgres_data`:
   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\postgres.exe" -D "e:\multimodal-document-intelligence\.postgres_data" -p 5433
   ```

### Q2: Port 3000 or 8000 is already in use
**Cause:** A previous Node or Python process is still holding the port.  
**Resolution (Windows PowerShell):**
```powershell
# Find process using port 3000 or 8000
Get-NetTCPConnection -LocalPort 3000, 8000 | Select-Object LocalPort, OwningProcess, State

# Terminate process by PID (e.g., PID 12345)
Stop-Process -Id 12345 -Force
```

### Q3: Mermaid diagram displays a parse error
**Cause:** LLMs occasionally output single quotes inside brackets (`['...']`) or markdown headings before the directive line.  
**Resolution:**
The system now features automated dual-layer deterministic sanitization in both Python (`backend/app/services/diagrams.py`) and JavaScript (`public/js/chat.js`). If you encounter custom code that fails, click **Source** on the diagram card to inspect the raw Mermaid syntax.

### Q4: Research Studio displays "Paper processing in progress"
**Cause:** Heavy scanned PDFs or multi-page documents undergo native layout analysis and OCR extraction.  
**Resolution:** The Research Studio interface polls the backend every 2.5 seconds. Once the status badge updates to `completed`, all 4 analysis modes (Breakdown, Methodology, Peer Critique, BibTeX) are instantly available.

---

## 8. Graceful Shutdown

To cleanly shut down all services without leaving orphaned locks or database recovery states:

1. Press `Ctrl + C` in the Uvicorn terminal (Terminal 1).
2. Press `Ctrl + C` in the Express terminal (Terminal 2).
3. If PostgreSQL was started via `pg_ctl`, stop it cleanly:
   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe" -D "e:\multimodal-document-intelligence\.postgres_data" stop -m fast
   ```
4. If MongoDB was run standalone, press `Ctrl + C` in its terminal or run `net stop MongoDB`.

