# Landing page lessons

- Isometric painter order needs semantic layers for broad supporting surfaces.
  Average part depth can paint a floor over objects standing on it; render the
  base first, then the set, rails, and moving camera, with depth sorting per layer.
- Keep native range input values tied to the requested target during easing.
  Writing intermediate animation values back can lose successive keyboard input.
  Derive `aria-valuetext` from the control value; visual readouts can follow motion.
- Share take duration and position sampling between geometry and readouts so
  motion, controls, and accessible descriptions cannot drift apart.
- Bring the mechanism into view before asserting playback in browser tests;
  native keyboard focus can scroll its controls separately from the figure.
- A pinned image tour must keep button selection and native scroll on the same
  step. Move the document to the selected step so reverse scrolling does not jump
  back; verify the page releases after the final image and offer an unpinned
  fallback for reduced motion and short viewports.
- Anchor signup links to the form panel itself. On mobile, an image stacked above
  the form can leave the inputs far below the viewport when linking to the outer
  section; check the destination at the smallest supported screen size.
- Use `object-fit: contain` for app screenshots whose controls explain a feature.
  A full-bleed crop can hide the very camera or timeline controls being described.
- Capture real app UI with isolated, deterministic fixtures, and label screenshots
  of unfinished tools as development previews. This keeps showcase assets honest
  without depending on private projects or paid generation services.
- When changing consent wording or replacing automatic consent with a checkbox,
  require the client's consent version on the server. Reject stale forms instead
  of recording old wording as the latest consent, and preserve prior records.
- Keep deletion promises scoped to the data actually collected and the process
  available. A waitlist entry is not a product account; deleting its database row
  does not establish deletion from exports, mailing tools, or backups.
- Style custom checkboxes around a real native input so required validation,
  keyboard toggling, and label activation remain intact. Mirror focus visibly and
  restore the native control in forced-colors mode.
- Register GSAP event animations through the match-media context and remove
  listeners in its cleanup. This lets a live reduced-motion change revert active
  tweens as well as entrance animations; keep the form usable without GSAP.
- Mount decorative WebGL as an optional layer over independent static content.
  Keep the form usable when graphics fail, unmount on live reduced-motion changes,
  and stop animation frames when offscreen, hidden, or the context is lost.
- Prevent first-load font and visual flashes with a readiness gate that waits for
  the actual font weights, eager images, and optional renderer readiness. Always
  include a bounded escape timeout so failed assets cannot hide the page forever.
- Give immutable caching only to content-addressed assets, and rewrite font
  preloads and stylesheet URLs to the same hashed filenames during the build.
  This preserves repeat-visit caching without retaining stale assets after deploys.
- When removing a consent checkbox, state the specific email request beside the
  submit action separately from acceptance of terms and acknowledgment of the
  privacy notice. Linked policies alone do not explain what signup authorizes.
- When presenting signup errors inside the email field, preserve its value for
  retry and use an accessible overlay rather than replacing user input. Clear the
  overlay on editing, keep failures generic, and avoid moving consent text.
- Browser autofill can override transparent text colors. Hide the input's paint
  with opacity during an overlaid error, preserving its value and pointer target;
  cover autofill explicitly in browser regression tests.
- An existing database schema does not prove that a running signup endpoint can
  persist entries. Load local credentials explicitly at preview startup, warn
  when they are missing, and show success only after the API confirms storage.
