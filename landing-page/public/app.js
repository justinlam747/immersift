const form = document.querySelector('#waitlist-form');
const status = document.querySelector('#form-status');
const submit = form.querySelector('button[type=submit]');
const submitLabel = document.querySelector('#submit-label');
const success = document.querySelector('#signup-success');
const email = document.querySelector('#email');
const consent = document.querySelector('#consent');
form.addEventListener('input', () => {
  email.removeAttribute('aria-invalid');
  status.textContent = '';
});
const motion = window.gsap?.matchMedia();
motion?.add('(prefers-reduced-motion: no-preference)', context => {
  const gsap = window.gsap;
  gsap.from(['.email-row', '.signup-consent', '.privacy-note'], {
    y: 10, opacity: 0, duration: .6, stagger: .08, ease: 'power3.out', clearProps: 'all',
  });
  const checkbox = document.querySelector('#consent');
  const box = document.querySelector('.consent-box');
  context.add('animateCheck', () => gsap.fromTo(box, { scale: .86 }, { scale: 1, duration: .35, ease: 'back.out(2)', overwrite: true, clearProps: 'transform' }));
  const animateCheck = context.animateCheck;
  checkbox.addEventListener('change', animateCheck);
  return () => checkbox.removeEventListener('change', animateCheck);
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  if (!email.validity.valid) {
    status.textContent = 'Enter a valid email address.';
    email.setAttribute('aria-invalid', 'true');
    email.focus();
    return;
  }
  if (!consent.checked) {
    status.textContent = 'Please agree to receive your demo invitation.';
    consent.focus();
    return;
  }
  submit.disabled = true;
  submitLabel.textContent = 'Saving your spot…';
  form.setAttribute('aria-busy', 'true');
  status.textContent = '';
  const data = new FormData(form);
  try {
    const response = await fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: data.get('email'), consent: data.get('consent') === 'on', consentVersion: 'demo-waitlist-checkbox-v3', website: data.get('website') }),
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
