// SPDX-License-Identifier: MIT
import { html, render, repeat } from './assets/material.js';
import { LANGUAGE_OPTIONS } from './i18n.js';

const lists = new WeakMap();

export function renderLanguageOptions(body, selected) {
  let cached = lists.get(body);
  if (!cached) {
    const list = body.ownerDocument.createElement('div');
    list.className = 'radio-list';
    render(repeat(LANGUAGE_OPTIONS, option => option.value, option => html`<label class="radio-option"><span
      class="row-copy"><strong>${option.label}</strong></span><input type="radio" name="value"
      value=${option.value}></label>`), list);
    const radios = new Map(Array.from(list.querySelectorAll('input'), input => [input.value, input]));
    cached = { list, radios, autofocus: null };
    lists.set(body, cached);
  }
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
