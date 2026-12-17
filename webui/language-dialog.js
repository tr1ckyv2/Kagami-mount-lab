// SPDX-License-Identifier: MIT
import { html, render } from './assets/material.js';
import { LANGUAGE_OPTIONS } from './i18n.js';

const lists = new WeakMap();
const pending = new WeakSet();

function prepareLanguageOptions(body) {
  let cached = lists.get(body);
  if (!cached) {
    const list = body.ownerDocument.createElement('div');
    list.className = 'radio-list';
    render(LANGUAGE_OPTIONS.map(option => html`<label class="radio-option"><span
      class="row-copy"><strong>${option.label}</strong></span><input type="radio" name="value"
      value=${option.value}></label>`), list);
    const radios = new Map(Array.from(list.querySelectorAll('input'), input => [input.value, input]));
    cached = { list, radios, autofocus: null };
    lists.set(body, cached);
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
      if (deadline.timeRemaining() >= 8) prepareLanguageOptions(body);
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
  const cached = prepareLanguageOptions(body);
  const { list, radios } = cached;
  const choice = radios.get(selected) ?? radios.values().next().value;
  // A native radio group clears the draft choice when the saved radio is
  // checked. Static labels and other radio parts never need another Lit pass.
  if (!choice.checked) choice.checked = true;
  if (cached.autofocus !== choice) {
    if (cached.autofocus) cached.autofocus.autofocus = false;
    choice.autofocus = true;
    cached.autofocus = choice;
  }
  if (body.firstChild !== list) body.replaceChildren(list);
  return choice;
}
