import { isValidEmail } from './email-validation.js';

const providers = ['gmail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'shaw.ca', 'live.com', 'proton.me'];
const endings = ['com', 'ca', 'net', 'org', 'co'];

export function getEmailSuggestions(value) {
  const parts = value.trim().split('@');
  if (parts.length !== 2 || !parts[0] || /\s/.test(value)) return [];
  const [name, rawDomain] = parts;
  const domain = rawDomain.toLowerCase();
  if (!isValidEmail(`${name}@example.com`) || providers.includes(domain)) return [];
  const matches = providers.filter(provider => provider.startsWith(domain));
  if (matches.length) return matches.slice(0, 6).map(provider => `${name}@${provider}`);
  // Don't invent provider variants such as gmail.ca or outlook.org.
  if (providers.some(provider => domain.split('.')[0] === provider.split('.')[0])) return [];
  const dot = domain.lastIndexOf('.');
  const stem = dot === -1 ? domain : domain.slice(0, dot);
  const ending = dot === -1 ? '' : domain.slice(dot + 1);
  if (isValidEmail(value) && endings.includes(ending)) return [];
  return endings.filter(suffix => suffix.startsWith(ending))
    .map(suffix => `${name}@${stem}.${suffix}`)
    .filter(isValidEmail).slice(0, 6);
}

export function setupEmailSuggestions(input, list) {
  let suggestions = [];
  let active = -1;

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function render() {
    suggestions = getEmailSuggestions(input.value);
    active = -1;
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren(...suggestions.map((value, index) => {
      const option = document.createElement('li');
      option.id = `email-domain-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.dataset.index = String(index);
      option.textContent = value;
      return option;
    }));
    if (!suggestions.length) { close(); return; }
    const rect = input.getBoundingClientRect();
    const below = innerHeight - rect.bottom;
    list.dataset.placement = below < 240 && rect.top > below ? 'above' : 'below';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function select(index) {
    if (!suggestions[index]) return;
    input.value = suggestions[index];
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }

  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      if (!list.hidden) event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (list.hidden) render();
      if (list.hidden) return;
      event.preventDefault();
      active = event.key === 'ArrowDown' ? (active + 1) % suggestions.length : active <= 0 ? suggestions.length - 1 : active - 1;
      [...list.children].forEach((option, index) => option.setAttribute('aria-selected', String(index === active)));
      input.setAttribute('aria-activedescendant', list.children[active].id);
      list.children[active].scrollIntoView({ block: 'nearest' });
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !list.hidden && active >= 0) {
      if (event.key === 'Enter') event.preventDefault();
      select(active);
    }
  });
  // Keep DOM focus on the email input so mouse and touch selection do not blur it.
  list.addEventListener('pointerdown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const option = event.target.closest('[role="option"]');
    if (option) select(Number(option.dataset.index));
  });
  return { close };
}
