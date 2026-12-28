# Snap Inventory office storage

Install Python 3.12 on Windows and copy this folder to `C:\SnapInventory\snap-sync`.
Run `py -3.12 snap_sync_server.py` (or use Task Scheduler to start it at login).
No pip dependencies. Keep the data folder backed up; this PC is the shared source of photos.

Configuration comes from environment variables or `snap-sync.env` next to the script
(`KEY=VALUE`, environment takes precedence). Never commit the config file.

| Variable | Default |
| --- | --- |
| SNAP_SYNC_TOKEN | Required, at least 24 characters |
| SNAP_SYNC_HOST | 127.0.0.1 |
| SNAP_SYNC_PORT | 8796 |
| SNAP_SYNC_DATA | data next to the script |
| SNAP_SYNC_ORIGINS | https://snap.casdashboard.ca,https://snap-inventory-six.vercel.app |

Point the Cloudflare tunnel `https://snap-api.casdashboard.ca` at `http://127.0.0.1:8796`.
Configure Vercel's server-only `SNAP_SYNC_URL`, `SNAP_SYNC_TOKEN` (same token), and
`SNAP_CREW_KEY` (the separate key coworkers enter). No secret uses NEXT_PUBLIC.
Localhost CORS origins must be explicitly listed. CORS preflight is unauthenticated;
all data requests require `Authorization: Bearer <token>`.

- `GET /health`: public health and time only.
- `GET /v1/jobs`: summaries, newest first.
- `POST /v1/jobs`: `{id, job}` creates or merges job metadata.
- `GET /v1/jobs/<id>[?since=<rev>]`: manifest with metadata and tombstones.
- `PATCH /v1/jobs/<id>`: job, rooms, items, photos, prestart record maps; `_u`
  timestamps choose the latest record. Photos must first be uploaded.
- `PUT /v1/jobs/<id>/photos/<photoId>?kind=inventory|prestart`: JPEG bytes;
  `X-Snap-Meta` is base64 UTF-8 JSON metadata, optionally containing a thumb data URL.
- `GET` at the same photo URL downloads the original bytes. `DELETE` keeps a tombstone.
- Whole-job deletion is deliberately unsupported. Deleting a shared job on a phone
  removes only that device's copy; it can be joined again.

JSON and photos are limited to 8 MiB on the PC, 4 MiB through the Vercel proxy.
Writes use per-job locks and atomic file replacement. Stop the service before moving
or restoring its data directory. The service deduplicates blobs by id, not content.

From the repository root: `python3 -m unittest server/snap-sync/test_snap_sync_server.py`.

Browser regression: serve the Next app at `http://localhost:3127` with the three
server-side variables configured, then run `python3 tests/e2e7_shared_sync.py` with
`SNAP_CREW_KEY` in its environment. Set `BASE` to use another app URL. Optional
`SYNC_SERVER` and `SNAP_SYNC_TOKEN` enable direct office-server auth checks.
The suite creates uniquely named shared test jobs and leaves them on the server
(job deletion is deliberately unavailable).

Additional local checks: `node tests/sync-merge.test.mjs` and
`node tests/sync-proxy.test.mjs` (Node 24). Where a sandbox prohibits listening
sockets, `SNAP_SYNC_TEST_TRANSPORT=memory python3 -m unittest
server/snap-sync/test_snap_sync_server.py` exercises the same HTTP handler and
filesystem without a socket. This supplements, rather than replaces, the default
networked test run.
