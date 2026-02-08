# Short Video Generator

A Fastify-based service that turns YouTube videos into short clips via [Vizard.ai](https://vizard.ai). You add a YouTube URL; the app submits it to Vizard, polls for completed projects, downloads the generated clips to local storage, and exposes an admin UI to manage videos and API keys.

## Features

- **YouTube → Vizard pipeline**: Add a YouTube video (URL or ID); the app submits it to Vizard.ai, tracks status (PENDING → PROCESSING → COMPLETED), and stores generated clips as `VizardVideo` records.
- **Vidzard API keys**: Manage multiple Vizard API keys in the database (or use `VIZARDAI_API_KEY` in env). Keys are rotated by usage (`usedCount`) when submitting projects.
- **Background jobs (BullMQ)**: Two job types—`downloadVideo` (submit YouTube to Vizard) and `downloadVizardVideo` (download a Vizard clip to disk). Workers run inside the app.
- **Pollers**:  
  - **YouTube poller** (every 5 min): Submits PENDING YouTube videos to Vizard (fallback if a job failed or queue was down).  
  - **Vizard query poller** (every 5 min): For YouTube videos in PROCESSING with a `vizardProjectId`, calls Vizard project/query API; when clips are ready, creates `VizardVideo` rows and enqueues download jobs.  
  - **Vizard download poller** (every 60 sec): Retries FAILED VizardVideo URLs (refreshes URL from API), and enqueues PENDING VizardVideo for local download.
- **Admin UI**: Web UI at `/admin` to view stats, add videos (by URL), list/edit/delete YouTube videos and Vidzard APIs, list Vizard videos, resubmit or delete videos, and open a per-video detail page (`/admin/video/:id`).
- **Local downloads**: Downloaded clips are stored under `DOWNLOAD_BASE_PATH` (default `./downloads`). You can download or watch them via the YouTube routes.

## Tech Stack

- **Runtime**: Node.js  
- **Framework**: [Fastify](https://fastify.dev)  
- **Database**: MySQL + [Prisma](https://www.prisma.io)  
- **Queue**: [BullMQ](https://docs.bullmq.io) + Redis  
- **YouTube metadata**: [youtubei.js](https://github.com/LuanRT/YouTube.js)  
- **External API**: Vizard.ai (create project, query project)

## Prerequisites

- Node.js (see `package.json` engines if specified)
- MySQL
- Redis (for BullMQ and Bull Board UI)

## Environment Variables

Create a `.env` file in the project root:

```env
# Database (required)
DATABASE_URL="mysql://USER:PASSWORD@HOST:PORT/DATABASE"

# Redis (required for queue and Bull Board)
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASS=

# Optional: single Vizard API key (used if no VidzardAPI rows or as fallback)
VIZARDAI_API_KEY=your_vizard_api_key

# Optional: directory for downloaded Vizard clips (default: ./downloads)
DOWNLOAD_BASE_PATH=./downloads
```

## Installation

```bash
npm install
npm run db:generate
npm run db:migrate   # or db:push for dev
```

## Running the App

```bash
# Development (watch + reload)
npm run dev

# Production build and start
npm start
```

By default the server listens on port 3000. Open [http://localhost:3000](http://localhost:3000) to check health.

## Main Routes

| Purpose            | Method | Path                                  | Description |
|--------------------|--------|----------------------------------------|-------------|
| Health             | GET    | `/`                                    | Returns `{ "root": true }`. |
| Example            | GET    | `/example`                             | Example route. |
| Admin UI           | GET    | `/admin`                               | Admin dashboard (YouTube, Vidzard API, Vizard videos, stats). |
| Video detail page  | GET    | `/admin/video/:id`                     | Detail page for a YouTube video (id = DB id). |
| Bull Board         | GET    | `/ui`                                  | BullMQ queue dashboard (requires Redis). |
| YouTube video      | GET    | `/youtube/video/:id`                   | Get YouTube info by video ID; if not in DB, creates `YoutubeVideo` and enqueues `downloadVideo` job. |
| YouTube status     | GET    | `/youtube/video/:id/status`            | Get `YoutubeVideo` row by `videoId`. |
| Vidzard APIs       | GET    | `/youtube/vizard/api`                  | List Vidzard API keys. |
| Add Vidzard API    | POST   | `/youtube/vizard/api`                  | Body: `{ "name", "apiKey" }`. |
| Delete Vidzard API | DELETE | `/youtube/vizard/api/:id`              | Delete by id. |
| Download clip      | GET    | `/youtube/vizard-video/:id/download`   | Download file for VizardVideo (must be DOWNLOADED and have `localPath`). |
| Watch clip         | GET    | `/youtube/vizard-video/:id/watch`      | Stream video (e.g. for `<video src="...">`). |

Admin API (used by the Admin UI):

- `GET /admin/api/stats` — Counts by YouTube status, Vizard download status, Vidzard API count.
- `POST /admin/api/add-video` — Body: `{ "url" }` or `{ "videoId" }`. Adds YouTube video and enqueues `downloadVideo`.
- `POST /admin/api/resubmit-video` — Body: `{ "id" }` (YouTube video DB id). Resets and re-queues.
- `GET /admin/api/youtube-videos` — List with pagination (`page`, `limit`).
- `GET /admin/api/youtube-videos/:id` — Single YouTube video with nested `vizardVideos`.
- `PATCH /admin/api/youtube-videos/:id` — Body: `{ "title" }`.
- `DELETE /admin/api/youtube-videos/:id` — Delete YouTube video and its Vizard videos.
- `GET /admin/api/vidzard-apis` — List (apiKey masked).
- `POST /admin/api/vidzard-apis` — Body: `{ "name", "apiKey" }`.
- `GET /admin/api/vidzard-apis/:id`, `PATCH`, `DELETE` — Single Vidzard API.
- `GET /admin/api/vizard-videos` — List with pagination.
- `GET /admin/api/vizard-videos/:id`, `DELETE` — Single Vizard video.

## Database (Prisma)

- **MySQL** is used; connection string is in `DATABASE_URL` (e.g. in `.env`).
- **Models**: `User`, `YoutubeVideo`, `VidzardAPI`, `VizardVideo`. Enums: `VideoStatus`, `VidzardAPIStatus`, `DownloadStatus`.
- **Commands**:
  - `npm run db:generate` — Generate Prisma client after schema changes.
  - `npm run db:migrate` — Run migrations (e.g. `prisma migrate dev`).
  - `npm run db:push` — Push schema without migration files.
  - `npm run db:studio` — Open Prisma Studio GUI.

## Queue Jobs

- **`downloadVideo`** — Payload: `{ videoId }`. Submits the YouTube video to Vizard and updates `YoutubeVideo` (vizardProjectId, status PROCESSING, vidzardAPIId).
- **`downloadVizardVideo`** — Payload: `{ vizardVideoId }`. Downloads the Vizard clip to `DOWNLOAD_BASE_PATH` and sets `downloadStatus` to DOWNLOADED with `localPath`.

Job IDs are deduplicated (e.g. `download-video-${videoId}`, `download-vizard-${id}`) to avoid duplicate work.

## Available Scripts

| Script          | Description |
|-----------------|-------------|
| `npm run dev`   | Build TypeScript, watch, and start app in dev mode. |
| `npm start`     | Build and start for production. |
| `npm run test`   | Run tests. |
| `npm run build:ts` | Compile TypeScript. |
| `npm run watch:ts` | Watch and compile TypeScript. |
| `npm run db:generate` | Prisma generate. |
| `npm run db:migrate` | Prisma migrate dev. |
| `npm run db:push`    | Prisma db push. |
| `npm run db:studio`  | Prisma Studio. |

## Learn More

- [Fastify documentation](https://fastify.dev/docs/latest/)
- [Prisma documentation](https://www.prisma.io/docs)
- [BullMQ documentation](https://docs.bullmq.io)
