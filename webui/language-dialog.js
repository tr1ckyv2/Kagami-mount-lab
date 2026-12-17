// SPDX-License-Identifier: MIT
import { html, live, render, repeat } from './assets/material.js';
import { LANGUAGE_OPTIONS } from './i18n.js';

const lists = new WeakMap();

export function renderLanguageOptions(body, selected) {
  let list = lists.get(body);
  if (!list) {
    list = body.ownerDocument.createElement('div');
    list.className = 'radio-list';
    lists.set(body, list);
  }
  // Native radio state may contain a cancelled draft. Reset checked properties
  // against the saved locale even when the template's previous values match.
  render(repeat(LANGUAGE_OPTIONS, option => option.value, option => html`<label class="radio-option"><span
    class="row-copy"><strong>${option.label}</strong></span><input type="radio" name="value"
    value=${option.value} .checked=${live(selected === option.value)}
    ?autofocus=${selected === option.value}></label>`), list);
  if (body.firstChild !== list) body.replaceChildren(list);
}
