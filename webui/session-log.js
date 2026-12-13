// SPDX-License-Identifier: MIT
// Keep only fixed categories. Never record user input, mutation keys or error text.
const events = [];
let recording = false;
const topics = new Set('start status modules kasumi hosts settings render config system storage lkm recovery userRules rules meta logs conflicts kasumiConflicts dns write performance script promise export'.split(' '));
const results = new Set('open ok error saved unknown applyFailed unconfirmed on off started failed unverified'.split(' '));

export function trace(topic, result, start) {
  if (!recording || !topics.has(topic) || !results.has(result)) return;
  const ms = start === undefined ? '-' : Math.max(0, Math.round(performance.now() - start));
  events.push([new Date().toISOString(), topic, result, ms].join(' '));
  if (events.length > 100) events.shift();
}

export function sessionLog() {
  return events.join('|');
}

// Sample only during interactions. rAF cadence is a WebView proxy, not GPU timing.
const frames = { count: 0, elapsed: 0, uneven: 0, long: 0, stalls: 0, worst: 0 };
let until = 0;
let previous = null;
let pending = null;
function frame(now) {
  pending = null;
  if (!recording || document.hidden) { previous = null; return; }
  if (previous !== null && now > previous) {
    const delta = now - previous;
    frames.count++;
    frames.elapsed += delta;
    frames.worst = Math.max(frames.worst, delta);
    if (delta >= 20) frames.uneven++;
    if (delta >= 50) frames.long++;
    if (delta >= 100) frames.stalls++;
  }
  previous = now < until ? now : null;
  if (previous !== null) pending = requestAnimationFrame(frame);
}

export function sampleFrames() {
  if (!recording || document.hidden) return;
  until = performance.now() + 600;
  if (pending === null) pending = requestAnimationFrame(frame);
}

export function pauseFrames() {
  if (pending !== null) cancelAnimationFrame(pending);
  pending = previous = null;
}

export function setSessionLogging(enabled) {
  recording = enabled === true;
  if (recording) return;
  pauseFrames();
  until = 0;
  events.length = 0;
  for (const key in frames) frames[key] = 0;
}
export function frameSummary() {
  const { count, elapsed, long, stalls, worst, uneven } = frames;
  return [count, elapsed ? Math.round(1000 * count / elapsed) : 0, long, stalls, Math.round(worst), uneven].join(' ');
}
