# Immersive demo waitlist

A standalone landing page for Vercel. This folder is its own project; deploying it does not expose the editor, its API keys, saved scenes, or local server. It has a static frontend and one Node.js signup function with durable **private** Vercel Blob storage.

## Deploy to Vercel

1. Import this Git repository into Vercel as a new project. Set **Root Directory** to `landing-page`, **Framework Preset** to Other, **Build Command** to `npm run build`, and **Output Directory** to `dist`. `vercel.json` already declares these defaults.
2. In the project's **Storage** tab, create a **Blob** store with **Private** access. Connect it to the project for Production. Use a separate store for Preview/Development if you want to keep test signups out of the real waitlist. Keep the default environment variable names. The SDK supports Vercel's connected-store OIDC credentials and the `BLOB_READ_WRITE_TOKEN` fallback.
3. Redeploy after connecting storage so the function receives its credentials. Submit a test signup on the deployed page and confirm a JSON record appears in the store's `waitlist/` folder. Repeat the same email: there should still be one record. Remove the test record through the storage dashboard.
4. Add your domain in Vercel's project settings when ready. Check Deployment Protection settings so intended public visitors can reach the production landing page.

Alternatively, deploy from this folder with the Vercel CLI using `npx vercel`, connect the private store in the dashboard, then run `npx vercel --prod`. The source folder and API must be deployed together; uploading only `dist` will not collect signups.

Official setup references: [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json), [Blob store setup and authentication](https://vercel.com/docs/vercel-blob/using-blob-sdk).

No Vercel account was connected or deployed by the local build. Storage usage is subject to your Vercel plan. The page requires no app/provider keys.

## How signups work

Submitting the “Join waitlist” form requests a demo invitation. The form posts email, this invitation request, and a hidden honeypot field to `/api/waitlist`. The function validates inputs and origin, bounds input size, and creates `waitlist/<sha256-of-normalized-email>.json` in private storage. Email addresses never appear in filenames, public responses, browser storage, or server logs. Case variants and retries return the same confirmation without overwriting the original record. The success screen appears only after a successful write or a confirmed existing record. Storage failures return a retryable error.

Records contain email, signup date, consent version, and source. New records use `demo-waitlist-submit-v2` to distinguish the Join waitlist submission from the earlier checkbox flow; existing records remain unchanged. There is no public listing/export endpoint, no automatic invitation email, and no claimed demo date. Invite people manually after exporting. Delete a subscriber's record in the private store when they request removal; honor removal requests received by reply to demo invitation emails.

The honeypot and origin checks reduce simple form abuse; they do not verify email ownership or prevent determined automated signups. Before promoting the page broadly, configure Vercel Firewall rate limiting for POST `/api/waitlist` appropriate to your audience. Add email verification if you need a confirmed-address mailing list. Do not use an in-memory limiter in a serverless function as a durable limit.

## Export your waitlist

From this folder, install dependencies with `npm ci`. Copy `.env.example` to `.env.local` and put the **private store's** read-write token there locally (never commit it). Then:

```powershell
npm run export:waitlist
```

This owner-only local script reads all pages of private records and writes `waitlist.csv`, ordered by signup date. The export is ignored by Git. It escapes CSV cells and neutralizes spreadsheet formulas. Keep the token and CSV private. Individual records can also be inspected/downloaded in Vercel's Storage dashboard. Exporting does not send emails or remove records.

## Local preview and validation

```powershell
npm ci
npm run dev
```

Open `http://127.0.0.1:4175`. Without Blob credentials, local form submissions deliberately show a storage error. For real local writes use a separate development store, run `npm run build`, then `node --env-file=.env.local scripts/preview.mjs`. Never put Blob credentials in `public/` or a frontend variable. The preview serves `dist/` and applies the production security headers; rebuild after editing source files.

```powershell
npm test
npm run build
npm run test:browser
```

Browser tests use installed Edge and an isolated preview on port 4176. They intercept the signup endpoint and do not write real waitlist records. Tests cover a single-screen hero at desktop and mobile sizes, the email box and submit button staying in view, logo loading, the absence of supporting copy, native email validation, pending submissions, persistence failures, and retries. Unit tests cover record creation, deduplication, validation, and HTTP guards. A real production storage smoke test is still required after connecting your Vercel store.

## Edit the page

Below the centered home hero, `public/scroll-showcase.js` uses GSAP and ScrollTrigger to pin a floating product-image collage, gather the cards, and slide a white invitation panel into view. Scroll reverses the sequence. Reduced motion and missing animation libraries use a static, readable layout. The invitation returns focus to the existing signup form. Visual reference: https://www.awwwards.com/inspiration/scroll-animation-made-with-gsap-1.

The second page, `/features.html`, recreates a sticky feature rail with unnumbered labels and scrolling product images. Open it directly; the home header only shows the brand. `public/features.css` defines the layout; `public/features.js` uses the installed GSAP and ScrollTrigger packages for the active marker and image reveals. Keyboard links, direct section anchors and reduced motion are supported. The build serves both libraries locally from `/vendor/`.

- Hero headline and email signup: `public/index.html`.
- Caros typography, monochrome styling, and responsive single-screen layout: `public/styles.css`.
- Signup confirmation and retries: `public/app.js`.
- Signup validation and private storage: `lib/waitlist.mjs` and `api/waitlist.js`.
- Current logo and icons: `public/branding/`.

The active page has one hero with its email field and submit button directly below the headline. Caros regular, medium and bold webfonts are self-hosted in `public/fonts/`, sourced from https://www.cdnfonts.com/caros.font. Obtain the appropriate webfont license from https://www.myfonts.com/collections/caros-font-cretype before public deployment. It loads no animation library, video, feature tour, or project gallery. Existing showcase source assets remain available in the repository for future use.
