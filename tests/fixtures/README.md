# Isolated audit preview fixtures

Run from the repository root after building the UI:

```bash
npm run build
node scripts/audit-preview.mjs
```

The preview binds **127.0.0.1 only**, on port **4173**. Use `--port 4174`, `--port=4174`, or `AUDIT_PREVIEW_PORT=4174` to choose another local port. There is no host binding override.

Open `http://127.0.0.1:4173` and sign in with the fixture password **audit-preview**. The served HTML gets a visible “FIXTURE PREVIEW” badge and a fixture-specific title. The source UI and production authentication are unchanged.

This preview imports neither the production server nor its platform, session, updater, PM2, terminal, or Git modules. It does not execute commands or probe system services. Its filesystem API uses an in-memory map; only the Vite-built files inside `dist` are read from disk. Uploads use memory storage. Directory downloads are ZIP files assembled from fixture buffers. Nothing is persisted when the preview stops.

## Fixture data

- Hostname `preview-node`, user `preview`, synthetic Linux platform and system metrics.
- Home `/home/preview`, with allowed roots `/home`, `/var/www`, `/opt`, `/srv`, and `/tmp`.
- Files containing spaces, Unicode names/content, hidden files, nested folders, an empty folder, JSON, CSV, HTML, a PNG, a small PDF, and an OpenClaw-style workspace. The files are generated in memory.
- `/home/preview/projects/atlas-api` starts on `main`, with Atlas-only branches, a tag, changes, and history.
- `/home/preview/projects/harbor-worker` starts on `develop`, with Harbor-only branches, a different tag, changes, and history. Switching quickly between repositories exposes stale selection/request bugs.
- `preview-api` is online in cluster mode; `preview-worker` is stopped; `preview-scheduler` is online but absent from the saved boot list.
- Synthetic process rows, PM2 log events, boot state, smart restart, file operations, Git operations, and sync configuration all mutate memory only.
- Update checks report no available update by default. An optional update fixture exercises release prompts and a completed simulated update without downloads, installs, or restarts.

## Authentication

The fixed password applies only to this preview. Successful login returns a JWT-shaped, explicitly unsigned fixture access token with a 15-minute lifetime and sets an HTTP-only refresh cookie. The server accepts only tokens it issued during its current run; arbitrary tokens and invalid credentials get HTTP 401. Verify, refresh, logout, bootstrap, and request retry flows use the normal frontend contracts. Production credentials are never loaded.

The synthetic token is not a credential for any real backend. Browser data is separated by this preview's origin and port.

## Controls

`GET /__fixture` lists the current controls and limitations. Controls are loopback-only, require the same origin when the browser supplies an Origin header, and do not require login. To use them from DevTools on the preview:

```js
await fetch('/__fixture/config', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ mode: 'error' }),
});
```

`POST /__fixture/config` accepts:

| Field | Values | Effect |
| --- | --- | --- |
| `mode` | `normal`, `error`, `empty`, `offline`, `update` | Normal data; HTTP 503 API errors; empty lists; offline update checks; or an available update. |
| `latencyMs` | 0–3000 | Delays protected API requests. |
| `repoDelays` | Object mapping fixture repository paths to 0–3000 | Delays requests for one repository, to reproduce out-of-order selection results. |
| `githubConfigured` | Boolean | Shows the Git setup wizard when false; identity, key generation, connection, and cloning remain simulated. |

Example repository race setup:

```js
await fetch('/__fixture/config', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    mode: 'normal',
    repoDelays: {
      '/home/preview/projects/atlas-api': 1200,
      '/home/preview/projects/harbor-worker': 100,
    },
  }),
});
```

`?fixture=error` on an individual API request triggers the error response for that request. To change how the frontend's requests behave, use the configuration endpoint above.

`POST /__fixture/auth/expire` with `{ "refresh": false }` expires issued access tokens while preserving refresh sessions. The next normal frontend request can refresh and retry. `{ "refresh": true }` revokes refresh sessions too, exercising return to sign-in.

`POST /__fixture/reset` resets files, repositories, apps, controls, updates, and terminals. Existing login sessions survive unless the body contains `{ "auth": true }`. Refresh the page afterward if it has a terminal open.

Restore normal responses with `POST /__fixture/config` and `{ "mode": "normal", "latencyMs": 0, "repoDelays": {} }`.

## Covered contracts

HTTP contracts include login/verify/refresh/logout; platform/info/stats/actions; file listing/content/save/mkdir/rename/copy/delete/upload/download/OpenClaw discovery; process list/kill; PM2 list/details/browse/start/stop/restart/reload/delete/flush/reset/scale/smart restart/save/resurrect/boot configuration; GitHub setup/status/key/connection/disconnect/clone; Git repositories/info/status/history/diff/stage/commit/push/pull/discard/stash/branch/tag operations; sync configuration/status; and update check/config/snooze/skip/reset/apply/status.

Socket.IO contracts include `stats:subscribe`/`stats:unsubscribe` and `stats:update`; PM2 log subscribe/unsubscribe/data; terminal create/created/input/resize/destroy/list, `terminal:resume` and `terminal:attach`, plus terminal data and exit events. Terminal creation and resume use acknowledgement callbacks. A create request can supply `terminalId` or `resumeId` to resume an existing fixture terminal.

The terminal understands `help`, `pwd`, `ls`, `ls -la`, `whoami`, `hostname`, `echo TEXT`, `clear`, and `exit`. Other input produces a deterministic “Command simulated” message. There is no shell, PTY, subprocess, package installation, SSH session, Git network connection, or PM2 daemon. Disconnected terminals remain in memory for explicit resume, up to a maximum of 20; terminal history is capped at 64 KiB. File uploads allow 20 files per request and 5 MiB per file.

## Verification

Syntax checks do not start anything:

```bash
node --check scripts/audit-preview.mjs
node --check tests/fixtures/audit-state.mjs
```

Importing `createAuditPreview` creates an unbound server factory, with no listening port or periodic timer. Importing and calling `createFixtureState`, `handleFixtureRequest`, and the terminal model functions supports request/transition checks without running either backend. Browser regression testing is performed by the parent audit against the launched preview.
