const links = [...document.querySelectorAll('.feature-rail a')];
const sections = links.map(link => document.querySelector(link.hash));
const marker = document.querySelector('.rail-marker');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const gsap = window.gsap;
let active = -1;
function select(index, animate = true) {
  if (index === active) return;
  active = index;
  links.forEach((link, i) => {
    if (i === index) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  const y = links[index].offsetTop;
  if (gsap) gsap.to(marker, { y, duration: animate && !reducedMotion.matches ? .45 : 0, ease: 'power3.out', overwrite: true });
  else marker.style.transform = `translateY(${y}px)`;
}
function update() {
  let index = 0;
  sections.forEach((section, i) => {
    if (section.getBoundingClientRect().top <= innerHeight * .4) index = i;
  });
  select(index);
}
select(0, false);
links.forEach((link, index) => link.addEventListener('click', event => {
  event.preventDefault();
  const section = sections[index];
  section.scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth', block: 'start' });
  history.replaceState(null, '', link.hash);
  section.setAttribute('tabindex', '-1');
  section.focus({ preventScroll: true });
  select(index);
}));
if (gsap && window.ScrollTrigger) {
  gsap.registerPlugin(window.ScrollTrigger);
  window.ScrollTrigger.create({ start: 0, end: 'max', onUpdate: update, onRefresh: update });
  const media = gsap.matchMedia();
  media.add('(prefers-reduced-motion: no-preference)', () => {
    sections.forEach(section => {
      gsap.from(section.querySelector('figure'), {
        y: 36, opacity: .4, duration: .85, ease: 'power3.out',
        scrollTrigger: { trigger: section, start: 'top 90%', toggleActions: 'play none none reverse' },
      });
    });
  });
} else {
  window.addEventListener('scroll', update, { passive: true });
}
reducedMotion.addEventListener('change', () => {
  if (gsap) gsap.killTweensOf(marker);
  const index = active;
  active = -1;
  select(index, false);
});
update();
