# BrieflyAI

**Unified AI productivity assistant grounded in your live workspace data.**

BrieflyAI connects Gmail, Google Calendar, Google Drive, GitHub, Discord, and Telegram in a single Next.js dashboard and answers natural-language questions using a **Retrieval-Augmented Generation (RAG)** pipeline backed by Neon PostgreSQL and Groq inference. Every answer is grounded in synchronized platform data with clickable source cards, distributed Upstash Redis rate limiting, and concurrent `Promise.allSettled()` ingestion.

![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-38bdf8?logo=tailwindcss&logoColor=white)
![Clerk](https://img.shields.io/badge/Auth-Clerk-6c47ff?logo=clerk&logoColor=white)
![Neon](https://img.shields.io/badge/Database-Neon%20PostgreSQL-00e599?logo=postgresql&logoColor=black)
![Upstash](https://img.shields.io/badge/Rate%20Limit-Upstash%20Redis-00e9a3?logo=redis&logoColor=black)
![Groq](https://img.shields.io/badge/LLM-Groq-f55036?logo=groq&logoColor=white)
![Vitest](https://img.shields.io/badge/Tests-Vitest-6e9f18?logo=vitest&logoColor=white)

**Live Demo:** [briefly-ai-tau.vercel.app](https://briefly-ai-tau.vercel.app/) | **Repository:** [github.com/divysaxena24/BrieflyAI](https://github.com/divysaxena24/BrieflyAI)

---

## Table of Contents

- [Project Overview](#project-overview)
- [Screenshots & Demo](#screenshots--demo)
- [Key Features](#key-features)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [How It Works](#how-it-works)
- [Technical Implementation Highlights](#technical-implementation-highlights)
- [Project Structure](#project-structure)
- [Installation & Local Setup](#installation--local-setup)
- [Environment Variables](#environment-variables)
- [Testing](#testing)
- [Limitations & Future Improvements](#limitations--future-improvements)
- [Contributing](#contributing)
- [License](#license)

---

## Project Overview

Knowledge workers constantly switch between email, calendars, cloud drives, code repositories, and messaging apps to answer simple questions like *"What important emails need a reply?"*, *"What is on my schedule this week?"*, or *"Which repositories have open issues?"*

**BrieflyAI** solves this fragmentation by:

- Connecting six everyday platforms via standard OAuth 2.0 (Google, GitHub, Discord) and per-user bot tokens (Telegram).
- Indexing normalized records per user and platform into a Neon PostgreSQL `rag_documents` table.
- Answering scoped or cross-platform questions through a grounded RAG pipeline powered by Groq, returning structured cards (headings, bullets, responsive tables) and clickable source links.
- Protecting LLM and third-party API quotas with distributed Upstash Redis sliding-window rate limiting and resilient `Promise.allSettled()` concurrency.

---

## Screenshots & Demo

- **Live Demo:** [https://briefly-ai-tau.vercel.app/](https://briefly-ai-tau.vercel.app/)

| View | Preview |
| --- | --- |
| Dashboard | <img width="720" alt="BrieflyAI screenshot 1" src="https://github.com/user-attachments/assets/7e6a70de-4004-437f-9348-effdd63c5aee" /> |
| Integrations | <img width="720" alt="BrieflyAI screenshot 2" src="https://github.com/user-attachments/assets/57ef178f-5bdd-4973-85db-6897b6d98e03" /> |
| AI Assistant | <img width="720" alt="BrieflyAI screenshot 3" src="https://github.com/user-attachments/assets/9384eb00-68f6-496b-b2d1-0a749d58a8e8" /> |
| G-mail - Integration | <img width="720" alt="BrieflyAI screenshot 4" src="https://github.com/user-attachments/assets/17429bb5-c609-42ff-a611-f914be4be91b" /> |

> To add local screenshots (for example, updated RAG table output or Clerk sign-in screens), place PNG/JPG files inside `docs/screenshots/` and replace or append Markdown links above.

---

## Key Features

### Platform Integrations

| Platform | Status | Auth Method | Capabilities Implemented | Known Scope / API Limits |
| --- | --- | --- | --- | --- |
| **Gmail** | Implemented | Google OAuth 2.0 | Inbox listing, search, unread & important filtering (`UNREAD`/`IMPORTANT`), thread lookup, clickable mail links | Read-only (`gmail.readonly`) |
| **Google Calendar** | Implemented | Google OAuth 2.0 | Event listing, date-window queries (`today`, `tomorrow`, next 7/30 days), formatted date/time titles, clickable `htmlLink` sources | Read-only (`calendar.readonly`) |
| **Google Drive** | Implemented | Google OAuth 2.0 | Indexes up to 50 recent non-folder files with human-readable sizes, live Drive filename search fallback, clickable `webViewLink` sources | Metadata only (`drive.metadata.readonly`); no full file content reading |
| **GitHub** | Implemented | GitHub OAuth 2.0 | Lists recently updated repos, fetches open issues concurrently from up to 5 non-fork repos, clickable repo/issue links | Classic OAuth App uses `repo`, `read:user`, `user:email` scopes |
| **Discord** | Partially implemented | Discord OAuth 2.0 | Lists and summarizes user guilds (member counts, ownership, features) with clickable server links | Reading channels/messages requires a Discord Bot; returns an explicit `Discord Bot Required` notice |
| **Telegram** | Implemented | Per-user Bot Token | Lists accessible chats, indexes newest 20 messages per chat (sorted newest-first), live message search fallback, public `t.me` links | Bot can only access chats it was added to and received updates from via `/getUpdates` |

### Core Platform Capabilities

- **RAG-based AI Assistant (`/dashboard/ai-chat`):** Select **All Platforms** or any single platform to scope retrieval. Automatically syncs missing or stale context (older than 5 minutes) with in-flight deduplication and provides a manual **Sync All** trigger.
- **Structured Response Rendering:** Custom dependency-free markdown parser (`components/ai/markdown.ts`) turns headings, lists, quotes, and pipe tables into styled UI components, strips model bracket artifacts, and normalizes em dashes to `-`.
- **Fallback Tool Orchestrator (`mode: "tool"`):** Retains the existing 20-tool planner -> executor -> Groq summarizer pipeline (`lib/ai/orchestrator.ts`) alongside the default RAG flow.
- **Authentication & User Sync:** Clerk (`@clerk/nextjs`) handles sign-in, sign-up, and session middleware (`proxy.ts`). Protected pages redirect unauthenticated users to `/sign-in`; API helpers automatically provision or link `public.users` rows in Neon Postgres.
- **Distributed Redis Rate Limiting:** Atomic sliding-window limits via Upstash Redis (`@upstash/redis` + `@upstash/ratelimit`) with HTTP `429`, `Retry-After`, and `X-RateLimit-*` headers plus a live countdown cooldown in the chat UI.
- **Concurrent Request Handling:** Bounded `Promise.allSettled()` execution via `lib/utils/concurrency.ts` across multi-platform RAG sync, Gmail message metadata fetches, GitHub issue fetches, and Telegram chat ingestion/search.

---

## Tech Stack

| Category | Technology | Role |
| --- | --- | --- |
| **Frontend** | Next.js 16 (App Router, standalone output), React 19, TypeScript 5, Tailwind CSS 4, Framer Motion, Lucide React, Hugeicons | UI, routing, Server Components, animations, icons |
| **Backend** | Next.js Route Handlers (`app/api/*`), Zod 3 | REST API layer, input validation, standardized error mapping |
| **Authentication** | Clerk (`@clerk/nextjs`) + OAuth 2.0 (Google, GitHub, Discord) + Telegram Bot API | App auth & third-party integration authorization |
| **AI / LLM** | Groq REST API (`openai/gpt-oss-120b` default; fallbacks `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`) | Grounded RAG response generation and tool planning |
| **Database** | Neon PostgreSQL + Drizzle ORM (`drizzle-orm`, `postgres-js`) | Primary relational store (`users`, `integrations`, `oauth_tokens`, `activity_logs`, `user_preferences`, `briefings`, `notifications`, `rag_documents`) |
| **Vector / Retrieval Store** | Neon PostgreSQL `rag_documents` table (lexical + metadata + recency ranking) | Per-user indexed RAG document chunks (no separate vector DB or `pgvector` extension yet) |
| **Caching / Rate Limiting** | Upstash Redis (`@upstash/redis`, `@upstash/ratelimit`) + in-memory Google TTL cache | Distributed atomic rate limiting and short-lived label/folder metadata caching |
| **Integrations** | Google APIs (Gmail, Calendar, Drive), GitHub REST API, Discord API, Telegram Bot API | Live workspace data ingestion |
| **Testing & Quality** | Vitest 1, ESLint 9, TypeScript (`tsc --noEmit`) | Unit, adapter, integration, and renderer test suites |
| **Deployment & DevOps** | Vercel, Docker (multi-stage standalone image), Docker Compose, GitHub Actions CI | Hosting, containerization, automated verification |

> Note: `@supabase/ssr` and `@supabase/supabase-js` still appear in `package.json` as unused legacy dependencies from an earlier migration to Clerk + Neon and are not imported in application source code.

---

## System Architecture

```mermaid
flowchart TD
    User["User Browser"] --> NextUI["Next.js 16 App Router UI<br/>(Dashboard, AI Chat, Integrations, Settings)"]
    NextUI --> Proxy["Clerk Middleware (proxy.ts)"]
    Proxy --> API["API Route Handlers (/api/*)"]

    API --> RL["Upstash Redis Rate Limiter<br/>(lib/rate-limit.ts)"]
    RL -- "Allowed" --> Auth["Clerk Auth Helper<br/>(lib/auth.ts)"]
    RL -- "Exceeded" --> R429["HTTP 429 + Retry-After"]

    Auth --> DB[("Neon PostgreSQL<br/>(Drizzle ORM)")]
    API --> RAG["RAG Engine<br/>(lib/ai/rag.ts)"]
    API --> Orch["Tool Orchestrator<br/>(lib/ai/orchestrator.ts)"]

    RAG --> Sync["Concurrent Sync (Promise.allSettled)<br/>lib/utils/concurrency.ts"]
    Sync --> Gmail["GmailService"]
    Sync --> Cal["CalendarService"]
    Sync --> Drive["DriveService"]
    Sync --> GH["GitHubService"]
    Sync --> Discord["DiscordService"]
    Sync --> TG["TelegramService"]

    Gmail & Cal & Drive & GH & Discord & TG --> Tokens["Token Managers & HTTP Layer<br/>(safeFetch, retry, refresh)"]
    Tokens --> DB
    Tokens --> ExtAPIs["External Provider APIs"]

    RAG -->|"Upsert & Retrieve"| RagTbl[("rag_documents Table<br/>(Metadata, Labels, Recency)")]
    RagTbl --> Sanitize["sanitizeForLLM()"]
    Sanitize --> Groq["Groq Inference API<br/>(openai/gpt-oss-120b + fallbacks)"]
    Orch --> Groq
    Groq --> Renderer["Structured ResponseRenderer<br/>(Tables, Lists, Source Cards)"]
    Renderer --> NextUI
```

---

## How It Works

1. **Authentication:** `proxy.ts` runs `clerkMiddleware()` on app pages and `/api/*`. Protected dashboard routes call `requireUser()` in `app/dashboard/layout.tsx`, redirecting unauthenticated visitors to `/sign-in`. Both `<SignIn />` and `<SignUp />` force redirect to `/dashboard`. First-time users are automatically provisioned (or email-linked) in `public.users`.
2. **OAuth Connection & Token Handling:**
   - Google (Gmail, Calendar, Drive), GitHub, and Discord use state-cookie-validated OAuth 2.0 flows under `/api/integrations/*-{connect,callback,disconnect}` with canonical redirect URI resolution (`lib/services/integrations/redirectUri.ts`) and relative `next`-path validation.
   - Telegram connects via `POST /api/integrations/telegram-connect`, validating the bot token with `/getMe`.
   - Tokens are stored server-side in `oauth_tokens`, never exposed to client responses, and refreshed by provider-specific token managers.
3. **Platform Data Synchronization:**
   - Initial best-effort sync runs after OAuth callbacks complete (`google-callback`, `github-callback`, `discord-callback`).
   - Users can trigger **Sync All** (`POST /api/rag/sync`) at any time.
   - `answerWithRAG()` checks `max(synced_at)` per user/platform and automatically re-syncs if context is missing or older than 5 minutes, deduplicating concurrent requests via an in-flight map.
4. **Indexing & Retrieval:**
   - Each platform normalizes items into `rag_documents` rows keyed uniquely by `(user_id, platform, external_id)`.
   - Queries are tokenized with expanded stop-word removal and singular normalization (`resumes` -> `resume`, `pdfs` -> `pdf`).
   - Structured pre-filters apply Gmail `UNREAD`/`IMPORTANT` labels and Calendar date windows (`today`, `tomorrow`, next 7/30 days).
   - Drive and Telegram fall back to live provider search when a specific query term is absent from the recent cache.
5. **RAG Response Generation:**
   - Retrieved documents are sanitized (`sanitizeForLLM`) to drop secret-like keys and truncate long values before sending to Groq.
   - Groq responds using a strict system prompt (clean `##` headings, concise bullets or markdown tables, no bracket citations, no emojis, normal dashes `-`).
   - `ResponseRenderer` parses the output into typed React components alongside clickable source cards.

---

## Technical Implementation Highlights

### OAuth 2.0, Token Refresh & Safe Redirects
- Shared `resolveOAuthRedirectUri()` trims values, strips trailing slashes, and resolves `*_REDIRECT_URI` -> `VERCEL_PROJECT_PRODUCTION_URL` -> `VERCEL_URL` -> production/local defaults so authorization and token-exchange URLs never drift.
- `getSafeNextPath()` blocks absolute URLs, protocol-relative URLs (`//...`), and backslashes to prevent open redirects.
- Discord token manager deduplicates concurrent refresh requests for rotating refresh tokens.

### Distributed Redis Rate Limiting (`lib/redis.ts`, `lib/rate-limit.ts`)
Uses atomic sliding-window counters per `(operation, identifier)` (`user:<clerkUserId>` or `ip:<clientIp>`), ensuring independent limits across multiple serverless or container instances.

| Operation | Limit | Failure Policy | Protected Endpoints |
| --- | --- | --- | --- |
| `ai` | 30 req / min | **Fail-closed** (`503`) | `POST /api/ai` |
| `rag` | 30 req / min | **Fail-closed** (`503`) | `GET/POST /api/rag/sync` |
| `gmail` | 20 req / min | Fail-open | `GET /api/gmail` |
| `calendar` | 20 req / min | Fail-open | `GET /api/calendar` |
| `drive` | 20 req / min | Fail-open | `GET /api/drive` |
| `github` | 20 req / min | Fail-open | `GET /api/github`, `/repos`, `/repos/search`, `/repos/[owner]/[repo]` |
| `general` | 60 req / min | Fail-open | `GET /api/integrations`, `GET /api/activity`, `GET/PATCH /api/settings` |

Why split failure policies? Protecting `ai` and `rag` as **fail-closed** prevents runaway Groq billing/abuse during Redis outages, while keeping read-heavy integration/settings routes **fail-open** preserves availability. The chat UI reads `Retry-After`, shows a live countdown banner, and temporarily disables sending.

### `Promise.allSettled()`, Bounded Concurrency & Partial-Failure Handling
- Shared helper `lib/utils/concurrency.ts` exposes `createConcurrencyLimiter()` and `settleTasks()`.
- **Multi-platform RAG sync:** runs all 6 platforms concurrently (`concurrency: 6`). One disconnected or rate-limited platform never blocks the other five. `POST /api/rag/sync` returns `200` with partial results when at least one platform succeeds, and `502` only when every attempted connected platform fails.
- **Gmail (`listMessages` / `searchMessages`):** switched from `Promise.all` to `Promise.allSettled` (bounded to concurrency `5`) so a single deleted or failing message does not abort the entire inbox response.
- **GitHub issues & Telegram chats:** issue fetches run concurrently (`concurrency: 5`); Telegram chat ingestion (`concurrency: 4`) and search run concurrently across chats instead of sequentially.

### API Error Handling & Model Resilience
- `withHandler()` (`lib/api/handler.ts`) centralizes request logging, standardized `{ success, message, data | errors }` envelopes, `AppError` status mapping, and `429` headers.
- `GroqService` (`lib/ai/groq.ts`) defaults to `openai/gpt-oss-120b` and automatically retries `404` / `model_not_found` against `GROQ_FALLBACK_MODEL`, `qwen/qwen3.8-27b`, and `openai/gpt-oss-20b`.
- `lib/db/index.ts` and `lib/redis.ts` track connection signatures on `globalThis` so dev-mode `.env.local` reloads cleanly recreate stale pools.

---

## Project Structure

```text
briefly/
├── app/
│   ├── (auth)/
│   │   ├── sign-in/[[...sign-in]]/   # Clerk sign-in route (redirects to /dashboard)
│   │   └── sign-up/[[...sign-up]]/   # Clerk sign-up route (redirects to /dashboard)
│   ├── api/
│   │   ├── ai/                       # RAG / tool AI chat endpoint (rate-limited)
│   │   ├── rag/sync/                 # RAG stats & concurrent multi-platform sync
│   │   ├── integrations/             # Listing + Google/GitHub/Discord/Telegram connect & disconnect
│   │   ├── gmail/, calendar/, drive/ # Platform REST endpoints
│   │   ├── github/, discord/, telegram/
│   │   ├── activity/, settings/, health/
│   │   └── actions/, conversations/, digests/, jobs/, memories/, workflows/, persistence/
│   ├── dashboard/                    # Protected dashboard, ai-chat, features, integrations, settings, pricing
│   ├── layout.tsx                    # Root layout with ClerkProvider & ConfirmationProvider
│   └── page.tsx                      # Marketing landing page
├── components/
│   ├── ai/                           # markdown.ts, ResponseRenderer, ResponseHeader, SourceList, meta.ts
│   ├── auth/                         # UserMenu (Clerk sign-out)
│   ├── dashboard/                    # Shell, Sidebar, Header, overview widgets
│   ├── features/                     # Searchable feature catalog UI
│   ├── integrations/                 # Cards, health indicators, OAuth & bot-token dialogs
│   └── settings/                     # Settings cards, theme helper, toast provider
├── lib/
│   ├── ai/                           # groq.ts, rag.ts, orchestrator.ts, planner.ts, router.ts, sanitize.ts, tools/
│   ├── api/                          # auth.ts, handler.ts, engines.ts, resources.ts
│   ├── db/                           # Neon Drizzle client & schemas (incl. rag_documents.ts)
│   ├── integrations/                 # Frontend platform config & state store
│   ├── services/                     # Gmail, Calendar, Drive, GitHub, Discord, Telegram & token managers
│   ├── utils/                        # concurrency.ts (settleTasks, limiter), time.ts
│   ├── validators/                   # Zod request schemas
│   ├── auth.ts                       # Clerk server helpers & ensureAppUser()
│   ├── redis.ts                      # Singleton Upstash Redis client
│   └── rate-limit.ts                 # Sliding-window policies & enforcement
├── drizzle/                          # SQL migrations (incl. 0004_clerk_auth_user_id.sql)
├── tests/                            # 154 Vitest suites
├── neon.ts                           # Neon project configuration
├── proxy.ts                          # Clerk Next.js 16 middleware
├── drizzle.config.ts                 # Drizzle Kit config (prefers DATABASE_URL_UNPOOLED)
├── Dockerfile & docker-compose.yml   # Multi-stage standalone container setup
└── .github/workflows/ci.yml          # Typecheck, lint, test, build & Docker CI
```

---

## Installation & Local Setup

### Prerequisites

- **Node.js 22+** (matches CI and Docker image)
- **npm 10+**
- **Clerk** application (development keys)
- **Neon** (or compatible PostgreSQL) database
- **Groq** API key
- **Upstash Redis** REST database (for distributed rate limiting)
- OAuth app credentials for **Google**, **GitHub**, and **Discord** as needed

### Steps

```bash
# 1. Clone the repository
git clone https://github.com/divysaxena24/BrieflyAI.git
cd BrieflyAI/briefly

# 2. Install dependencies
npm install

# 3. Create your environment file and fill in values (see Environment Variables)
cp .env.example .env.local

# 4. Push the Drizzle schema to PostgreSQL / Neon
npm run db:push

# 5. Start the development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), sign in via Clerk (redirects to `/dashboard`), connect integrations under **Integrations**, and click **Sync All** inside **AI Assistant**.

### Docker

```bash
# Using Docker Compose
docker compose up --build

# Or plain Docker
docker build -t brieflyai .
docker run --env-file .env.local -p 3000:3000 brieflyai
```

---

## Environment Variables

Copy [`.env.example`](.env.example) to `.env.local` and supply your own credentials. **Never expose server-only secrets with `NEXT_PUBLIC_`.**

### Core & Auth

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Yes | Clerk browser publishable key |
| `CLERK_SECRET_KEY` | Yes | Clerk server secret key |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | Optional | Sign-in route (`/sign-in`) |
| `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | Optional | Sign-up route (`/sign-up`) |
| `NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL` | Optional | Post sign-in redirect (`/dashboard`) |
| `NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL` | Optional | Post sign-up redirect (`/dashboard`) |

### Database

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Pooled PostgreSQL / Neon connection string used at runtime |
| `DATABASE_URL_UNPOOLED` | Recommended | Direct connection string preferred by `drizzle.config.ts` for schema pushes/migrations |

### AI & Rate Limiting

| Variable | Required | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | Yes | Groq API key (server-only) |
| `GROQ_MODEL` | Optional | Overrides default model (`openai/gpt-oss-120b`) |
| `GROQ_FALLBACK_MODEL` | Optional | Prepended fallback model for `404` / `model_not_found` |
| `DEBUG_GROQ` | Optional | Set `true` for diagnostic Groq request metadata logging |
| `UPSTASH_REDIS_REST_URL` | Yes (prod) | Upstash Redis REST endpoint (server-only) |
| `UPSTASH_REDIS_REST_TOKEN` | Yes (prod) | Upstash Redis REST token (server-only) |

### OAuth Providers

Register each callback URL (without trailing slash) in its provider console for both local and production origins.

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Google OAuth (Gmail, Calendar, Drive) - `/api/integrations/google-callback` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI` | GitHub OAuth - `/api/integrations/github-callback` |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` | Discord OAuth - `/api/integrations/discord-callback` |

> **Telegram** requires no server env vars; each user provides a BotFather token through the connect dialog.

---

## Testing

Tests use **Vitest** (`vitest.config.ts`) across **154 test files** in `tests/` covering:

- **RAG & AI:** `rag-engine.test.ts`, `ai-groq.test.ts`, `ai-orchestrator.test.ts`, `ai-tools.test.ts`, `ai-markdown.test.ts`, `ai-renderer.test.tsx`
- **Concurrency & Rate Limiting:** `concurrent-settled.test.ts`, `rate-limit.test.ts`
- **Integrations & Persistence:** `gmail-service.test.ts`, `calendar-service.test.ts`, `drive-service.test.ts`, `telegram-service.test.ts`, `discord-persistence.test.ts`, `google-redirect-uri.test.ts`, `google-http.test.ts`
- **Engines & Context:** context, memory, conversation, digest, jobs, actions, workflows, notifications, workers, monitoring, and database test suites

```bash
npm run test                        # Run full Vitest suite
npx tsc -p tsconfig.json --noEmit   # TypeScript type check
npm run lint                        # ESLint check
npm run build                       # Next.js production build
```

GitHub Actions (`.github/workflows/ci.yml`) runs typechecking, linting, unit tests, production build, and Docker validation on every push and pull request to `main`/`master`.

---

## Limitations & Future Improvements

### Current Limitations

- **Retrieval method:** RAG currently uses PostgreSQL lexical/keyword scoring, metadata filters, and recency weighting in `rag_documents` rather than vector embeddings (`pgvector`).
- **Google Drive scope:** Uses `drive.metadata.readonly`, so answers are grounded in file names, types, sizes, timestamps, and links rather than file contents.
- **Discord OAuth scope:** Lists and summarizes servers only; reading channel messages requires installing a Discord Bot.
- **Telegram visibility:** Derived from `GET /getUpdates`, so the bot only sees chats it has been added to and received updates from.
- **Token encryption & legacy routes:** `oauth_tokens` values are stored in Neon without application-level encryption; some secondary API routes (Discord/Telegram proxy routes, OAuth endpoints, engine routes, `/api/health`) do not yet enforce Upstash rate limits; `lib/settings/service.ts` still reads in-memory engine conversations rather than persisted per-user records.
- **Repo cleanup items:** `@supabase/ssr` and `@supabase/supabase-js` remain unused in `package.json`; a few legacy Pages-style files remain under `app/api/*.ts` (unexposed by App Router); `drizzle/` contains earlier duplicate-numbered migration files (`0000_*`, `0002_*`).

### Planned Improvements

- Semantic vector search using Neon `pgvector` embeddings alongside hybrid lexical ranking.
- Discord Bot support for channel/message summarization.
- Rate limiting coverage on remaining proxy, OAuth, and engine routes.
- Application-level encryption for stored OAuth/bot tokens.
- Additional workspace integrations (Slack, Notion, Outlook).
- Write-capable AI actions with explicit user confirmation.

---

## Contributing

1. Fork the repository and create a branch (`git checkout -b feat/your-feature`).
2. Keep changes focused and follow existing TypeScript/Next.js conventions.
3. Add or update Vitest tests for new behavior.
4. Run `npx tsc -p tsconfig.json --noEmit`, `npm run lint`, `npm run test`, and `npm run build`.
5. Open a pull request describing what changed and why.

---

## License

No `LICENSE` file is currently committed in the repository root. Add an MIT (or preferred) `LICENSE` file to formalize usage terms.
