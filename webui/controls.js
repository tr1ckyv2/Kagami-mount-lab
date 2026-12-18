// SPDX-License-Identifier: MIT
/*
 * Kagami - Native controls for the WebUI.
 *
 * These small custom elements replace the Material Web components. Each one
 * wraps a native button, checkbox or checkbox switch in an open shadow root.
 * They keep the Material 3 shapes and color roles used by styles.css without
 * a template library or a component framework.
 */

class KagamiElement extends HTMLElement {
  get updateComplete() { return Promise.resolve(true); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) {
    if (value) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }
}

// ---------------------------------------------------------------------------
// md-switch: a form-associated switch around a native checkbox input.

const switchStyles = `
:host {
  display: inline-flex;
  position: relative;
  flex: 0 0 auto;
  vertical-align: top;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  color: var(--md-sys-color-on-surface);
}
:host([disabled]) { cursor: default; }
.switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  width: var(--md-switch-track-width, 52px);
  height: var(--md-switch-track-height, 32px);
  border-radius: 9999px;
}
input {
  appearance: none;
  -webkit-appearance: none;
  background: none;
  border: 0;
  padding: 0;
  margin: 0;
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: max(100%, var(--md-switch-touch-target-size, 48px));
  height: max(100%, var(--md-switch-touch-target-size, 48px));
  z-index: 1;
  cursor: inherit;
  outline: none;
  opacity: 0;
}
.track {
  position: absolute;
  inset: 0;
  display: flex;
  border-radius: 9999px;
}
.track::before {
  content: "";
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  border-radius: inherit;
  border: var(--md-switch-track-outline-width, 2px) solid var(--md-switch-track-outline-color, var(--md-sys-color-outline));
  background-color: var(--md-switch-track-color, var(--md-sys-color-surface-container-highest));
  transition: background-color 250ms cubic-bezier(.2, 0, 0, 1), border-color 250ms cubic-bezier(.2, 0, 0, 1);
}
.selected .track::before {
  background-color: var(--md-switch-selected-track-color, var(--md-sys-color-primary));
  border-color: var(--md-switch-selected-track-color, var(--md-sys-color-primary));
}
input:focus-visible + .track::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: 9999px;
  border: 2px solid var(--md-sys-color-primary);
}
.handle-container {
  display: flex;
  place-content: center;
  place-items: center;
  position: relative;
  transition: margin 300ms cubic-bezier(0.175, 0.885, 0.32, 1.275);
}
.unselected .handle-container { margin-inline-start: 8px; }
.selected .handle-container { margin-inline-start: 24px; }
.handle {
  width: var(--md-switch-handle-width, 16px);
  height: var(--md-switch-handle-height, 16px);
  border-radius: 9999px;
  background-color: var(--md-switch-handle-color, var(--md-sys-color-outline));
  transition: width 250ms cubic-bezier(.2, 0, 0, 1), height 250ms cubic-bezier(.2, 0, 0, 1),
    background-color 250ms cubic-bezier(.2, 0, 0, 1), transform 100ms linear;
  z-index: 0;
}
.selected .handle {
  width: var(--md-switch-selected-handle-width, 24px);
  height: var(--md-switch-selected-handle-height, 24px);
  background-color: var(--md-switch-selected-handle-color, var(--md-sys-color-on-primary));
}
:host(:not([disabled])) .switch:active .handle { transform: scale(1.1667); }
:host([disabled]) .track::before { opacity: .12; }
:host([disabled]) .unselected .handle { opacity: .38; }
:host([disabled]) .selected .handle { background-color: var(--md-sys-color-surface); }
:host(:hover:not([disabled])) .unselected .handle { background-color: var(--md-sys-color-on-surface-variant); }
`;

class MdSwitch extends KagamiElement {
  static formAssociated = true;
  static get observedAttributes() { return ['selected', 'disabled', 'aria-label', 'aria-labelledby', 'aria-describedby']; }
  constructor() {
    super();
    this.internals = this.attachInternals();
    this._selected = false;
    const root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    root.innerHTML = `<style>${switchStyles}</style>
      <div class="switch unselected" part="switch">
        <input part="input" type="checkbox" role="switch" aria-checked="false" />
        <span class="track" part="track"></span>
        <span class="handle-container" part="handle-container"><span class="handle" part="handle"></span></span>
      </div>`;
    this.input = root.querySelector('input');
    this.switch = root.querySelector('.switch');
    this.input.addEventListener('input', () => {
      this._selected = this.input.checked;
      this.sync();
    });
    this.input.addEventListener('change', () => {
      this._selected = this.input.checked;
      this.sync();
      this.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Label activation and programmatic host.click() land on the host; forward
    // them to the internal checkbox as a non-composed activation click.
    this.addEventListener('click', event => {
      if (event.currentTarget !== event.target || event.composedPath()[0] !== event.target) return;
      if (this.hasAttribute('disabled') || event.defaultPrevented) return;
      this.focus();
      this.input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }
  get selected() { return this._selected; }
  set selected(value) {
    if (value && typeof value === 'object' && 'value' in value) value = value.value;
    const next = Boolean(value);
    if (this._selected === next) return;
    this._selected = next;
    this.sync();
  }
  get value() { return this.getAttribute('value') ?? 'on'; }
  set value(value) { this.setAttribute('value', String(value)); }
  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    if (name === 'selected') this.selected = newValue !== null;
    else if (name === 'disabled') this.sync();
    else this.syncAccessibility();
  }
  connectedCallback() {
    if (this.hasAttribute('selected')) this._selected = true;
    this.sync();
  }
  focus(options) { this.input.focus(options); }
  sync() {
    if (!this.input) return;
    this.input.checked = this._selected;
    this.input.disabled = this.hasAttribute('disabled');
    this.input.setAttribute('aria-checked', String(this._selected));
    this.switch.classList.toggle('selected', this._selected);
    this.switch.classList.toggle('unselected', !this._selected);
    this.syncAccessibility();
    if (this.internals?.setFormValue) this.internals.setFormValue(this._selected ? this.value : null);
  }
  syncAccessibility() {
    if (!this.input) return;
    const label = this.getAttribute('aria-label');
    const labelledby = this.getAttribute('aria-labelledby');
    let labelled = label;
    if (!labelled && labelledby) {
      const root = this.getRootNode();
      const target = root?.getElementById?.(labelledby) ?? document.getElementById(labelledby);
      labelled = target?.textContent?.trim() || null;
    }
    if (labelled) this.input.setAttribute('aria-label', labelled);
    else this.input.removeAttribute('aria-label');
    const describedby = this.getAttribute('aria-describedby');
    if (describedby && !labelledby) this.input.setAttribute('aria-describedby', describedby);
    else this.input.removeAttribute('aria-describedby');
  }
  formResetCallback() { this.selected = this.hasAttribute('selected'); }
  formStateRestoreCallback(state) { this.selected = state === 'true'; }
}

// ---------------------------------------------------------------------------
// md-ripple: a light state layer that follows the parent's hover and press.

const rippleStyles = `
:host { position: absolute; inset: 0; border-radius: inherit; pointer-events: none; display: block; overflow: hidden; }
.surface { position: absolute; inset: 0; border-radius: inherit; background: currentColor; opacity: 0; transition: opacity 15ms linear; }
:host([hovered]) .surface { opacity: .08; }
:host([pressed]) .surface { opacity: .12; }
:host([disabled]) .surface { opacity: 0; }
`;

class MdRipple extends KagamiElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${rippleStyles}</style><div class="surface" part="surface"></div>`;
  }
  connectedCallback() {
    this._disconnect?.();
    const parent = this.parentElement;
    if (!parent) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const option = { signal };
    parent.addEventListener('pointerenter', () => { if (!parent.hasAttribute('disabled')) this.setAttribute('hovered', ''); }, option);
    parent.addEventListener('pointerleave', () => { this.removeAttribute('hovered'); this.removeAttribute('pressed'); }, option);
    parent.addEventListener('pointerdown', () => { if (!parent.hasAttribute('disabled')) this.setAttribute('pressed', ''); }, option);
    parent.addEventListener('pointerup', () => this.removeAttribute('pressed'), option);
    parent.addEventListener('pointercancel', () => this.removeAttribute('pressed'), option);
    this._disconnect = () => controller.abort();
  }
  disconnectedCallback() { this._disconnect?.(); this._disconnect = null; }
}

// ---------------------------------------------------------------------------
// md-icon-button: a round 48px icon button around a native button.

const iconButtonStyles = `
:host {
  display: inline-flex;
  position: relative;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  flex: 0 0 48px;
  border-radius: 50%;
  vertical-align: top;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  color: var(--md-icon-button-icon-color, var(--md-sys-color-on-surface-variant));
}
:host([disabled]) { cursor: default; }
button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: inherit;
  overflow: hidden;
  appearance: none;
  -webkit-appearance: none;
  -webkit-tap-highlight-color: transparent;
}
button::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: currentColor;
  opacity: 0;
  transition: opacity 15ms linear;
}
:host(:hover:not([disabled])) button::before { opacity: .08; }
:host(:active:not([disabled])) button::before { opacity: .12; }
button:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: 2px; }
:host([disabled]) button { color: var(--md-sys-color-on-surface); opacity: .38; }
.icon { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; }
::slotted(svg) { width: 24px; height: 24px; }
`;

class MdIconButton extends KagamiElement {
  static get observedAttributes() { return ['disabled', 'aria-label', 'title', 'aria-describedby', 'aria-haspopup', 'aria-expanded']; }
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    root.innerHTML = `<style>${iconButtonStyles}</style>
      <button id="button" part="button" type="button"><span class="icon"><slot></slot></span></button>`;
    this.button = root.querySelector('button');
    this.button.addEventListener('click', event => {
      if (this.hasAttribute('disabled')) { event.preventDefault(); event.stopImmediatePropagation(); }
    });
  }
  attributeChangedCallback(name) {
    if (!this.button) return;
    if (name === 'disabled') {
      this.button.disabled = this.hasAttribute('disabled');
      return;
    }
    if (name === 'title') this.button.title = this.getAttribute('title') || '';
    else this.button.setAttribute(name, this.getAttribute(name) || '');
  }
  connectedCallback() {
    this.button.disabled = this.hasAttribute('disabled');
    for (const name of ['aria-label', 'title', 'aria-describedby', 'aria-haspopup', 'aria-expanded']) {
      const value = this.getAttribute(name);
      if (value !== null) this.button.setAttribute(name, value);
    }
  }
  focus(options) { this.button.focus(options); }
  click() { this.button.click(); }
}

// ---------------------------------------------------------------------------
// Buttons: md-text-button, md-filled-button and md-filled-tonal-button.

const buttonBase = (tokens) => `
:host {
  --_container: ${tokens.container};
  --_label: ${tokens.label};
  --_icon: ${tokens.icon};
  --_height: ${tokens.height};
  --_lead: ${tokens.lead};
  --_trail: ${tokens.trail};
  --_disabled-container: ${tokens.disabledContainer};
  --_disabled-label: ${tokens.disabledLabel};
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: var(--_height);
  max-width: 100%;
  padding-block: calc((var(--_height) - 20px) / 2);
  padding-inline-start: var(--_lead);
  padding-inline-end: var(--_trail);
  border-radius: var(--md-sys-shape-corner-full, 9999px);
  vertical-align: top;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  font-family: var(--md-sys-typescale-label-large-font, var(--md-ref-typeface-plain, Roboto));
  font-size: var(--md-sys-typescale-label-large-size, 14px);
  font-weight: var(--md-sys-typescale-label-large-weight, 500);
  line-height: 20px;
  color: var(--_label);
  outline: none;
}
:host([disabled]) { cursor: default; }
.background {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--_container);
  color: var(--_label);
  pointer-events: none;
}
.background::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: currentColor;
  opacity: 0;
  transition: opacity 15ms linear;
}
:host(:hover:not([disabled])) .background::after { opacity: .08; }
:host(:active:not([disabled])) .background::after { opacity: .12; }
:host([disabled]:not([data-downloading])) .background {
  background: var(--_disabled-container);
  opacity: .12;
}
:host([disabled]:not([data-downloading])) .label { color: var(--_disabled-label); opacity: .38; }
:host([disabled]:not([data-downloading])) ::slotted([slot="icon"]) { color: var(--_disabled-label); opacity: .38; }
.button {
  position: relative;
  z-index: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: inherit;
  width: 100%;
  height: 100%;
  min-width: calc(64px - var(--_lead) - var(--_trail));
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: none;
  text-transform: inherit;
  cursor: inherit;
  appearance: none;
  -webkit-appearance: none;
  -webkit-tap-highlight-color: transparent;
}
.button:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: 2px; }
.touch {
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: max(48px, 100%);
  transform: translateY(-50%);
}
.label {
  display: inline-block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--_label);
}
::slotted([slot="icon"]) {
  display: inline-flex;
  position: relative;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  color: var(--_icon);
  fill: currentColor;
}
`;

const buttonTokens = {
  'md-filled-button': {
    container: 'var(--md-filled-button-container-color, var(--md-sys-color-primary))',
    label: 'var(--md-filled-button-label-text-color, var(--md-sys-color-on-primary))',
    icon: 'var(--md-filled-button-icon-color, var(--md-filled-button-label-text-color, var(--md-sys-color-on-primary)))',
    height: 'var(--md-filled-button-container-height, 40px)',
    lead: 'var(--md-filled-button-leading-space, 24px)',
    trail: 'var(--md-filled-button-trailing-space, 24px)',
    disabledContainer: 'var(--md-filled-button-disabled-container-color, var(--md-sys-color-on-surface))',
    disabledLabel: 'var(--md-filled-button-disabled-label-text-color, var(--md-sys-color-on-surface))',
  },
  'md-filled-tonal-button': {
    container: 'var(--md-filled-tonal-button-container-color, var(--md-sys-color-secondary-container))',
    label: 'var(--md-filled-tonal-button-label-text-color, var(--md-sys-color-on-secondary-container))',
    icon: 'var(--md-filled-tonal-button-icon-color, var(--md-filled-tonal-button-label-text-color, var(--md-sys-color-on-secondary-container)))',
    height: 'var(--md-filled-tonal-button-container-height, 40px)',
    lead: 'var(--md-filled-tonal-button-leading-space, 24px)',
    trail: 'var(--md-filled-tonal-button-trailing-space, 24px)',
    disabledContainer: 'var(--md-filled-tonal-button-disabled-container-color, var(--md-sys-color-on-surface))',
    disabledLabel: 'var(--md-filled-tonal-button-disabled-label-text-color, var(--md-sys-color-on-surface))',
  },
  'md-text-button': {
    container: 'var(--md-text-button-container-color, transparent)',
    label: 'var(--md-text-button-label-text-color, var(--md-sys-color-primary))',
    icon: 'var(--md-text-button-icon-color, var(--md-text-button-label-text-color, var(--md-sys-color-primary)))',
    height: 'var(--md-text-button-container-height, 40px)',
    lead: 'var(--md-text-button-leading-space, 12px)',
    trail: 'var(--md-text-button-trailing-space, 12px)',
    disabledContainer: 'var(--md-text-button-disabled-container-color, transparent)',
    disabledLabel: 'var(--md-text-button-disabled-label-text-color, var(--md-sys-color-on-surface))',
  },
};

function createButton(tag) {
  const styles = buttonBase(buttonTokens[tag]);
  return class extends KagamiElement {
    static formAssociated = true;
    static get observedAttributes() { return ['disabled', 'type', 'aria-label', 'aria-describedby', 'aria-haspopup', 'aria-expanded']; }
    constructor() {
      super();
      this.internals = this.attachInternals();
      const root = this.attachShadow({ mode: 'open', delegatesFocus: true });
      root.innerHTML = `<style>${styles}</style>
        <div class="background" part="background"></div>
        <button id="button" class="button" part="button" type="button">
          <span class="touch" part="touch"></span>
          <slot name="icon"></slot>
          <span class="label"><slot></slot></span>
        </button>`;
      this.button = root.querySelector('button');
      this.addEventListener('click', event => {
        const external = event.currentTarget === event.target && event.composedPath()[0] === event.target;
        if (external) {
          if (this.hasAttribute('disabled') || event.defaultPrevented) return;
          this.focus();
          this.button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return;
        }
        // Submit or reset after the click has finished bubbling, matching the
        // native button activation order for dialogs that cancel the request.
        const kind = this.getAttribute('type') || 'submit';
        if (kind !== 'submit' && kind !== 'reset') return;
        if (this.hasAttribute('disabled') || event.defaultPrevented) return;
        const form = this.internals?.form;
        if (!form) return;
        setTimeout(() => {
          if (event.defaultPrevented || !this.isConnected) return;
          if (kind === 'reset') form.reset();
          else form.requestSubmit();
        }, 0);
      });
    }
    get type() { return this.getAttribute('type') ?? 'submit'; }
    set type(value) { this.setAttribute('type', String(value)); }
    attributeChangedCallback(name) {
      if (!this.button) return;
      if (name === 'disabled') {
        this.button.disabled = this.hasAttribute('disabled');
        return;
      }
      if (name === 'type') return;
      this.button.setAttribute(name, this.getAttribute(name) || '');
    }
    connectedCallback() {
      this.button.disabled = this.hasAttribute('disabled');
      for (const name of ['aria-label', 'aria-describedby', 'aria-haspopup', 'aria-expanded']) {
        const value = this.getAttribute(name);
        if (value !== null) this.button.setAttribute(name, value);
      }
    }
    focus(options) { this.button.focus(options); }
    click() { this.button.click(); }
  };
}

for (const [tag, ctor] of [
  ['md-switch', MdSwitch],
  ['md-ripple', MdRipple],
  ['md-icon-button', MdIconButton],
  ['md-filled-button', createButton('md-filled-button')],
  ['md-filled-tonal-button', createButton('md-filled-tonal-button')],
  ['md-text-button', createButton('md-text-button')],
]) {
  if (!customElements.get(tag)) customElements.define(tag, ctor);
}
