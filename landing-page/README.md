# immersift demo waitlist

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

The form posts email, explicit invitation consent, and a hidden honeypot field to `/api/waitlist`. The function validates inputs and origin, bounds input size, and creates `waitlist/<sha256-of-normalized-email>.json` in private storage. Email addresses never appear in filenames, public responses, browser storage, or server logs. Case variants and retries return the same confirmation without overwriting the original record. The success screen appears only after a successful write or a confirmed existing record. Storage failures return a retryable error.

Records contain email, signup date, consent version, and source. There is no public listing/export endpoint, no automatic invitation email, and no claimed demo date. Invite people manually after exporting. Delete a subscriber's record in the private store when they request removal; reply to demo invitation emails is the removal contact described on the page. Adjust that copy if you add a dedicated contact address.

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

Browser tests use installed Edge and an isolated preview on port 4176. They intercept the signup endpoint and do not write real waitlist records. Tests cover mobile overflow, scene loading, menu and modal keyboard controls, feature navigation, forward/reverse pinned scrolling, reduced motion, consent, pending submissions, persistence failures, and retries. Unit tests cover record creation, deduplication, validation, and HTTP guards. A real production storage smoke test is still required after connecting your Vercel store.

## Edit the page

- Copy and sections: `public/index.html`.
- Visual design and responsive layouts: `public/styles.css`.
- Form behavior: `public/app.js`.
- Signup validation/storage contract: `lib/waitlist.mjs` and `api/waitlist.js`.
- App screenshots: `public/showcase/`, captured from the actual editor with sample data using `scripts/capture-showcase.mjs`. This repository-only capture tool needs the main app dependencies and installed Edge; the deployed page needs neither. No provider requests or customer projects are used.
- Spotlight video: `public/showcase/composition-reference.mp4`, a silent four-second reference render from the sample composition. It plays on request using native video controls; it is not an AI-generated result.
- Page interactions: `public/motion.js`. Project cards open keyboard-accessible walkthroughs, and the studio cards support native touch scrolling and arrow controls.
- Scroll tour: the five `steps` in `public/motion.js` share their image, description, readout, and buttons. GSAP ScrollTrigger pins the tour while native scrolling moves through those steps, then releases the page after the final frame. Reverse scroll retraces the steps. The buttons move to the corresponding scroll position. Reduced motion and viewports shorter than 600px use manual step buttons without pinning. Without GSAP, the same buttons work as a static image tour.
- Motion libraries ship locally from installed dependencies. All content and the signup form remain visible if the motion library fails to load.

The layout follows the supplied FLITE product-page reference: split composition hero, three project cards, a cinematic scene, horizontal studio cards, a dark capability list, a pinned image tour, roadmap, workflow spotlight, centered FAQs, split signup, and dark footer. Typography uses the device’s Apple-inspired system font stack; no external font requests are required. The white, graphite, and orange palette stays consistent with immersift.

Images are editor captures, not examples of generated AI video. The composition, animation, camera capture, body performance, director, object library, and saved-project descriptions reflect existing app capabilities. New Take/Generated/Object workflow UI is labeled **in development**, and contact/grabbing/deformation is labeled **experimental**. The page makes no launch-date, customer, testimonial, or YC-affiliation claims.

The sample scenes use the [Quaternius Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html) CC0 model documented in the main project's `public/models/SOURCE.md`.
