/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Kagami - Offline Material Web component registrations.
 *
 * License: Apache-2.0
 *
 * Author: Anatdx
 */

import '@material/web/switch/switch.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/text-button.js';
import '@material/web/ripple/ripple.js';

// Public upstream rendering APIs shared with the offline application bundle.
export { html, nothing, render } from 'lit';
export { guard } from 'lit/directives/guard.js';
export { repeat } from 'lit/directives/repeat.js';
export { default as morphdom } from 'morphdom';
export { live } from 'lit/directives/live.js';
export { unsafeHTML } from 'lit/directives/unsafe-html.js';
export { keyed } from 'lit/directives/keyed.js';
