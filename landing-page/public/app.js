const form = document.querySelector('#waitlist-form');
const status = document.querySelector('#form-status');
const submit = form.querySelector('button[type=submit]');
const submitLabel = document.querySelector('#submit-label');
const success = document.querySelector('#signup-success');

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
      body: JSON.stringify({ email: data.get('email'), consent: data.get('consent') === 'on', website: data.get('website') }),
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
    submitLabel.textContent = 'Save my spot';
    form.removeAttribute('aria-busy');
  }
});

document.querySelector('#another-email').addEventListener('click', () => {
  success.hidden = true;
  form.hidden = false;
  status.textContent = '';
  document.querySelector('#email').focus();
});

// Opening the disclosure makes the anchored privacy explanation immediately readable.
document.querySelector('a[href="#privacy"]').addEventListener('click', () => {
  document.querySelector('#privacy').open = true;
});
