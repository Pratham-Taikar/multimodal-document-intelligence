# Multimodal Document Intelligence (AskMyNotes Studio)

An AI-powered academic and multimodal document intelligence platform designed to ingest complex documents (PDF, DOCX, PPTX, TXT), extract structured evidence, and provide high-fidelity answers and learning synthesis with verifiable citations.

---

## 🚀 Key Features

### 1. Multi-Tier Cascading AI Engine
- **Google Gemini (Multi-Key Auto-Rotation)**: High-intelligence reasoning with seamless failover across comma-separated API keys when rate limits (`429`) occur.
- **Groq Cloud API (Free & Blazing Fast)**: Ultra-fast ~500 tokens/sec LPU inference (`llama-3.1-8b-instant`) that automatically takes over if Gemini is exhausted.
- **Ollama Offline Mode (Optimized for Low-End PC & CPU)**: Zero rate limits, offline safety net running lightweight `llama3.2:1b` (runs smoothly on CPU with ~1.3GB RAM).
- **OpenRouter Cloud**: Additional free model cascade (`google/gemini-2.0-flash-exp:free`, `meta-llama/llama-3.3-70b-instruct:free`).

### 2. Strict Grounded RAG & Visual Citation Coordinate Inspector
- Grounded answers with cosine similarity confidence scoring (`High`, `Medium`, `Low`).
- **Interactive Citation & Coordinate Inspector**: Click any citation pill `[file.pdf #1]` to inspect exact document page numbers, visual bounding box coordinates `[ymin, xmin, ymax, xmax]`, and highlighted grounded excerpts.
- Automatic diagram extraction, grounding citations, and disclaimer filtering.

### 3. Multimodal Diagram Analysis & Interactive Flowchart Synthesis
- **Image & Diagram Ingestion**: Direct upload of `.png`, `.jpg`, `.jpeg`, and `.webp` visual documents and diagram slides.
- **Vision AI Ingestion**: Automatic extraction of diagram labels, components, workflows, and empirical charts using Vision AI.
- **Interactive Mermaid Flowcharts**: Generate visual SVG flowcharts, architecture pipelines, and sequence diagrams directly in chat, summaries, and research breakdowns with a 1-click quick action.

### 4. Academic Study Wisdom & Motivational Quotes Hub
- **Daily Intellectual Quotes**: Curated wisdom from iconic thinkers (Richard Feynman, Albert Einstein, Marie Curie, Confucius, Carl Sagan, Leonardo da Vinci).
- **Interactive Motivation Cycler**: 1-click inspirational quote rotation with discipline and focus tags.
- **High-Yield Study Principles**: Embedded active recall strategies and the Feynman technique.

### 5. Dedicated Research Paper Studio (`🔬 Research Studio`)
- Dedicated, isolated research paper upload separate from standard notes.
- **Comprehensive Paper Breakdown**: Core hypothesis, methodology summary, mathematical formulas, and empirical findings.
- **Architecture & Methodology Deep-Dive**: Step-by-step algorithms, loss functions, and dataset splits.
- **Critical Peer-Review Critique**: Identification of limitations, unaddressed edge cases, and future work.
- **Citation Exporter**: Instant BibTeX, IEEE, and APA academic citation generator.

### 6. Learning Studio Drills
- **Executive Summarizer**: Short, medium, or detailed revision notes.
- **Interactive 3D Flashcards**: 3D flip animation (`Spacebar`, arrow navigation) with front/back concepts and source citations.
- **MCQ Practice Arena**: Validated 5-question multiple choice quizzes with explanations and score celebration.
- **Short Answer Drills**: Conceptual exam questions with collapsible model answers.

---

## 💻 Recommended Local Models for Low-End PC (Ollama)

If you are offline or prefer local execution on a consumer laptop without a dedicated GPU:

| Model | Command | RAM Footprint | Best For |
| :--- | :--- | :--- | :--- |
| **Llama 3.2 (1B)** *(Recommended)* | `ollama run llama3.2:1b` | ~1.3 GB | **Fastest on CPU**, minimal memory usage, zero PC freeze. |
| **Qwen 2.5 (1.5B)** | `ollama run qwen2.5:1.5b` | ~1.8 GB | Great reasoning & multilingual speed on low RAM. |
| **Llama 3.2 (3B)** | `ollama run llama3.2` | ~2.5 GB | Good balance if you have 8GB+ RAM. |

---

## 🛠️ Quick Setup & Running Locally

> [!TIP]
> **Complete End-to-End Setup Guide**: For full architectural details, PostgreSQL migrations (Port 5433), FastAPI backend startup (Port 8000), troubleshooting commands, and production notes, see [**docs/LOCAL_SETUP_AND_RUN.md**](docs/LOCAL_SETUP_AND_RUN.md).

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Python](https://www.python.org/) (v3.11+ for FastAPI backend)
- [PostgreSQL](https://www.postgresql.org/) (Port 5433 with pgvector)
- [MongoDB](https://www.mongodb.com/) (Local on Port 27017 or Atlas)
- Optional free keys: [Groq](https://console.groq.com/keys) or [Gemini](https://aistudio.google.com/app/apikey)
- Optional: [Ollama](https://ollama.com/) for 100% offline fallback

### 2. Full-Stack Startup Order

| Step | Component | Port | Command |
| :--- | :--- | :--- | :--- |
| **1. Database** | PostgreSQL | `5433` | `postgres -D .postgres_data -p 5433` |
| **2. Database** | MongoDB | `27017` | `net start MongoDB` or `mongod --port 27017` |
| **3. Backend** | FastAPI Microservice | `8000` | `cd backend; uvicorn app.main:app --port 8000 --reload` |
| **4. Web App** | Express (Canonical UI) | `3000` | `npm start` |

### 3. Verify Test Suites
```bash
# Node.js Express & Integration Suite (55 tests)
npm test

# Python FastAPI & RAG Suite (43 tests)
cd backend && .venv/bin/pytest -v
```

Open **`http://localhost:3000`** in your browser to access AskMyNotes Studio. For the Global Research Studio, visit **`http://localhost:3000/research`**.
