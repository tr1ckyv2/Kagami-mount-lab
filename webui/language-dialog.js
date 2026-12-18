// SPDX-License-Identifier: MIT
import { html, render } from './assets/preact.js';
import { LANGUAGE_OPTIONS } from './i18n.js';

const lists = new WeakMap();
const themeLists = new WeakMap();
const pending = new WeakSet();

function prepareOptions(body, options, cache) {
  let cached = cache.get(body);
  if (!cached) {
    const list = body.ownerDocument.createElement('div');
    list.className = 'radio-list';
    render(html`${options.map(option => html`<label class="radio-option"><span
      class="row-copy"><strong>${option.label}</strong></span><input type="radio" name="value"
      value=${option.value} /></label>`)}`, list);
    const radios = new Map(Array.from(list.querySelectorAll('input'), input => [input.value, input]));
    cached = { list, radios, autofocus: null };
    cache.set(body, cached);
  }
  return cached;
}

// Only prebuild detached nodes when Settings is idle. Do not make unrelated
// routes pay for the picker, or attach/focus anything before the user opens it.
export function scheduleLanguageOptions(body, isCurrent) {
  const window = body.ownerDocument.defaultView;
  if (!window?.requestIdleCallback || lists.has(body) || pending.has(body)) return;
  pending.add(body);
  const warm = (deadline, retry) => {
    if (isCurrent() && !lists.has(body)) {
      if (deadline.timeRemaining() >= 8) prepareOptions(body, LANGUAGE_OPTIONS, lists);
      else if (retry) {
        window.requestIdleCallback(next => warm(next, false));
        return;
      }
    }
    pending.delete(body);
  };
  window.requestIdleCallback(deadline => warm(deadline, true));
}

export function renderLanguageOptions(body, selected) {
  const cached = prepareOptions(body, LANGUAGE_OPTIONS, lists);
  const { list, radios } = cached;
  const choice = radios.get(selected) ?? radios.values().next().value;
  // A native radio group clears the draft choice when the saved radio is
  // checked. Static labels and other radio parts never need another render.
  if (!choice.checked) choice.checked = true;
  if (cached.autofocus !== choice) {
    if (cached.autofocus) cached.autofocus.autofocus = false;
    choice.autofocus = true;
    cached.autofocus = choice;
  }
  if (body.firstChild !== list) body.replaceChildren(list);
  return choice;
}

// Only these fixed local preferences reuse input nodes. Refresh their labels
// on open and restore the saved choice, never an abandoned draft.
export function renderThemeOptions(body, options, selected) {
  const { list, radios } = prepareOptions(body, options, themeLists);
  for (const { value, label } of options) {
    const text = radios.get(value).previousElementSibling.firstElementChild;
    if (text.textContent !== label) text.textContent = label;
  }
  const choice = radios.get(selected) ?? radios.values().next().value;
  if (!choice.checked) choice.checked = true;
  if (body.firstChild !== list) body.replaceChildren(list);
  // Keep the same close-button default focus as the previous Theme dialog.
  return null;
}
