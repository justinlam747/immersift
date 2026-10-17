const form = document.querySelector('#waitlist-form');
const status = document.querySelector('#form-status');
const submit = form.querySelector('button[type=submit]');
const submitLabel = document.querySelector('#submit-label');
const success = document.querySelector('#signup-success');
const email = document.querySelector('#email');
function clearError() {
  email.removeAttribute('aria-invalid');
  email.placeholder = 'Enter your email';
  status.textContent = '';
}
function showError(message) {
  email.focus();
  email.setAttribute('aria-invalid', 'true');
  email.placeholder = message;
  status.textContent = message;
}
email.addEventListener('input', clearError);
email.addEventListener('focus', clearError);
email.addEventListener('pointerdown', clearError);
email.addEventListener('keydown', clearError);
const motion = window.gsap?.matchMedia();
motion?.add('(prefers-reduced-motion: no-preference)', () => {
  const gsap = window.gsap;
  gsap.from(['.email-row', '.signup-notice', '#waitlist-form .policy-note'], {
    y: 10, opacity: 0, duration: .6, stagger: .08, ease: 'power3.out', clearProps: 'all',
  });
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  if (!email.validity.valid) {
    showError('Check your email.');
    return;
  }
  submit.disabled = true;
  submitLabel.textContent = 'Saving your spot…';
  form.setAttribute('aria-busy', 'true');
  clearError();
  const data = new FormData(form);
  try {
    const response = await fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: data.get('email'), consent: true, consentVersion: 'demo-waitlist-submit-v4', website: data.get('website') }),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      throw new Error('Signup failed');
    }
    form.reset();
    form.hidden = true;
    success.hidden = false;
    success.focus();
  } catch {
    showError('Please try again.');
  } finally {
    submit.disabled = false;
    submitLabel.textContent = 'Join waitlist';
    form.removeAttribute('aria-busy');
  }
});

document.querySelector('#another-email').addEventListener('click', () => {
  success.hidden = true;
  form.hidden = false;
  clearError();
  document.querySelector('#email').focus();
});
