/* SPDX-License-Identifier: MIT */
/*
 * Offline Preact renderer entry for the Kagami WebUI.
 *
 * The application renders with Preact + htm. The small helpers below cover
 * keyed repeats and live property bindings that the views need.
 */
import { Fragment, h, render } from 'preact';
import { html } from 'htm/preact';

export { Fragment, h, html, render };

// Preact omits null and undefined children and attributes.
export const nothing = null;
// `live` marks a value as fresh so Preact writes the property on every render,
// even when the value is unchanged.
export class LiveValue {
  constructor(value) { this.value = value; }
  toString() { return String(this.value); }
  valueOf() { return this.value; }
}
export const live = value => new LiveValue(value);
export function repeat(items, keyOf, build) {
  return h(Fragment, null, items.map((item, index) => {
    const key = keyOf ? keyOf(item, index) : index;
    const node = build(item, index);
    if (node && typeof node === 'object' && node.type) return { ...node, key };
    return h(Fragment, { key }, node);
  }));
}
