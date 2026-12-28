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
- **Pre-Start photos.** Each job has a **Pre-Start photos** button on the List for jobsite photos taken
  before work starts. Take them with the camera or import several from the camera roll (ordered by EXIF
  date), add an optional caption / room note, view them fullscreen, and select, share, download or delete
  them. They're stored separately from inventory photos, so they are never analyzed, priced or counted in
  item totals, and Re-analyze and Clear prices leave them alone. The job's Photos gallery and the All
  photos tab have a Pre-Start filter with badges. Photo ZIPs put them in a `Pre-Start/` folder, and the PDF
  report ends with a "Pre-Start Jobsite Photos" section. Photos can be moved between Inventory and Pre-Start.
- **DocuSketch rooms + AI room auto-sort.** Paste a DocuSketch link (player or portal link, or the tour id) on the job or in Pre-Start photos and tap **Import from DocuSketch**. The tour's rooms are added to the job (multi-shot stops like "Living Room #2" are grouped into one room, and the same room name on different floors stays separate, e.g. "1st Floor - Bedroom" vs "2nd Floor - Bedroom"); existing rooms and items are kept, and matching rooms are linked. **Auto-sort rooms** sends each Pre-Start photo to the vision AI together with the room list and the DocuSketch 360° reference thumbnails, and saves the room, a confidence (high/medium/low) and a short reason. On DocuSketch jobs, newly added Pre-Start photos are sorted in the background. Each photo shows a room badge (low-confidence and unsorted ones are highlighted), photos can be filtered or grouped by room, and any photo can be moved to another room by hand (manual choices are kept by later auto-sorts). ZIP exports use `Pre-Start/<Room>/` (or `Pre-Start/Unsorted/`) and the PDF groups Pre-Start photos under room headings once any photo has a room.
- **Large touch targets** that work with gloves, plus light, dark and auto themes.
- **Installable PWA.** It has a manifest and a service worker that caches the app shell, so the app
  opens and can capture photos offline.

## Tech stack

- Next.js 16 (App Router, TypeScript), Tailwind CSS v4 and shadcn/ui (Base UI)
- `idb` (IndexedDB), `jspdf` + `jspdf-autotable` (PDF), SheetJS `xlsx` (Excel, vendored in `vendor/`)
- Server routes: `POST /api/analyze`, `GET|POST /api/docusketch` (reads public DocuSketch tour data) and `POST /api/sort-room` (vision AI room matching). The analysis route, `POST /api/analyze`, calls OpenAI or xAI Chat Completions with a strict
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

The server keys are only read inside the API route.

**Bring your own key.** If the server has no key, each user can paste their own OpenAI or xAI key in
**Settings → AI analysis**. That key is stored only in the browser (localStorage) and is sent with
each analysis request to this app's `/api/analyze` route, which forwards it to the provider without
storing it. When a server key is set, it always takes precedence.

## Deploy to Vercel

1. Push this repo to GitHub, GitLab or Bitbucket.
2. In Vercel, click **Add New → Project**, import the repo, and keep the detected Next.js defaults.
3. Under **Settings → Environment Variables**, add `OPENAI_API_KEY` (or `XAI_API_KEY`).
4. Deploy. Vercel serves the app over HTTPS, which the in-app camera and PWA install both require.

Or from the CLI: `npx vercel` then `npx vercel env add OPENAI_API_KEY` and `npx vercel --prod`.

## Open it on a phone

- **Deployed:** open the Vercel URL on the phone.
  - **iPhone (Safari):** tap Share, then **Add to Home Screen**.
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
- `src/components/`: the Shoot, List and Jobs screens, the camera overlay, item editor and settings
- `public/sw.js`: app-shell service worker

Exports include only lines whose analysis has finished. Values are per unit, and line totals are
quantity × unit value.
