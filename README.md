# Snap Inventory

A mobile-first, installable web app (PWA) for listing the contents of a house or room before items are
thrown out, built for asbestos-abatement and restoration crews.

Open the app, tap **Shoot**, and keep snapping. Each photo is saved on the phone right away, and an AI
vision model fills in the item lines in the background: name, description (brand, model, material,
condition), quantity, category, estimated used value and estimated original price, all in CAD. A photo
with several items becomes several lines. Jobs and rooms are optional: if no job exists, one named for
today is created automatically, and you can set or change the room before, during or after shooting.

Everything is editable afterwards. Totals are kept per room and per job, and the job exports as a
**PDF report** (with photo thumbnails), **Excel (.xlsx)** or **CSV**.

## Features

- **Capture first.** The home screen is a big Shoot button. The in-app camera stays open so you can
  shoot photo after photo with no forms or confirmation step. You can switch to the phone's own camera
  app in Settings, or add existing photos from the gallery (multi-select).
- **Background AI queue.** Up to 2 photos are analyzed at a time. Photos taken with no signal are queued
  and analyzed automatically when the phone is back online. Failed analyses show a Retry button.
- **Local-first.** Jobs, rooms, items and photos are stored in IndexedDB on the device. No account is
  needed, and data survives reloads and app restarts.
- **Job Photos (site documentation).** The **Job Photos** tab is for abatement jobsite photos (before,
  containment/setup, during, after/clearance). They're uploaded to the server instead of filling the
  phone:
  - **Capture:** the in-app camera (or the phone camera through `capture="environment"`) never saves
    to the Camera Roll. Each photo is resized to 1920 px and compressed to JPEG on the phone before
    upload (typically 100–500 KB).
  - **Sticky selectors:** job, room/area and stage stay set from shot to shot.
  - **Stamp:** an optional date, time and job-address stamp in the bottom-right corner. It's on by
    default.
  - **Markup and notes:** draw, arrow and circle markup, plus a note field (keyboard dictation works).
  - **Offline queue:** with no signal, compressed photos wait in IndexedDB with a pending badge. They
    upload when the connection returns, and each local copy is deleted as soon as the server confirms
    it. Thumbnails stay on the phone.
  - **Exports:** a **PDF photo report** grouped by room and stage, with timestamps and notes, and a
    **ZIP** with Room/Stage folders plus a notes CSV.
- **Large touch targets** that work with gloves, plus light, dark and auto themes.
- **Installable PWA.** It has a manifest and a service worker that caches the app shell, so the app
  opens and can capture photos offline. It installs as a standalone Home Screen app on iOS 15.4 and
  newer (the `browserslist` in `package.json` compiles JS and CSS for Safari 15). Run `npm run build`
  and then `npm run check:ios` to confirm the build output has no syntax older iOS Safari rejects.

## Tech stack

- Next.js 16 (App Router, TypeScript), Tailwind CSS v4 and shadcn/ui (Base UI)
- `idb` (IndexedDB), `jspdf` + `jspdf-autotable` (PDF), SheetJS `xlsx` (Excel, vendored in `vendor/`)
- One server route, `POST /api/analyze`, which calls OpenAI or xAI Chat Completions with a strict
  JSON schema (`src/lib/ai/`). API keys never reach the browser bundle.

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env.local   # optional: add an AI key (see below)
npm run dev                  # http://localhost:3000
```

With no key configured, the app runs in **demo mode**: `/api/analyze` returns realistic sample items
so you can try the whole flow. Settings shows which mode is active.

Production build: `npm run build && npm start`.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Use OpenAI for photo analysis (default model `gpt-4.1-mini`). |
| `XAI_API_KEY` | Use xAI Grok for photo analysis (default model `grok-4`). |
| `AI_PROVIDER` | Optional: `openai`, `xai` or `mock`. Forces a provider. Without it, OpenAI is used if its key is set, otherwise xAI. |
| `AI_MODEL` | Optional model override, e.g. `gpt-4.1`, `gpt-4o-mini`, `grok-4`. It must accept images and `response_format: json_schema`. |
| `AI_BASE_URL` | Optional OpenAI-compatible base URL (e.g. a proxy or gateway). `/chat/completions` is appended. |

| `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` | Job Photos go to this Vercel Blob store (use a **private** store). Set automatically when you connect a Blob store to the project. |
| `JOB_PHOTOS_STORAGE` | Optional: `blob` or `disk`, to force where Job Photos are stored. |
| `JOB_PHOTOS_DIR` | Disk storage folder when no Blob store is connected (default `.data/`). Only for a server you run yourself. On Vercel, connect a Blob store instead. |
| `JOB_PHOTOS_TOKEN` | Optional crew upload code. When set, uploads and downloads need it, and crews enter it once in **Settings → Job photo storage**. |

The server keys are only read inside the API routes.

**Bring your own key.** If the server has no key, each user can paste their own OpenAI or xAI key in
**Settings → AI analysis**. That key is stored only in the browser (localStorage) and is sent with
each analysis request to this app's `/api/analyze` route, which forwards it to the provider without
storing it. When a server key is set, it always takes precedence.

## Deploy to Vercel

1. Push this repo to GitHub, GitLab or Bitbucket.
2. In Vercel, click **Add New → Project**, import the repo, and keep the detected Next.js defaults.
3. Under **Settings → Environment Variables**, add `OPENAI_API_KEY` (or `XAI_API_KEY`).
4. For Job Photos, open **Storage → Create → Blob**, choose **Private** access, and connect it to the
   project. Optionally add `JOB_PHOTOS_TOKEN`. Without a Blob store, Job Photos stay queued on the
   phones, and Settings says storage isn't set up.
5. Deploy. Vercel serves the app over HTTPS, which the in-app camera and PWA install both require.

Or from the CLI: `npx vercel` then `npx vercel env add OPENAI_API_KEY` and `npx vercel --prod`.

## Open it on a phone

- **Deployed:** open the Vercel URL on the phone.
  - **iPhone, iOS 15–18 (Safari):** tap Share in the toolbar, then **Add to Home Screen**.
  - **iPhone, iOS 26 (Safari):** tap **•••**, then Share, **Add to Home Screen**, and keep **Open as Web App** on.
  - Settings → **Install on your phone** shows the right steps for the current browser. An icon added
    before standalone support existed opens in a Safari tab: delete it and add it again.
  - **Android (Chrome):** tap ⋮, then **Install app** (or **Add to Home screen**).
- **Local dev on the same Wi-Fi:** run `npm run dev -- -H 0.0.0.0` and open
  `http://<your-computer-ip>:3000`. Browsers only allow the live in-app camera on HTTPS or localhost,
  so over plain-http LAN the app falls back to the phone's camera app (the Shoot button still works).
  For the full experience, use `npx next dev -H 0.0.0.0 --experimental-https` or a tunnel such as
  `cloudflared tunnel --url http://localhost:3000`.

## How it works

```
Shoot ─▶ resize to 1280px JPEG + 320px thumbnail ─▶ IndexedDB (photo + "analyzing" line)
                                                         │
                         background queue (2 at a time, waits for connectivity)
                                                         ▼
                 POST /api/analyze ─▶ OpenAI / xAI (strict JSON schema) ─▶ normalized items
                                                         ▼
                 first item fills the line, extra items become new lines with the same photo
```

- `src/lib/store.ts`: app state, IndexedDB persistence, and the analysis queue
- `src/lib/ai/`: prompt, JSON schema, provider calls, demo responses
- `src/lib/export.ts`: PDF, Excel and CSV generation (runs on the device, so it works offline)
- `src/lib/job-photos/`: Job Photos client store and upload queue (`store.ts`), on-device
  compression, stamp and markup (`image.ts`), PDF/ZIP export (`export.ts`), and server storage
  (`storage.ts`, Vercel Blob or disk)
- `src/app/api/job-photos/`: upload (`POST`), status (`GET`), and per-photo
  `GET` / `PATCH` / `DELETE`
- `src/components/`: the Shoot, List and Jobs screens, the camera overlay, item editor and settings
- `public/sw.js`: app-shell service worker

Exports include only lines whose analysis has finished. Values are per unit, and line totals are
quantity × unit value.
