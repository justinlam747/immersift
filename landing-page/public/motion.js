// GSAP is local to the deployment. Content stays visible if it cannot load.
const motion = window.gsap;
if (motion && window.ScrollTrigger) {
  motion.registerPlugin(window.ScrollTrigger);
  const media = motion.matchMedia();
  media.add('(prefers-reduced-motion: no-preference)', () => {
    motion.from('.hero-enter', { y: 20, opacity: 0, duration: .8, stagger: .075, ease: 'power3.out', clearProps: 'transform,opacity' });
    motion.from('.hero-figure', { y: 18, opacity: 0, duration: 1, delay: .18, ease: 'power3.out', clearProps: 'transform,opacity' });
    for (const element of document.querySelectorAll('[data-reveal]')) {
      // Only animate already intersecting elements; unseen content stays readable
      // when someone jumps to an anchor, uses Find, prints, or has script failures.
      window.ScrollTrigger.create({
        trigger: element, start: 'top 94%', once: true,
        onEnter: () => motion.fromTo(element, { y: 22, opacity: .45 }, { y: 0, opacity: 1, duration: .7, ease: 'power3.out', clearProps: 'transform,opacity' }),
      });
    }
  });
  window.addEventListener('pagehide', event => { if (!event.persisted) media.revert(); });
}

const workflows = {
  compose: { title: 'Everything in its place.', description: 'Arrange characters and props in 3D. Adjust the framing until the scene matches your idea.' },
  animate: { title: 'Every move, on your terms.', description: 'Edit camera and character tracks. Move keyframes and refine the timing of the take.' },
  generate: { title: 'Give the shot its character.', description: 'Add creative direction and appearance references. Your scene supplies the motion guide for AI video generation.' },
};
const still = matchMedia('(prefers-reduced-motion: reduce)');
const viewport = document.querySelector('.workspace-viewport');
const cursor = document.querySelector('.timeline-cursor');
let cameraTween;
for (const button of document.querySelectorAll('[data-workflow]')) {
  button.addEventListener('click', () => {
    const step = button.dataset.workflow;
    for (const choice of document.querySelectorAll('[data-workflow]')) choice.setAttribute('aria-pressed', String(choice === button));
    document.querySelector('#workflow-heading').textContent = workflows[step].title;
    document.querySelector('#workflow-description').textContent = workflows[step].description;
    document.querySelector('#direction-preview').hidden = step !== 'generate';
    cameraTween?.kill();
    if (motion) motion.set(cursor, { clearProps: 'transform' });
    if (step === 'animate' && motion && !still.matches) {
      cameraTween = motion.to(cursor, { x: 65, duration: 1.5, ease: 'power2.inOut', yoyo: true, repeat: 1 });
    }
    viewport.dataset.workflow = step;
  });
}
still.addEventListener('change', () => { if (still.matches) { cameraTween?.kill(); if (motion) motion.set(cursor, { clearProps: 'transform' }); } });
