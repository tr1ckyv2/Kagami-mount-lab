// SPDX-License-Identifier: MIT
// Keep only fixed categories. Never record user input, mutation keys or error text.
import { surfaceClass } from './diagnostic-classes.js';
const events = [];
let recording = false;
const topics = new Set('start status modules kasumi features hosts settings render config system storage lkm recovery userRules rules meta logs conflicts kasumiConflicts dns write performance script promise export'.split(' '));
const results = new Set('open ok error saved unknown applyFailed unconfirmed on off started failed unverified'.split(' '));

export function trace(topic, result, start) {
  if (!visible() || !topics.has(topic) || !results.has(result)) return;
  const ms = start === undefined ? '-' : Math.max(0, Math.round(performance.now() - start));
  events.push([new Date().toISOString(), topic, result, ms].join(' '));
  if (events.length > 100) events.shift();
}

export function sessionLog() {
  return events.join('|');
}

// Sample only during interactions. rAF cadence is a WebView proxy, not GPU timing.
const limit = 30;
const tabs = new Set(['status', 'modules', 'kasumi', 'features', 'hosts', 'settings']);
const actions = new Set(['scroll', 'tab', 'dialog-open', 'dialog-close', 'card-click', 'card-change']);
const reads = new Set('config system modules storage lkm recovery userRules rules meta logs conflicts kasumiConflicts hosts dns'.split(' '));
const hitches = [], longFrames = [], completions = new Map();
let tab = 'status', action = '-', actionAt = -Infinity, observer;
let surface = '-', surfaceAt = -Infinity;
function visible() { return recording && !globalThis.document?.hidden; }
export function isSessionLogging() { return visible(); }
function keep(list, value) {
  if (list.length === limit) list.shift();
  list.push(value);
}
export function noteRead(name) {
  if (visible() && reads.has(name)) completions.set(name, performance.now());
}
export function noteInteraction(kind, nextTab, label) {
  if (!visible() || !actions.has(kind)) return;
  if (tabs.has(nextTab)) tab = nextTab;
  action = kind;
  actionAt = performance.now();
  if (kind !== 'scroll') { surface = surfaceClass(label); surfaceAt = actionAt; }
  sampleFrames();
}
export function observeFrames(nextTab) {
  if (!visible()) return;
  if (tabs.has(nextTab)) tab = nextTab;
  const Observer = globalThis.PerformanceObserver;
  if (observer || !Observer?.supportedEntryTypes?.includes('long-animation-frame')) return;
  try {
    const current = new Observer(list => {
      if (!visible() || observer !== current) return;
      for (const entry of list.getEntries()) {
        const { startTime, duration, blockingDuration } = entry;
        if (![startTime, duration, blockingDuration].every(v => Number.isFinite(v) && v >= 0)) continue;
        const end = startTime + duration;
        // Avoid collecting idle LoAF entries outside our sampled interaction windows.
        if ((previous !== null && startTime <= until && end > previous) ||
            hitches.some(hitch => startTime < hitch.end && end > hitch.start)) {
          keep(longFrames, { start: startTime, end, duration, blockingDuration });
        }
      }
    });
    current.observe({ type: 'long-animation-frame' });
    observer = current;
  } catch { /* WebView may advertise the entry type without allowing observation. */ }
}
// Late observer deliveries are correlated at export, by maximum time overlap.
export function hitchSummary() {
  if (!visible()) return '';
  return hitches.map(({ start, end, tab, action, names, surface }) => {
    let best, overlap = 0;
    for (const frame of longFrames) {
      const shared = Math.min(end, frame.end) - Math.max(start, frame.start);
      if (shared > overlap) { overlap = shared; best = frame; }
    }
    return [Math.round(end), Math.round(end - start), tab, action, names,
      best ? Math.round(best.duration) : '-', best ? Math.round(best.blockingDuration) : '-', surface].join(' ');
  }).join('|');
}
const frames = { count: 0, elapsed: 0, uneven: 0, long: 0, stalls: 0, worst: 0 };
let until = 0;
let previous = null;
let pending = null;
function frame(now) {
  pending = null;
  if (!visible()) { previous = null; return; }
  if (previous !== null && now > previous) {
    const delta = now - previous;
    frames.count++;
    frames.elapsed += delta;
    frames.worst = Math.max(frames.worst, delta);
    if (delta >= 20) frames.uneven++;
    if (delta >= 50) {
      frames.long++;
      const names = [];
      for (const [name, at] of completions) {
        if (at > previous && at <= now) names.push(name);
      }
      keep(hitches, { start: previous, end: now, tab,
        action: now >= actionAt && now - actionAt <= 600 ? action : '-',
        names: names.join(',') || '-',
        surface: now >= surfaceAt && now - surfaceAt <= 600 ? surface : '-' });
    }
    if (delta >= 100) frames.stalls++;
  }
  previous = now < until ? now : null;
  if (previous !== null) pending = requestAnimationFrame(frame);
}

export function sampleFrames() {
  if (!visible()) return;
  until = performance.now() + 600;
  if (pending === null) pending = requestAnimationFrame(frame);
}

export function pauseFrames() {
  if (pending !== null) cancelAnimationFrame(pending);
  pending = previous = null;
}

export function suspendTrace() {
  pauseFrames();
  observer?.disconnect();
  observer = undefined;
  until = 0;
  completions.clear();
  action = '-';
  actionAt = surfaceAt = -Infinity;
  surface = '-';
}

export function setSessionLogging(enabled) {
  recording = enabled === true;
  if (recording) return;
  suspendTrace();
  events.length = hitches.length = longFrames.length = 0;
  for (const key in frames) frames[key] = 0;
}
export function frameSummary() {
  const { count, elapsed, long, stalls, worst, uneven } = frames;
  return [count, elapsed ? Math.round(1000 * count / elapsed) : 0, long, stalls, Math.round(worst), uneven].join(' ');
}
