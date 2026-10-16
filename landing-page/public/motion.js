const menuButton = document.querySelector('#menu-toggle');
const menu = document.querySelector('#site-menu');
function closeMenu(restoreFocus = false) {
  menu.hidden = true;
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.setAttribute('aria-label', 'Open menu');
  if (restoreFocus) menuButton.focus();
}
menuButton.addEventListener('click', () => {
  const open = menu.hidden;
  menu.hidden = !open;
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
});
menu.addEventListener('click', event => { if (event.target.closest('a')) closeMenu(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) closeMenu(true);
});
document.addEventListener('click', event => {
  if (!menu.hidden && !event.target.closest('.header')) closeMenu();
});

const projects = {
  compose: {
    title: 'Start with a scene.',
    description: 'The composition is the starting point. Save a take, prepare a reference render, then explore your creative direction in the workflow. This is a real sample project; the new workflow interface shown here is in development.',
    image: 'project-workflow.png',
    alt: 'Development preview of the workflow canvas with a scene take, an object, and final output.',
    steps: ['Arrange the scene. Place characters, objects, and cameras in a shared 3D composition.', 'Save the take. Bring the composition and its movement into a reference render.', 'Explore the direction. Generate variations, compare results, and assemble your selected takes.'],
  },
  performance: {
    title: 'Make it move.',
    description: 'A performance gives the scene its rhythm. Start with an animation clip, pose the character yourself, or record body movement. Keep the timing editable before you prepare the take for generation.',
    image: 'timeline.png',
    alt: 'Character animation, joint poses, and editable tracks in the scene timeline.',
    steps: ['Choose the performance. Use a bundled motion clip or capture your movement onto a character.', 'Refine the timing. Adjust joint poses, keyframes, easing, and animation tracks.', 'Carry it into the take. Render a motion guide and add your appearance references and direction.'],
  },
  camera: {
    title: 'Find your angle.',
    description: 'Move through the scene like a camera operator. Pair an iPhone to capture a handheld camera take, or work with the desktop camera. Preview the movement alongside your composition before you generate.',
    image: 'phone-camera.png',
    alt: 'The iPhone camera capture panel and camera controls in immersift.',
    steps: ['Frame the composition. Position the camera, follow a character, or orbit the action.', 'Record a move. Capture an iPhone camera take, pause and resume, and scale the movement.', 'Choose your shot. Preview the take and use the camera movement in your reference render.'],
  },
};
const dialog = document.querySelector('#project-dialog');
let projectOpener;
document.querySelectorAll('[data-project]').forEach(button => {
  button.addEventListener('click', () => {
    const project = projects[button.dataset.project];
    document.querySelector('#project-title').textContent = project.title;
    document.querySelector('#project-description').textContent = project.description;
    const image = document.querySelector('#project-image');
    image.src = `/showcase/${project.image}`;
    image.alt = project.alt;
    document.querySelector('#project-steps').replaceChildren(...project.steps.map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));
    projectOpener = button;
    dialog.showModal();
    document.documentElement.classList.add('dialog-open');
  });
});
dialog.addEventListener('close', () => {
  document.documentElement.classList.remove('dialog-open');
  projectOpener?.focus({ preventScroll: true });
});
document.querySelector('#close-project').addEventListener('click', () => dialog.close());
document.querySelector('#project-cta').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => {
  const bounds = dialog.getBoundingClientRect();
  if (event.target === dialog && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) dialog.close();
});

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const featureTrack = document.querySelector('#feature-track');
const featurePrev = document.querySelector('#feature-prev');
const featureNext = document.querySelector('#feature-next');
function syncFeatureButtons() {
  featurePrev.disabled = featureTrack.scrollLeft < 2;
  featureNext.disabled = featureTrack.scrollLeft >= featureTrack.scrollWidth - featureTrack.clientWidth - 2;
}
function moveFeature(direction) {
  const card = featureTrack.querySelector('.feature-card');
  featureTrack.scrollBy({ left: direction * (card.getBoundingClientRect().width + parseFloat(getComputedStyle(featureTrack).gap)), behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}
featurePrev.addEventListener('click', () => moveFeature(-1));
featureNext.addEventListener('click', () => moveFeature(1));
featureTrack.addEventListener('scroll', syncFeatureButtons, { passive: true });
window.addEventListener('resize', syncFeatureButtons);
syncFeatureButtons();

const steps = [
  { title: 'Set the scene.', label: 'Composition', image: 'scene-editor.png', alt: 'Build the composition in the 3D scene editor.', description: 'Start with a world. Place your characters, arrange the props, and find a composition that feels right.' },
  { title: 'Make your move.', label: 'Animation & performance', image: 'timeline.png', alt: 'Refine character poses and movement in the animation timeline.', description: 'A pose. A performance. A change of pace. Bring your scene to life, with timing you can come back and refine.' },
  { title: 'Find your angle.', label: 'Camera capture', image: 'phone-camera.png', alt: 'Capture a handheld camera take using the iPhone companion.', description: 'Move the camera yourself. Record a handheld iPhone take, preview the movement, and see the scene from a new perspective.' },
  { title: 'Explore the take.', label: 'Workflow preview · In development', image: 'project-workflow.png', alt: 'Development preview of takes, objects, and final output on the workflow canvas.', description: 'Bring your scene into a take. Add your references and direction, explore variations, and choose the moments you want to keep. New workflow shown in development.' },
  { title: 'See what’s next.', label: 'Interactions · Experimental', image: 'interactions.png', alt: 'An experimental character and object interaction in immersift.', description: 'We’re exploring a more physical kind of performance. Contact, grabbing, and objects that respond to you. Early experiments, still in development.' },
];
const tour = document.querySelector('#tour');
const tourImage = document.querySelector('#tour-image');
const tourPrev = document.querySelector('#tour-prev');
const tourNext = document.querySelector('#tour-next');
let stepIndex = 0;
let tourTrigger;
function setStep(index, animate = false) {
  if (index === stepIndex) return;
  stepIndex = index;
  const step = steps[index];
  tour.dataset.step = String(index);
  tourImage.src = `/showcase/${step.image}`;
  tourImage.alt = step.alt;
  document.querySelector('#tour-title').textContent = step.title;
  document.querySelector('#tour-description').textContent = step.description;
  document.querySelector('#tour-image-label').textContent = step.label;
  document.querySelector('#tour-count').textContent = `0${index + 1} / 0${steps.length}`;
  tourPrev.disabled = index === 0;
  tourNext.disabled = index === steps.length - 1;
  if (animate && window.gsap && !reducedMotion.matches) {
    gsap.fromTo(tourImage, { yPercent: 7, opacity: .4 }, { yPercent: 0, opacity: 1, duration: .65, ease: 'power3.out', overwrite: true });
  }
}
function moveStep(direction) {
  const index = Math.max(0, Math.min(steps.length - 1, stepIndex + direction));
  if (tourTrigger) {
    // The image and document scroll share the same step, so reversing scroll
    // resumes from the selection instead of jumping back to an earlier frame.
    window.scrollTo({ top: tourTrigger.start + (tourTrigger.end - tourTrigger.start) * index / (steps.length - 1), behavior: 'instant' });
  }
  setStep(index, true);
}
tourPrev.addEventListener('click', () => moveStep(-1));
tourNext.addEventListener('click', () => moveStep(1));

if (window.gsap && window.ScrollTrigger) {
  gsap.registerPlugin(ScrollTrigger);
  gsap.matchMedia().add('(prefers-reduced-motion: no-preference) and (min-height: 600px)', () => {
    tour.classList.add('is-pinned');
    tourTrigger = ScrollTrigger.create({
      trigger: tour,
      pin: tour.querySelector('.tour-shell'),
      start: 'top top',
      end: () => `+=${innerHeight * (steps.length - 1)}`,
      pinSpacing: true,
      anticipatePin: 1,
      invalidateOnRefresh: true,
      onUpdate: self => setStep(Math.round(self.progress * (steps.length - 1)), true),
    });
    gsap.from('.hero-copy > *', { y: 22, opacity: 0, duration: 1, stagger: .08, ease: 'power3.out', clearProps: 'all' });
    gsap.from('.hero-visual', { y: 35, opacity: 0, duration: 1.2, ease: 'power3.out', clearProps: 'all' });
    for (const selector of ['.section-topline', '.studio-intro', '.details-heading', '.roadmap-heading', '.spotlight-heading']) {
      gsap.from(selector, { y: 30, opacity: 0, duration: .85, ease: 'power3.out', scrollTrigger: { trigger: selector, start: 'top 90%', once: true }, clearProps: 'all' });
    }
    return () => {
      tourTrigger = undefined;
      tour.classList.remove('is-pinned');
    };
  });
  window.addEventListener('load', () => ScrollTrigger.refresh(), { once: true });
}
