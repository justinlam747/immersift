const form = document.querySelector('#waitlist-form');
const status = document.querySelector('#form-status');
const submit = form.querySelector('button[type=submit]');
const submitLabel = document.querySelector('#submit-label');
const success = document.querySelector('#signup-success');

const menu = document.querySelector('.pill-menu');
const menuToggle = menu.querySelector('.menu-toggle');
const menuLinks = menu.querySelector('.menu-links');
function setMenuOpen(open, restoreFocus = false) {
  menu.classList.toggle('is-open', open);
  menuToggle.setAttribute('aria-expanded', String(open));
  menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  menuLinks.inert = !open;
  if (restoreFocus) menuToggle.focus();
}
menuToggle.addEventListener('click', () => setMenuOpen(menuToggle.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) setMenuOpen(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menuToggle.getAttribute('aria-expanded') === 'true') setMenuOpen(false, true);
});
menuLinks.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  event.preventDefault();
  setMenuOpen(false);
  document.querySelector(link.hash).scrollIntoView();
  if (link.hash === '#waitlist') {
    (form.hidden ? success : document.querySelector('#email')).focus();
  } else {
    const main = document.querySelector('#main');
    main.setAttribute('tabindex', '-1');
    main.focus();
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled || !form.reportValidity()) return;
  submit.disabled = true;
  submitLabel.textContent = 'Saving your spot…';
  form.setAttribute('aria-busy', 'true');
  status.textContent = '';
  const data = new FormData(form);
  try {
    const response = await fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Joining the waitlist requests a demo invitation for this email.
      body: JSON.stringify({ email: data.get('email'), consent: true, website: data.get('website') }),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      throw new Error(result?.error?.message || 'We couldn’t save your signup. Please try again in a moment.');
    }
    form.reset();
    form.hidden = true;
    success.hidden = false;
    success.focus();
  } catch (cause) {
    status.textContent = cause.name === 'TimeoutError'
      ? 'The connection took too long. Please try again; your email will only be added once.'
      : cause instanceof TypeError ? 'Please check your connection and try again.' : cause.message;
  } finally {
    submit.disabled = false;
    submitLabel.textContent = 'Join waitlist';
    form.removeAttribute('aria-busy');
  }
});

document.querySelector('#another-email').addEventListener('click', () => {
  success.hidden = true;
  form.hidden = false;
  status.textContent = '';
  document.querySelector('#email').focus();
});
