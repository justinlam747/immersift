import { isValidEmail, normalizeEmail } from './email-validation.js';
import { setupEmailSuggestions } from './email-suggestions.js';

const form = document.querySelector('#waitlist-form');
const status = document.querySelector('#form-status');
const submit = form.querySelector('button[type=submit]');
const submitLabel = document.querySelector('#submit-label');
const success = document.querySelector('#signup-success');
const email = document.querySelector('#email');
const emailSuggestions = setupEmailSuggestions(email, document.querySelector('#email-suggestions'));
function clearError() {
  email.removeAttribute('aria-invalid');
  email.placeholder = 'Enter your email';
  status.textContent = '';
}
function showError(message) {
  email.focus();
  emailSuggestions.close();
  email.setAttribute('aria-invalid', 'true');
  email.placeholder = message;
  status.textContent = message;
}
email.addEventListener('input', clearError);
email.addEventListener('focus', clearError);
email.addEventListener('pointerdown', clearError);
email.addEventListener('keydown', clearError);
const motion = window.gsap?.matchMedia();
const formText = [...form.querySelectorAll('.email-row, .signup-notice, .policy-note')];
const successText = [...success.children];
let introPlayed = false;
let animateSignup = () => {};
motion?.add('(prefers-reduced-motion: no-preference)', context => {
  const gsap = window.gsap;
  const settled = { y: 0, opacity: 1, ease: 'power3.out', clearProps: 'transform,opacity' };
  context.add('intro', () => {
    if (introPlayed) return;
    introPlayed = true;
    gsap.timeline()
      .fromTo('.hero-word', { y: 12, opacity: 0 }, { ...settled, duration: .65, stagger: .045 })
      .fromTo(form.hidden ? successText : formText, { y: 6, opacity: 0 }, { ...settled, duration: .4, stagger: .06 }, .2);
  });
  context.add('showSignup', () => {
    // A quick retry can interrupt an entrance; always start from a clean state.
    gsap.killTweensOf([...formText, ...successText]);
    gsap.set([...formText, ...successText], { clearProps: 'transform,opacity' });
    gsap.fromTo(form.hidden ? successText : formText, { y: 6, opacity: 0 }, { ...settled, duration: .35, stagger: .045 });
  });
  animateSignup = context.showSignup;
  if (document.documentElement.classList.contains('is-loading')) {
    document.addEventListener('immersive:page-ready', context.intro, { once: true });
  } else {
    context.intro();
  }
  return () => {
    document.removeEventListener('immersive:page-ready', context.intro);
    animateSignup = () => {};
  };
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  emailSuggestions.close();
  email.value = normalizeEmail(email.value);
  if (!isValidEmail(email.value)) {
    showError('Check your email.');
    return;
  }
  submit.disabled = true;
  submitLabel.textContent = 'Joining…';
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
    animateSignup();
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
  animateSignup();
});
