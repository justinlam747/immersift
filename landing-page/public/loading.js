(() => {
  document.documentElement.classList.add('is-loading');
  let resolveVisual;
  const visual = new Promise(resolve => { resolveVisual = resolve; });
  document.addEventListener('immersive:visual-ready', resolveVisual, { once: true });
  const reveal = () => {
    if (!document.documentElement.classList.contains('is-loading')) return;
    document.documentElement.classList.remove('is-loading');
    clearTimeout(timeout);
    document.dispatchEvent(new Event('immersive:page-ready'));
  };
  // Never trap visitors when a font, image or renderer fails.
  const timeout = setTimeout(reveal, 6000);
  document.addEventListener('DOMContentLoaded', async () => {
    const fonts = document.fonts ? Promise.allSettled([
      document.fonts.load('400 16px Caros'), document.fonts.load('500 16px Caros'), document.fonts.load('600 16px Caros'),
    ]) : Promise.resolve();
    const images = [...document.images].filter(image => image.loading !== 'lazy')
      .map(image => image.decode().catch(() => {}));
    await Promise.allSettled([fonts, ...images, document.querySelector('#dither-hero') ? visual : Promise.resolve()]);
    reveal();
  });
})();
