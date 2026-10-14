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
