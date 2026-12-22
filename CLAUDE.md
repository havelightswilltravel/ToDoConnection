# CLAUDE.md — To Do's (ToDoConnection)

Guide for Claude Code (or any developer). `README.md` has the field mapping and the hub sign-in flow.

## What this is
A Trello-style board on top of **Microsoft To Do** at todo.hlwt.com, opened through the HLWT Hub
(https://hub.hlwt.com, Management → To Do's, hub page `management.todos`). To Do lists are columns,
tasks are cards; drag between lists, keywords (categories), notes, due dates, priority, "assign to
integrator" (an `@Name` keyword + optional heads-up email), and "block time" (creates an Outlook event).
Each person sees their own lists plus lists shared with them.

## Stack
- Vite + React + TypeScript single-page app (no server of its own, no database).
- `@azure/msal-browser` — each person's own Microsoft token; Microsoft Graph called from the browser.
- `@dnd-kit/*` for drag and drop.
- Vercel Routing Middleware (`middleware.ts`, `@vercel/functions`) for the hub gate only.
- Vercel (team `hlwt`, project `to-do-connection`, framework Vite), Node 24.x.

## Layout
- `src/main.tsx`, `src/App.tsx`; `src/components/` — `Board`, `TaskModal`, `FilterBar`, `ShareGuide`.
- `src/lib/graph.ts` (MSAL + Graph calls, silent hub sign-in), `batch.ts` (Graph $batch), `config.ts`,
  `dates.ts`, `errors.ts`, `mock.ts` (demo data), `types.ts`, `useIsMobile.ts`.
- `src/popup.ts` + `popup.html` — MSAL pop-up / hidden-frame relay page.
- `src/styles.css` — brand variables at the top (`--brand`, `--gold`, `--navy`); `html[data-embedded]`
  styles when framed in the hub.
- `middleware.ts` — hub ticket gate; `hub/hub-gate.mjs` (+ tests) — shared verbatim across HLWT apps.
- `vercel.json` — SPA rewrite of every path to `index.html`.

## Data sources
- **Microsoft Graph only**, delegated as the signed-in person: `/me/todo/lists` + tasks,
  `Calendars.ReadWrite` (block time), `Mail.Send` (assignment heads-up). Scopes: `User.Read`,
  `Tasks.ReadWrite`, `Tasks.ReadWrite.Shared`, `Calendars.ReadWrite`, `Mail.Send`.
- No Supabase, BuildOps, HubSpot, QuickBooks, UKG or Plaid. Nothing is stored server-side.

## Auth
- Entra SPA app registration (its own, separate from the hub's). Registered redirect URIs:
  `https://todo.hlwt.com` (and `/`) and `http://localhost:5173`. A new redirect (e.g. `/popup.html`)
  would have to be added in Entra by Kyle first — use the existing relay instead.
- `HUB_ENFORCE=1`: no sign-in screen; `GET /hub/me` gives the hub's email and MSAL `ssoSilent`
  signs in with it as the login hint. Browsers that block the hidden frame get one
  "Continue as …" pop-up button. No Sign out through the hub (it would sign out of Microsoft everywhere).

## Environment variables (names only)
Build-time (exposed to the browser, not secrets): `VITE_AZURE_CLIENT_ID`, `VITE_AZURE_TENANT_ID`,
`VITE_INTEGRATOR_NAME`, `VITE_INTEGRATOR_EMAIL`.
Middleware: `HUB_ENFORCE`, `HUB_ORIGIN`, `HUB_SHARED_SECRET`, `HUB_APP_ORIGIN`, optional
`HUB_FRESH_SECONDS`, `HUB_SESSION_HOURS`. See `.env.example`.

## Run locally
```bash
npm install
npm run dev      # http://localhost:5173 — with no .env it runs in demo mode (sample data)
npm run build    # tsc --noEmit && vite build
npm test         # hub-gate tests
```
(`middleware.ts` runs on Vercel only; Vite never sees it.)

## Deploy
- Vercel team `hlwt`, project `to-do-connection`; production branch **`claude/kind-goodall-9gushd`**
  (also the default branch; there is **no `main`**). Merging into it deploys todo.hlwt.com.

## Conventions & gotchas
- Graph has no "move task" endpoint: moving a card recreates the task in the target list and deletes
  the original. Keep that order (create, then delete) so a failure never loses a task.
- Graph can't create or change list sharing; users share a list once in the To Do app.
- A known, non-blocking `tsc` warning (TS2688 "vite/client" type definitions) appears in Vercel build logs.
- `frame-ancestors` allows `'self'` plus the hub, because the MSAL hidden frame sits inside the board's own frame.
