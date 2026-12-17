// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { installEdgeStretch } from '../../../webui/navigation.js';

test('edge pull coalesces writes without keeping stale frames across release or route resets', () => {
  const listeners = new Map(), frames = new Map(), writes = [];
  const motion = { matches: false };
  let seq = 0, heightReads = 0;
  const style = new Proxy({}, { set(target, key, value) {
    writes.push([key, value]);
    target[key] = value;
    return true;
  }});
  const page = { style, get offsetHeight() { heightReads++; return 500; } };
  const scroller = {
    scrollTop: 0, clientHeight: 600, scrollHeight: 1200,
    ownerDocument: { documentElement: { dataset: {} } },
    querySelector: () => page,
    addEventListener: (event, fn) => listeners.set(event, fn),
  };
  const event = (name, clientY) => listeners.get(name)({
    touches: [{ clientY }], target: { closest: () => null },
  });
  const tick = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(fn => fn());
  };
  const globals = {
    matchMedia: () => motion,
    requestAnimationFrame: fn => { frames.set(++seq, fn); return seq; },
    cancelAnimationFrame: id => frames.delete(id),
  };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  try {
    const reset = installEdgeStretch(scroller);
    event('touchstart', 100);
    for (let y = 101; y <= 140; y++) event('touchmove', y);
    assert.equal(frames.size, 1);
    assert.equal(writes.length, 0);
    tick();
    assert.equal(heightReads, 1);
    assert.equal(writes.filter(([key]) => key === 'transform').length, 1);
    assert.equal(style.transform, 'scaleY(' + (1 - (32 * 40 / 120) / 500) + ')');
    assert.equal(style.transformOrigin, 'center bottom');
    event('touchmove', 160);
    event('touchend', 160);
    assert.equal(style.transform, '');
    assert.match(style.transition, /260ms/);
    assert.equal(frames.size, 0);

    scroller.scrollTop = 600;
    event('touchstart', 300);
    event('touchmove', 280);
    tick();
    assert.equal(style.transformOrigin, 'center top');
    event('touchmove', 260);
    reset();
    tick();
    assert.equal(style.transform, '');
    assert.equal(style.transition, '');
    assert.equal(style.transformOrigin, '');

    event('touchstart', 200);
    event('touchmove', 180);
    motion.matches = true;
    tick();
    assert.equal(style.transform, '');
    assert.equal(heightReads, 2);
    event('touchstart', 200);
    event('touchmove', 150);
    assert.equal(frames.size, 0);
  } finally {
    Object.assign(globalThis, previous);
  }
});
