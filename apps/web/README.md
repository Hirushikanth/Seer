# Seer web app

React 19 + Vite 8 + TypeScript + Tailwind 4 + TanStack Query 5. The browser talks only to the
same-origin API under `/api/v1` (no CORS). Money and rates are decimal **strings** end to end in
the UI; display helpers may group separators, but values sent to the API are never produced by
`parseFloat`/`Number()`.

## Commands

Run from the repository root (or add `--workspace @seer/web`):

| Command | Purpose |
|---|---|
| `npm run dev --workspace @seer/web` | Vite dev server on `http://localhost:5173` |
| `npm run build --workspace @seer/web` | `tsc --noEmit && vite build` |
| `npm run preview --workspace @seer/web` | Serve the production build on `http://localhost:4173` |
| `npm run lint --workspace @seer/web` | ESLint |
| `npm run typecheck --workspace @seer/web` | TypeScript |
| `npm test --workspace @seer/web` | Vitest + Testing Library |

## Local development and browser policy

- **API proxy.** Vite proxies `/api/v1` to `http://127.0.0.1:3000` (the API default `PORT` in
  `apps/api/src/config/api-config.ts`). Override with `API_PROXY_TARGET`. The browser keeps
  calling the same-origin `/api/v1` path, so cookies (`__Host-seer_session`), the `Origin`
  header and CSRF behave the same in development and production.
- **CSP headers.** `vite.config.ts` sends the exact architecture §7.2 policy (same string as
  `apps/api/src/common/security-headers.ts`) with the other browser-policy headers on dev and
  preview responses. Report-only first, matching the M1 decision: the header is
  `Content-Security-Policy-Report-Only` unless `WEB_CSP_REPORT_ONLY=false` is set, which switches
  to enforcing `Content-Security-Policy`. Dev runs report-only because Vite's React refresh
  preamble is an inline module script; the built preview bundle has no inline scripts. No report
  endpoint exists in the API contract, so violations surface in the browser console only.
- **Routing.** Hash-based router (`src/lib/router.ts`): deep links work without server rewrites, and
  native anchors keep middle-click/open-in-new-tab. The skip link moves focus in JS so it does
  not collide with the hash route.
- **Theme.** `useTheme(preference)` resolves `system`/`light`/`dark` against
  `prefers-color-scheme` and sets `<html data-theme="light|dark">`. Tailwind's `dark:` variant is
  bound to that attribute in `src/index.css`.

## CSP compliance rules for future screens

The strict CSP is not to be weakened to make a warning disappear. Every screen and component
must satisfy:

1. **No inline scripts, no inline styles.** Never use a `style={...}` prop, `dangerouslySetInnerHTML`,
   `eval`, `new Function`, or a `<script>`/`<style>` tag. `src/index.html` has no inline code and
   must stay that way.
2. **Tailwind classes only** for styling, including dynamic states. If a value must be dynamic,
   express it through data/aria attributes and Tailwind variants (`aria-invalid:`, `data-[state=open]:`)
   or conditional class strings — not through CSS custom properties set inline.
3. **No third-party assets.** No Google Fonts, CDN scripts, remote images, analytics or tag
   managers. Images are bundled with the app or `data:` URIs (`img-src 'self' data:`).
4. **Same-origin API only.** All network calls go through `src/lib/api-client.ts` (`/api/v1`).
   No `fetch` to other origins; `connect-src 'self'`.
5. **Auto-playing or downloaded files** must come from same-origin API calls and user action.
   Object URLs created for downloads (e.g. recovery codes) are fine; media from remote origins
   is not.
6. **Forms** use client-side checks that mirror the API contract as advisory only; the server
   stays authoritative and its error envelope is rendered through `ApiError`.
7. **Accessibility** aims for WCAG 2.2 AA: visible labels for every control, error messages wired
   through `aria-invalid` + `aria-describedby`, keyboard-complete dialogs, focus returned to the
   trigger, and sufficient contrast in both themes.

## Free-text safety cue copy standards

Payee, notes and tag names are ordinary free text stored as typed and shown back in history and
exports. The service is **not a password manager or a document store**. UI copy that introduces
or accepts free text must say so plainly and consistently:

- **Short hint on entry surfaces** (under Payee, Notes or Tags when space allows; otherwise once
  at the top of the form): `Don't put passwords, recovery codes, card PINs, full card numbers, or private documents in payee, notes or tags — Seer stores them as plain text.`
- **Longer note in Settings / export or import surfaces:** `Payee, notes and tags are free text for your own records. Seer is not a password manager or document store, so keep passwords, recovery codes, PINs, identity documents and other secrets out of them.`
- **Never** suggest storing secrets in these fields, never pre-fill them from recovery-code or
  credential screens, and never add a "notes" field as a workaround for storing documents.
- **Scope of the warning:** do not wrap every field in a red alert; one calm hint per entry form
  and the settings notice is the standard. Keep the copy in sentence case, plain language, no
  scare punctuation, and do not blame the user.
- **Error and validation copy:** state what happened and what to do next, without echoing the
  submitted value. Password fields never echo or log their contents (`Password does not meet the
  requirements.` is the server's generic reply and should be shown as-is).
- **One-time secrets** (recovery codes) are shown once with a warning that they are stored
  nowhere else, plus a download/copy action and an explicit acknowledgement before continuing.

## Structure

```
src/
  App.tsx                 session-aware shell, auth routes, screen routing
  routes.tsx              route table for the seven daily-use areas
  components/             accessible primitives, Dialog, AppShell, Link/Routes
  lib/
    api-client.ts         fetch wrapper, ApiError, CSRF, events, idempotency helpers
    auth-api.ts           sign-up/sign-in/recovery/session endpoints
    meta.ts               legal versions + currencies queries
    session.tsx           SessionProvider (bootstrap via GET /session)
    session-context.ts    useSession hook + context types
    router.ts             hash router hooks/helpers
    format.ts             date/money display + theme resolution
    money.ts              money string validation (API-mirrored)
    validation.ts         username/password/recovery/date validation
    theme.ts              useTheme hook
    types.ts              contract DTO types
  screens/
    auth/                 SignInScreen, SignUpScreen, RecoveryScreen, RecoveryCodesPanel
    accounts|categories|tags|entry|drafts|history|settings/index.tsx   placeholders
  test/
    axe.ts                expectNoA11yViolations(container)
    utils.tsx             createTestQueryClient, renderWithQuery
```

## Testing conventions

- **Axe smoke helper:** `expectNoA11yViolations(container)` in `src/test/axe.ts` runs axe-core
  with `color-contrast` disabled (jsdom cannot compute rendered colours). Use it on the shell
  and every new screen; wrap fragments in `<main>` + an `h1` or pass `disableRules: ['region']`
  for isolated component tests.
- **Mocked client pattern:** auth/screen tests mock `lib/auth-api` (`vi.mock('../../lib/auth-api', ...)`)
  and stub `fetchSession` with a rejected `UNAUTHENTICATED` `ApiError` to render the
  unauthenticated flow, or a resolved `SessionView` to render the shell. Unit tests for the
  client itself stub `globalThis.fetch` with `vi.stubGlobal('fetch', fetchMock)` and build real
  `Response` objects. Always reset `setCsrfToken(null)` and `window.history.replaceState(null, '', '/')`
  between tests.
- **Components using TanStack Query** are wrapped with `renderWithQuery` or a fresh
  `createTestQueryClient()` with retries disabled.
