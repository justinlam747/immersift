# Immersive waitlist

Standalone landing site with a server-side signup endpoint and a private Supabase `public.users` table. The editor and its provider keys are not deployed with this folder.

## Production setup

Target project: `https://vfrlfzmzvgwerqtjavzn.supabase.co`.

1. In the target project's SQL Editor, first inspect whether `public.users` already exists. If it does, compare its columns, permissions and policies before changing anything. Otherwise run `database/users.sql` once. This creates the approved users schema, enables RLS, removes public/browser-role access and grants only SELECT/INSERT to the server role. It does not modify `auth.users`.
2. In Vercel, import this repository with Root Directory `landing-page`, Build Command `npm run build`, and Output Directory `dist`. Deploy the API along with the static site.
3. Set **server-only Production environment variables** `SUPABASE_URL` to the target URL and `SUPABASE_SECRET_KEY` to the project's secret API key (`sb_secret_...`). A legacy service-role key is also accepted. Never use a publishable/anon key here or put secrets in `public/`, Git, chat, or frontend variables. Enter the secret directly in the hosting provider's environment settings.
4. Redeploy after setting the environment. Submit one test signup through the deployed form, then repeat it. Confirm exactly one row exists in Supabase and the original timestamp/consent version are unchanged. Check failure/retry behavior before sharing the page publicly.

Local code/tests do not prove that the production schema or hosting environment is configured. There is no automatic database mutation in the build, and no automatic migration from any earlier Vercel Blob records. Preserve and migrate old signups separately if that store was used.

## Approved schema and privacy

`public.users` contains `id` (generated UUID), optional `user_login`, unique required `user_email`, optional `user_url`, `user_registered` (timestamp with timezone), `user_status` (default 0), optional `display_name`, required `consent_version`, and nullable `verified_at`. There is no `user_nicename`, password or activation-token column. Signup only supplies the normalized email, registration time and consent version; the remaining defaults apply.

RLS is enabled with no public policies. `anon` and `authenticated` have no table privileges. Only the server credential writes signups. The unique email constraint plus conflict-ignore insert handles retries and concurrent requests without replacing the original row. The form reports success only after the database confirms the operation, and returns the same confirmation for duplicates. Database errors and keys are never returned to visitors. Email addresses are not written to browser storage or server logs by this code.

The signup requests a demo invitation, not a login account. Clicking Join waitlist submits notice version `demo-waitlist-submit-v4`; no checkbox is required. The visible notice separates the demo email request from the Terms of Use agreement and Privacy Policy acknowledgment. The linked pages and success state identify Justin Lam and provide `justinlam747@gmail.com` for withdrawal and manual deletion requests. This does not authorize other marketing. Email format is validated, but ownership is **not verified**; `verified_at` remains null. Supabase Auth or a dedicated verification flow should handle future passwords and verification tokens. Before public promotion, configure rate limiting for POST `/api/waitlist`, review the policy drafts and confirm the mailbox and actual retention operations. See [consent wording, owner deletion procedure and launch requirements](database/consent.md). Origin checks and the honeypot do not stop determined automated abuse.

## Owner-only export

Copy `.env.example` to ignored `.env.local`, then enter a server secret locally. Use a separate development project for local writes whenever possible.

```powershell
npm run export:waitlist
```

The script reads the private table in pages and writes ignored `waitlist.csv`, sorted by registration time. Formula-like CSV values are neutralized. Keep this export private. There is no public listing/export endpoint. Use the Supabase dashboard for owner-managed removal requests; the signup server credential intentionally lacks DELETE privileges.

## Local preview and validation

Both public pages show a small loading screen until the Caros fonts and eager images settle; the home page also waits for the finished DitherVeil frame or its fallback. The loader has a six-second escape timeout and respects reduced motion. It adds no artificial minimum wait. The first veil frame skips its reveal intro while the loader is active so visitors do not see the original image swap into dithering.

Builds generate content-hashed font filenames and matching preloads. Fonts are cached for one year with `immutable`; updated font bytes get new URLs. Other static assets revalidate, so CSS and scripts can change on deploy. The local preview mirrors these cache policies. No service worker or signup-data cache is used.

```powershell
npm ci
npm run dev
```

Open `http://127.0.0.1:4175`. Rebuild after source changes. `npm run dev` and `node scripts/preview.mjs` load this folder’s ignored `.env.local` automatically. Enter the project URL and server secret there, then restart the preview after changes. Missing configuration produces a startup warning and a retryable storage error rather than a false success. The success message appears only after the API confirms the signup; it confirms receipt of the request and does not send a confirmation email.

```powershell
npm test
npm run build
npm run test:browser
```

Unit tests exercise signup validation, the Supabase request contract, failure handling, deduplication, and the SQL schema in an embedded PostgreSQL engine (PGlite). They verify UUID defaults, first-record preservation, RLS enablement and denied browser-role access without using the production database. Browser tests use Edge on port 4176, mock signup requests and do not store real emails. Production configuration and a real write must still be verified separately.

## Edit the page

The browser tab title is simply Immersive. The email field offers provider domains after `@`, and `.com`/`.ca`/other common suffixes for custom domains. Suggestions are optional, support pointer/touch and Arrow/Enter/Tab/Escape controls, and never replace typed addresses without a selection. `public/email-validation.js` is shared by the form and server to validate format consistently; it does not verify mailbox existence or ownership.

The home hero mounts React Bits' JavaScript/CSS `DitherVeil` as an isolated React layer behind the static signup. Its source and license are in `components/`; `components/hero.jsx` sets the Bayer pattern, 2px cells, white/gray palette and reveal settings. The user-provided mannequin image is served locally as `public/dither-veil.png` and contained within the hero without cropping, so visitors do not contact an image provider. `npm run build` bundles only the browser entry with esbuild and publishes its CSS and license. React and OGL are pinned in this folder's lockfile.

The veil tracks pointer events on the hero without preventing form interactions. It pauses offscreen and when the tab is hidden, releases GPU resources on unmount, and uses the static background if WebGL 2 is unavailable or its context is lost. Reduced motion disables the canvas and uses a grayscale still. A white center veil keeps signup text readable. Source: [React Bits DitherVeil](https://github.com/DavidHDev/react-bits/tree/main/src/content/Animations/DitherVeil).


The second page, `/features.html`, recreates a sticky feature rail with unnumbered labels and scrolling product images. Open it directly; the home header only shows the brand. `public/features.css` defines the layout; `public/features.js` uses the installed GSAP and ScrollTrigger packages for the active marker and image reveals. Keyboard links, direct section anchors and reduced motion are supported. The build serves both libraries locally from `/vendor/`.

- Hero headline and email signup: `public/index.html`.
- Caros typography, monochrome styling, and responsive single-screen layout: `public/styles.css`.
- Signup confirmation and retries: `public/app.js`.
- Signup validation and private storage: `lib/waitlist.mjs` and `api/waitlist.js`.
- Current logo and icons: `public/branding/`.

The active page has one hero with its email field and submit button directly below the headline. The demo invitation notice and linked Terms of Use and Privacy Policy stay visible below the field. Its inline email field, black signup button and left-aligned notice use the locally served GSAP library for entrance animations, with reduced-motion support and functional controls if GSAP cannot load. `public/terms.html` and `public/privacy.html` contain the policy drafts and use the same loading screen and versioned fonts. Caros regular, medium and bold webfonts are self-hosted in `public/fonts/`, sourced from https://www.cdnfonts.com/caros.font. Obtain the appropriate webfont license from https://www.myfonts.com/collections/caros-font-cretype before public deployment. It loads no video, feature tour, or project gallery. Existing showcase source assets remain available in the repository for future use.
