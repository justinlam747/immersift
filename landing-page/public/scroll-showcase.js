const showcase = document.querySelector('.scroll-showcase');
const stage = showcase.querySelector('.showcase-stage');
const panel = showcase.querySelector('.showcase-end');
const action = showcase.querySelector('.showcase-action');
const collage = showcase.querySelector('.showcase-collage');

action.addEventListener('click', event => {
  event.preventDefault();
  document.querySelector('#waitlist').scrollIntoView();
  const form = document.querySelector('#waitlist-form');
  (form.hidden ? document.querySelector('#signup-success') : document.querySelector('#email')).focus({ preventScroll: true });
});

if (!window.gsap || !window.ScrollTrigger) {
  showcase.classList.add('showcase-static');
} else {
  const { gsap, ScrollTrigger } = window;
  gsap.registerPlugin(ScrollTrigger);
  gsap.matchMedia().add({
    motion: '(prefers-reduced-motion: no-preference)',
    reduced: '(prefers-reduced-motion: reduce)',
  }, context => {
    if (context.conditions.reduced) {
      showcase.classList.add('showcase-static');
      panel.inert = false;
      return () => showcase.classList.remove('showcase-static');
    }
    const cards = [...showcase.querySelectorAll('.showcase-card')];
    showcase.classList.remove('showcase-static');
    panel.inert = true;
    const timeline = gsap.timeline({
      onUpdate() {
        const hidden = this.progress() < .9;
        if (hidden && panel.contains(document.activeElement)) {
          showcase.setAttribute('tabindex', '-1');
          showcase.focus({ preventScroll: true });
        }
        panel.inert = hidden;
      },
      scrollTrigger: {
        trigger: stage, start: 'top top', end: () => `+=${innerHeight * 2.2}`,
        pin: true, scrub: .7, invalidateOnRefresh: true,
      },
    });
    timeline.to(cards, {
      left: '50%', top: '50%', right: 'auto', bottom: 'auto', xPercent: -50, yPercent: -50,
      x: index => (index - 2) * 55, y: index => [5, -28, 0, 22, -12][index],
      rotation: index => (index - 2) * 4, scale: .65,
      duration: 1.25, ease: 'power2.inOut',
    }, 0)
      .to(collage.querySelector('.showcase-name'), { scale: .8, opacity: 0, duration: .8 }, .15)
      .to(collage, { scale: .75, duration: .7, ease: 'power2.inOut' }, .9)
      .fromTo(panel, { y: 0, yPercent: 100 }, { yPercent: 0, duration: 1, ease: 'power2.inOut' }, 1.3)
      .to({}, { duration: .3 });
    return () => { panel.inert = false; showcase.classList.add('showcase-static'); };
  });
}
