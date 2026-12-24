# WebUI performance audit

## Scope

Kagami's offline WebUI is vanilla JavaScript with local Material Web components.
An Android host bridge supplies snapshots and runs commands; there is no WebSocket,
serial connection, continuous sensor stream, or 3D renderer. The wallpaper is a
CSS layer; its optional image import uses a size-limited 2D canvas. This audit
does not change CSS, blur, wallpaper quality, native commands or dependencies.

| File | Change | Verification |
| --- | --- | --- |
| `webui/state.js` | Check whether passive reads are still relevant at queue execution. Preserve in-flight reads, explicit refreshes and write/readback order. Empty readbacks no longer schedule a render. Saved mutations release their operation closures while keeping their status label. | Store test holds the queue, switches destinations and asserts read/write order and closure release. |
| `webui/index.js` | Invalidate obsolete route refreshes and poll timers; poll only under the existing visible, editable-surface and asynchronous-host rules. Batch search and viewport writes to one animation frame. Cancel pending work when the view is suspended and refresh when it returns. | Browser scenarios cover abandoned Hosts reads, burst search, delayed bridge calls, focused search fields, route changes and source/bundle layouts. |
| `webui/ui.js` | Skip reparsing unchanged markup for every view. Invalidate the snapshot when a route or independently patched results replace part of the view. | Existing browser tests check focus, disclosures, navigation, settings and live status updates. |
| `webui/pages.js` | Index folded log lines once per currently searched snapshot and normalize the query once per pass. Continue rendering the original, escaped text. Release that index when leaving Logs, switching log sources, clearing the query or suspending the view. | Unit tests check escaping, case-insensitive matching, and replacement snapshots. |
| `webui/navigation.js` | Cancel superseded scroll restoration frames and keep at most 64 module-detail scroll positions. Fixed pages still remember their positions. | Navigation, edge scrolling and back-navigation tests exercise the visible behavior. |

The bridge already serializes writes and readbacks and bounds timeouts; diagnostic
events and frame history were already bounded. No worker, virtual DOM dependency,
or WebGL conversion was added.

## Reproduce

The WebUI bundle requires Node.js and host Rust/Cargo 1.65 or newer. Its offline
Lucide sprite generator uses only the Rust standard library; Android WebView
still renders the SVG and CSS.

```sh
npm --prefix tools/webui ci
npm --prefix tools/webui run bundle
npm --prefix tools/webui run test:api
npm --prefix tools/webui run ci:browser
npm --prefix tools/webui run test:logo
npm --prefix tools/webui run test:browser
```

The two focused browser regressions reproduced on the previous main revision:
an abandoned route still read Hosts, and a burst of two searches rendered the
intermediate empty state. Neither occurs with the patch.

A synthetic Node run used the same 1,000-line snapshot, 240 searches, alternating
old/new order across seven runs. Median elapsed time went from roughly 147 ms
to 71 ms with identical rendered HTML for the tested queries. This measures
log-filter and markup cost, not frame rate, end-to-end latency or Android GPU time.

For a phone comparison, use the same theme and device settings, then repeat
Status → Modules → Hosts → Settings, scroll and search a long log. Compare
interaction delays and dropped frames, not just average FPS. No physical-device
measurement is implied by the browser suite.

## Second pass

This pass builds on `065c553` and keeps the same log display, filtering rules,
theme and native APIs.

| File | Bottleneck addressed | Verification |
| --- | --- | --- |
| `webui/ui.js` | Structurally unchanged module buttons skip JavaScript reconciliation of their icons, labels and ripple. New or changed rows still take the original path. | Browser fixture searches 120 modules, keeps keyboard focus and the original matching row, then refreshes a changed label and clears the filter. |
| `webui/pages.js` | An extended query tests only the previous matches. Escaping is cached per matched line, and identical queries reuse the last markup. Shortening or replacing the query scans the current snapshot; changing the snapshot replaces the cache. The existing cleanup on empty search, source switches and leaving Logs remains. | The new unit test covers prefix extension, case folding, a zero-match query, erasing, an unrelated query, snapshot replacement and HTML escaping. Source/bundle Logs tests still cover focus and back navigation. |

In headless Chromium, the median across nine measured alternating repetitions
(excluding a warm-up) was **24.8 → 16.0 ms** for 160 searches of a 1,000-line
log. The queries included typed prefixes, exact repeats, deletions, replacement
and clearing. The resulting HTML matched for each query. For a 250-row module
list, 24 patches alternating between unfiltered and partial results took
**277.8 → 112.5 ms**; the final DOM matched. The list figure measures
HTML parsing and reconciliation, not the display compositor.

The route-skip and visibility/poll tests still cover obsoleted queued IPC and
hidden views. This pass adds no caching of live bridge state: explicit refreshes
and post-write reads retain their freshness and ordering. The module list
already has off-screen containment when blur is enabled; blur, animation,
wallpaper and other CSS were left unchanged. Headless results do not establish
Android GPU cost or on-device FPS.

## Third pass: late responses and off-screen rendering

Built on `af5b2b2`; the previous list and log-search fast paths remain.

| File | Change | Verification |
| --- | --- | --- |
| `webui/state.js` | Passive results are checked again before publishing data or errors. Log selection uses a revision counter, so switching system → kernel → system cannot accept the old system response or start a superseded queued log-only read. Writes, their readbacks and existing mutation deduplication still share the same queue. The 64 newest successful mutation labels are kept; actionable failures and pending writes are not evicted. | Deferred unit tests cover stale success, stale failure, log A/B/A, duplicate submits and successful-status retention. |
| `webui/index.js` | Duplicate pending Hosts editor/checkpoint reads are coalesced; responses only open the current route/editor. A content-render error gets an in-page Retry without disabling navigation. Leaving Logs releases its snapshot and search data; hidden views stop scheduled route/poll, viewport and diagnostic work. | Browser scenarios verify two Hosts taps make one bridge call, hold the response through a tab switch and inject a page render exception before navigating away and retrying. Existing hidden-view and bridge tests continue to run. |
| `webui/navigation.js` | A route abandoned before its restore frame cannot overwrite its remembered scroll position. Same-route dialogue history entries do not recreate scroll work. Reset an active edge stretch on exit or suspend; the 64-entry module-detail limit remains. | The navigation/back, dialog, touch, dock and scrolling browser scenarios exercise the existing interactions. |
| `webui/pages.js`, `webui/styles.css` | Long logs use 100-line groups and browser-native off-screen drawing suppression, not pagination. The normal read cap stays at 1,000 lines; search and copy still operate on the complete available text. Module rows also cull with blur off; mount outcomes and lists of at least 25 rule details cull when off-screen. Colors, blur strength, motion and Android commands are unchanged. | The 1,000-line browser fixture verifies all text and filter behavior, with ten chunks and an off-screen content probe. The large-module and glass regressions cover layout and retained controls. |

The browser may pre-render content close to the viewport. This is rendering
culling, not deallocation or a change to Android’s log storage. No on-device
GPU or FPS claim is made. Run the API, bundle and browser commands above.

## Fourth pass: section-level patch gate and stale-work guards

Measured before editing with `tools/webui/perf.mjs` in headless Chromium
(390×844, fixture with 120 modules and 1,000 log lines). Numbers are the median
of three runs. “Parsed nodes” counts DOM nodes created by `template.innerHTML`
per operation; it is not a GPU or FPS measurement.

| File | Bottleneck addressed | Verification |
| --- | --- | --- |
| `webui/ui.js` | `patchHtml` splits generated markup into top-level nodes and compares that list with the previous render. Unchanged prefix and suffix sections stay untouched; only the changed middle is parsed and reconciled. If the input is not balanced markup or the child count differs, the original full parse runs. `reconcile` exits early for any unchanged element with `isEqualNode` after syncing input value and switch state, and attribute loops no longer copy arrays. `morphChildren` walks the template fragment directly and supports the changed range. | Unit and browser tests cover focus, disclosure state, custom switches, module search, settings toggles, back navigation and error recovery. |
| `webui/pages.js` | The page dispatch object is created once at module load instead of on every `renderPage` call. | All existing render unit tests pass unchanged. |
| `webui/index.js` | Route generation guards now also discard in-flight manual refreshes, resource retries, feature diagnostics and conflict-filter refreshes after a tab change. Delayed APK and app-launcher dialogs do not open on the new tab. Background import and update checks request repaints through the frame notifier; direct action and route renders stay synchronous so input feedback stays immediate. | New browser scenario holds the APK list through a tab switch and checks that no dialog opens; existing stale-read, route-refresh, hidden-view and search tests continue to pass. |

| Metric | Before | After | Change |
| --- | --- | --- | --- |
| Settings refresh: parsed nodes (one store update) | 5 | 3 | −40% |
| Features setting toggle: parsed nodes | 1,397 | 951 | −31.9% |
| Features setting toggle: template parses | 6 | 3 | −50% |
| Module search (16 inputs, 120 rows): parsed nodes | 6,078 | 4,106 | −32.4% |
| 25 tab switches: parsed nodes | 16,954 | 15,776 | −6.9% |
| 25 tab switches: click-to-layout median | 8.3 ms | 7.4 ms | −10.8% |
| 25 tab switches: frame-inclusive median | 16.5 ms | 16.5 ms | unchanged |
| Log search (1,000 lines, 13 inputs): parsed nodes | 47 | 47 | unchanged |
| Page load, first status render median (5 reloads) | 109.2 ms | 122.7 ms | noise; load path untouched |
| Page load wall median | 737 ms | 725 ms | −1.6% |
| `querySelector`/`querySelectorAll` calls: status load | 3 | 3 | unchanged |
| `querySelector`/`querySelectorAll` calls: 25 tab switches | 104 | 103 | −1% |
| `querySelector`/`querySelectorAll` calls: settings refresh | 2 | 2 | unchanged |
| `querySelector`/`querySelectorAll` calls: module/log search | 1 / 1 | 1 / 1 | unchanged |
| Scenario listener calls: click / input | 68 / 30 | 68 / 30 | unchanged |
| Registered listeners (includes Material Web internals) | 375 | 375 | unchanged |

Evaluated and kept:

- Page, section, navigation and result updates already go through `patchHtml`.
  The remaining `innerHTML` assignments build a one-off dialog, toast, error
  fallback or the initial app shell. `showRenderError` must not call
  `patchHtml`, because the render-failure test injects a template parse fault.
- `click`, `input` and `change` already use one document listener each. The
  remaining listeners are element-specific touch handlers, form submit, dialog
  and lifecycle handlers; merging them would not reduce handler calls.
- Store notifications, search results and viewport updates already share one
  animation frame. Background import and update-check completions now use the
  same notifier.
- The poll uses one `setTimeout` chain, not `setInterval`. `suspendView` and
  `schedulePoll` already stop it while `document.hidden` or before scheduling.
  The host poll is time-driven, not tied to element geometry, so replacing it
  with `ResizeObserver`/`IntersectionObserver` would change behavior without a
  benefit. Long lists already use `content-visibility` containment.

Tests for this pass: unit `121/121` passed (same count as before); logo `5/5`;
headless browser `108/108` source and `109/109` bundle scenarios passed, with one
new delayed-dialog scenario added. Run the benchmark with:

```sh
npm --prefix tools/webui run perf
```

## Module search: reuse unchanged result rows

[Lit’s keyed list documentation](https://lit.dev/docs/templates/lists/#the-repeat-directive)
and [morphdom’s DOM reconciliation notes](https://github.com/patrick-steele-idem/morphdom#readme)
describe two relevant shortcuts: keep stable nodes keyed by identity, and skip
work on unchanged subtrees. For Kagami's flat module search list, keep the
existing buttons and parse only rows that enter the result or change markup.
A full page refresh clears this local state and still uses the existing
reconciler. No runtime dependency was added.

The Chromium regression narrows the result from 60 buttons to 15 without
parsing any button HTML, then restores the 45 missing buttons without parsing
the retained 15. It also checks node identity, search focus, refreshed labels
and the same behavior in the offline bundle. Existing off-screen containment
was left unchanged.

## Log search: update text without parsing a terminal template

Interactive filtering updates the existing terminal and its 100-line blocks
using text nodes. Ordinary log text is not escaped and parsed as HTML on every
search update. First-load rendering and special line-ending/control-byte cases
still use the existing escaped template path. Copying the original log, search
ordering, off-screen containment and the no-match message are unchanged.

The browser regression narrows a 1,000-line log, searches for a missing match
and restores the full text. It checks that HTML-looking text stays literal,
that ordinary search does not parse any terminal template, and that input focus
survives in both the source and bundled WebUI.

## Custom wallpaper imports: smaller header reads and shorter bitmap lifetime

PNG and WebP dimensions are read from a 32-byte header when the bytes confirm
the format. JPEG and unknown formats retain the old bounded header scan.
The original bitmap closes after drawing, before the JPEG encoding begins,
and the temporary canvas is cleared when encoding finishes or fails. The
size limit, fill color, scaling, JPEG quality, decode check and storage are
unchanged.

The browser regression imports PNG and WebP with alpha and downscaling. It
checks the header read, resource cleanup and byte-for-byte parity with the
original drawing and encoding path. This is an import optimization, not an
FPS or peak-RAM measurement.

### Sparse Status refreshes

Two disjoint updates (boot attempts and disk usage) used to parse everything between the
changed cards, even though the KPI cards stayed identical. Inspired by DOM reuse in
[Lit](https://lit.dev/docs/templates/directives/#repeat) and
[morphdom](https://github.com/patrick-steele-idem/morphdom), Kagami's existing renderer
now leaves sufficiently large stable islands out of template parsing. It retains the
existing fallback for insertions, reorders, and browser parser normalization. No new
runtime dependency is required.

In a headless Chromium fixture, the unchanged metrics block was parsed once before
and zero times after. The test counts parsed elements, not elapsed milliseconds or
Android frame rate.

### Template adoption and guarded headings

Fresh template roots are inserted directly. An empty render region receives the whole
detached fragment in a single DOM operation; reordered existing keyed rows still use
the keyed matcher. This avoids immediately cloning what the browser just parsed.
Heading markup is generated only when its title, locale, back mode, preview label,
or loading state changes. This is the same dependency-guard principle described by
[Lit](https://lit.dev/docs/templates/directives/#guard); it does not add a runtime
dependency. Existing switches only receive property writes when their value changes.

### Narrow upstream replacements

The dock and side navigation now use Lit `repeat` and `guard`, replacing the
local navigation string/DOM patch. The page header uses morphdom's keyed
child diff with an equality guard. Both ship in the existing local
Material asset, not from a CDN. Versions are pinned; the upstream MIT
notice is included in the bundle and ZIP. The page body still uses
Kagami's sparse reconciliation and form/disclosure rules: the upstream
header adapter is not a drop-in replacement for dynamic form state,
nested keys, or the search/log fast paths. Evaluate DOM-work measures
and bundle size independently before widening the migration.

### Upstream list, device switch, and storage card

The Modules list now uses a single compiled Lit row template and keyed
`repeat` instead of parsing individual row HTML during search. The Settings
diagnostic pause switch uses Lit `live` against the device-backed state; the
text editor and other editable controls are left alone. The Status storage
card uses a narrow morphdom child update, leaving the outer Status layout
and disclosure state to the existing renderer. These regions explicitly
own their children so the outer page does not tear down their DOM on refresh.

For the 160-module, 16-query Chromium fixture, the previous search
parsed 4,563 template nodes and the Lit version parsed zero new
nodes (it still instantiates the cached template when rows reappear).
This measures template parsing, not GPU work or Android frame rate.

### Language picker

The picker now uses Lit's keyed template and retains one nine-option
list across closes and intervening dialogs. Lit `live` restores the
saved radio choice instead of retaining an unsubmitted selection.
In the Chromium language → theme → language test, reopening reuses
all nine inputs and parses zero replacement inputs, versus nine before.
Native radio focus and RTL behavior are covered by the browser suite.

The language list is now rendered only once. On reopen, native radio
group behavior restores the saved choice with at most one checked
write; autofocus changes only when the saved locale changes. The
shared dialog close icon and unchanged ordinary actions are retained.
Progress and mandatory-acknowledgment editors still get fresh actions.
For the same language → theme → language fixture, close/action HTML
assignments fell from four to zero across the two opens.

### Lit route frame

Lit now owns the application shell, the shared heading and controls, and
the viewport lifecycle of all six primary tabs and their subroutes. A
route change mounts only the new active viewport; a refresh on the same
route keeps it. The workspace and refresh control remain stable across
routes. The existing renderer still manages card/form interiors and the
search and log fast paths; these keep their existing semantics, including
native disclosure state and focus on a same-route refresh. The Status
storage card retains its separate morphdom island.

### Native Lit subpages and ordinary form fields
Modules also renders its toolbar, search, list and disclosure layout with Lit.

Logs, Storage, Partitions and About now render their own content
as Lit templates inside the existing route frame. The log list keeps its
specialized text-node fast path inside the Lit-owned toolbar. Hosts feed
cards use a keyed Lit list so source refreshes retain open disclosures.
Ordinary appearance, module filter/view, partition, storage, hosts
schedule and DNS editor fields now use Lit templates. Existing validation,
configuration writes and device bridges are unchanged. Other pages
still use their earlier card rendering path.

### Native Status and Hosts rendering

Status and Hosts now render their cards and nested disclosures directly
with Lit. Following morphdom's equal-subtree short circuit, Lit guards
use stable scalar dependencies for the Status metrics, storage progress,
Hosts counters and keyed source cards. Unchanged cards skip template
evaluation; changed values update without replacing the card or closing
its disclosure. The earlier morphdom storage adapter is retired, so the
unused runtime and license entry are removed. In Chromium, the existing
Status telemetry fixture now parses zero template nodes during refresh.

### Settings, appearance and Android QA

Settings and the Android workspaces view now render their cards directly
with Lit. Storage, Partitions and About already use the native subpage
renderer. In the spirit of morphdom's unchanged-child short circuit, Lit
guards the wallpaper gallery and the diagnostic export summary using only
their own dependencies. Debug logging saves leave the gallery and open
disclosures in place. The accessibility, checkpoint review, quick guide
and QA forms use Lit without changing their save handlers or validation.

## Culling, fluency and low-memory measurements

`tools/webui/perf.mjs` now measures long-list rendering, tab switching,
JS heap/DOM counters and two constrained low-memory profiles. Each profile
runs in three fresh browser processes; reported low-memory values are medians
of completed trials and every trial is kept under `samples`. The saved
baseline is [`docs/webui-performance-results.json`](webui-performance-results.json).

Measured on 2026-12-24 with the source tree in headless Brave 159.0.8154.113
on Windows 10.0.26200 x64, Node v22.14.0, viewport 390×844, a 600-module
fixture and 1,000 log lines. Culling before/after values are medians of three
alternating runs: “before” injects a style override that makes
`content-visibility: visible`, while “after” uses the current styles. Both
low-memory profiles use `--enable-precise-memory-info` and send a critical
memory-pressure notification. Timings are browser-side headless measurements
of layout, style, script and request-animation-frame cost; they are not
Android WebView FPS or GPU timings. Memory values are Chromium JS heap and DOM
counters, not Android process RSS.

| Long module list (600 rows) | Before | After | Change |
| --- | ---: | ---: | ---: |
| Rows with `content-visibility: auto` | 0 | 600 | — |
| Visible / skipped rows at top | 600 / 0 | 15 / 585 | −97.5% visible |
| Visible / skipped rows at bottom | 600 / 0 | 26 / 574 | −95.7% visible |
| Module list ready (all rows mounted) | 485.2 ms | 358.1 ms | −26.2% |
| Layout duration at top | 166.01 ms | 75.53 ms | −54.5% |
| Style recalculation at top | 108.43 ms | 43.98 ms | −59.4% |
| Layout / style through full scroll | 166.01 / 108.43 ms | 243.46 / 181.51 ms | +46.7% / +67.4% |
| Scroll frame time, median / p95 / max | 11.8 / 11.9 / 11.9 ms | 11.8 / 23.6 / 23.6 ms | 0 / +98.3% / +98.3% |
| Module search, 16 inputs | 228.0 ms | 201.9 ms | −11.4% |
| Restore 600 rows after clearing search | 426.7 ms | 281.9 ms | −33.9% |
| JS heap at top, after GC | 4.5 MiB | 3.5 MiB | −21.5% |
| DOM nodes at top | 21,834 | 21,246 | −2.7% |
| JS heap after all operations, after GC | 5.4 MiB | 4.9 MiB | −8.8% |
| DOM nodes after all operations | 60,291 | 59,221 | −1.8% |

| Tab switching (3 rounds, 18 switches) | Before | After | Change |
| --- | ---: | ---: | ---: |
| Click-to-layout median / p95 | 12.6 / 19.9 ms | 8.3 / 14.5 ms | −34.1% / −27.1% |
| Frame-inclusive median / p95 | 18.4 / 24.5 ms | 10.3 / 18.4 ms | −44.0% / −24.9% |
| Return to Modules, all rows ready | 454.9 ms | 315.2 ms | −30.7% |

Culling reduces the initial list render and leaves most rows out of layout
and paint work until they approach the viewport. Its work is deferred: a
full synthetic scroll therefore spends more total layout/style time and can
hit a longer single frame (max 23.6 ms versus 11.9 ms), while the median
scroll frame stays at 11.8 ms; at this sample size p95 also rises (23.6 ms).
DOM node counts stay close because off-screen cards are still in the DOM for
search, focus and accessibility; this is rendering culling, not deallocation.

Large lists (`>256` rows) now mount rows as direct DOM nodes and append only
the new batch on each animation frame. The earlier Preact repeat re-rendered
the whole visible list per batch and retained its vnode tree; after the change
the 600-row JS heap at top fell from 14.1 MiB to 3.5 MiB while the DOM node
count stayed almost the same (before 21,834; after 21,246). In a CDP trace probe of
three tab-switch rounds (categories `v8.gc`, `devtools.timeline`, `blink`),
main-thread GC during module work fell as follows:

| GC trace probe (3 tab rounds, 600 rows) | Narrow 44 MiB before | Narrow after | Standard 160 MiB before | Standard after |
| --- | ---: | ---: | ---: | ---: |
| Main-thread GC events | 77 | 20 | 51 | 10 |
| Total main-thread GC pause | 272.1 ms | 75.9–92.1 ms | 240.3 ms | 41.0 ms |
| Longest GC pause | 32.55 ms | 10.1–10.9 ms | 16.18 ms | 11.89 ms |

Before the change, narrow-profile major collections were mostly
`external finalize` (detached DOM from the previous tab) and slowed the
Modules return to about 470–480 ms. After the change the narrow return was
about 348 ms and standard about 301 ms. The remaining ~47–55 ms `frameMs`
outliers occur sporadically on the first Modules return in both profiles;
the trace showed only the ~10 ms click/render task and ~2–3 ms style/layout in
that interval, with no main-thread GC or long task. They are rAF/frame
delivery delays in headless Chromium, not GC pauses; the saved narrow tab
frame p95 improved from 50.4 ms to 24.0 ms, while the same run's standard
profile recorded 53.1 ms from one such delivery outlier.

### Why the 64 MB flag reports a 160 MiB heap limit

`--max-old-space-size=64` limits old-generation space to 64 MiB. The value
reported by `performance.memory.jsHeapSizeLimit` is larger: it also includes
the young-generation/semi-space reservation. In this Chromium build, direct
probes with explicit values measured
`jsHeapSizeLimit = max-old-space-size + 3 × max-semi-space-size`:

| Old-space flag | Semi-space flag | Reported limit |
| ---: | ---: | ---: |
| 64 MiB | default (32 MiB in this build) | 160 MiB |
| 64 MiB | 4 MiB | 76 MiB |
| 64 MiB | 8 MiB | 88 MiB |
| 64 MiB | 16 MiB | 112 MiB |
| 64 MiB | 32 MiB | 160 MiB |
| 32 MiB | 4 MiB | 44 MiB |

So 64 + 3 × 32 = 160 MiB is the old space plus the default semi-space
reservation, not proof that the old-space flag was ignored. The narrower
scenario sets both flags explicitly: `--max-old-space-size=32
--max-semi-space-size=4`, which reports a 44 MiB limit.

| Low-memory profiles (600 modules, 3 fresh-process trials each) | Standard | Narrow |
| --- | ---: | ---: |
| JS flags | `--max-old-space-size=64` | `--max-old-space-size=32 --max-semi-space-size=4` |
| Reported JS heap limit | 160.0 MiB | 44.0 MiB |
| Completed trials | 3 / 3 | 3 / 3 |
| Heap used before critical pressure | 4.9 MiB | 3.9 MiB |
| Heap used after critical pressure | 5.0 MiB | 4.0 MiB |
| DOM nodes before / after pressure | 22,742 / 22,742 | 21,259 / 21,259 |
| Visible / skipped rows before and after pressure | 15 / 585 | 15 / 585 |
| Peak sampled heap during post-pressure work | 9.6 MiB | 8.4 MiB |
| Highest peak / reported-limit ratio across trials | 0.060 | 0.201 |
| Heap after post-pressure work | 6.8 MiB | 5.2 MiB |
| Module list ready | 371.2 ms | 366.4 ms |
| Scroll frame p95 after pressure | 23.5 ms | 23.5 ms |
| Search, 16 inputs / restore 600 rows | 204.9 / 289.5 ms | 203.4 / 285.4 ms |
| Tab switch median / frame p95 | 9.1 / 53.1 ms | 9.4 / 24.0 ms |
| Rows restored after pressure work | 600 / 600 | 600 / 600 |

Both profiles completed all list, scroll, search and tab operations in every
trial with all 600 rows present and no browser errors. Peak sampled heap
stayed far below the reported limit in every trial (highest ratios 0.060 and
0.201). Tab frame p95 is sensitive to headless rAF delivery: the standard
sample had one ~54 ms first-return frame while the narrow sample had one
~54 ms frame too, and trace probes showed no GC or long main-thread task inside
such intervals. The remaining narrow GC cost is real but much smaller than
before (20 events, 75.9–92.1 ms total, max ~11 ms). This is a headless Chromium
constraint, not a guarantee for a specific Android device.

### Regression budgets and CI gate

`tools/webui/perf-budgets.json` stores the budgets checked by
`npm run perf:check` (or `node perf.mjs --check`; use `--budgets <file>` to
override the file). The budgets assume the default 600-module fixture and
three trials. Structural checks catch lost culling or rows: all 600 rows must
have `content-visibility: auto`, the skipped-row ratio must stay at least 0.8,
the visible-row ratio at most 0.1, and search restore must return all 600 rows.
Low-memory checks require both profiles to complete all three trials with 600
rows restored, reported limits at most 168 MiB (standard) and 64 MiB (narrow)
so a dropped flag fails, and peak ratios at most 0.25 and 0.4. Timing caps
(for example 1,000 ms for list ready, 1,000 ms for search restore, 1,000 ms for
the Modules return, 60 ms tab-switch p95, 120 ms tab-switch frame p95 and
900 ms for low-memory search restore/return) keep about 1.8 times or more
headroom over the slowest calibrated CI run while catching order-of-magnitude
regressions. Heap caps are 8 MiB at top and 16 MiB after work, which still fail
if the older Preact vnode path (about 14 MiB / 26 MiB) returns; DOM caps are
40,000 and 120,000 nodes. There are 40 checks in total. Failures print
`PERF BUDGET FAIL` lines to stderr and exit non-zero, while the JSON result
still goes to stdout.

The `webui` job in `.github/workflows/build.yml` runs
`npm run perf:check -- --trials 3` after the source and bundled browser tests.
`.github/workflows/webui-perf.yml` is a manual-only workflow that runs the
same budget check on the self-hosted runner alone and uploads
`webui-perf-results.json` as an artifact, so the gate can be repeated and
calibrated without starting the full build and publish jobs.
The browser suite also has
`long-module-culling-keeps-search-keyboard-focus-and-screen-reader-tree` on a
300-module fixture: it verifies that an off-screen row is skipped by
`content-visibility` yet stays in the accessibility tree (`ariaSnapshot` and
`getByRole`), focus scrolls and renders it before Enter opens the detail,
filtering keeps focus on the search field, Tab reaches the filtered row, and
clearing the search restores 300 rows with focus preserved. The test passed in
both source and bundle projects with Brave 159.

### Self-hosted browser checks

Both workflows use the runner's local Playwright cache. `npm run ci:browser`
ensures the pinned Chromium headless shell is present and opens a test page.
Only missing shared libraries trigger `install-deps chromium`, which requires
system package installation privileges. A failed launch after that step
fails the job. Set `KAGAMI_BROWSER_EXECUTABLE_PATH` to use a local browser.

The build runs up to four independent browser contexts at a time. Set the
`KAGAMI_BROWSER_WORKERS` repository variable to an integer from 1 through 6
to tune concurrency. The local default is one. The performance budget check
runs separately after all contexts close so other browser tests cannot
compete with the measurements.

```sh
KAGAMI_BROWSER_WORKERS=4 npm --prefix tools/webui run test:browser
```

The build summary reports elapsed time and child process CPU time for the
browser suite, native fixtures and package step. Average cores used is CPU
time divided by elapsed time. CPU affinity counts eligible logical CPUs.
The visible cgroup v2 quota can limit the CPU time shared by those CPUs.
Downloads and other setup steps have their own timings in Actions.

### Self-hosted CI calibration

The standalone `WebUI performance` workflow ran three times on the self-hosted
Linux runner on 2026-12-24 (workflow run IDs 51479902997, 51479915444 and
51479927923; Chrome 153.0.8010.12 headless, Node v22.24.0, Linux
6.8.0-155-generic x64). The initial run failed before the budget check because
Chromium could not load `libatk-1.0.so.0`. Installing Playwright's system
dependencies resolved that error. The pre-calibration 32-check budget
passed in every run with these values:

| Self-hosted CI, 3 runs (min / median / max) | Min | Median | Max |
| --- | ---: | ---: | ---: |
| Module list ready | 485.9 ms | 490.1 ms | 494.8 ms |
| Scroll frame median / p95 | 16.7 / 16.7 ms | 16.7 / 16.8 ms | 16.7 / 33.4 ms |
| Module search, 16 inputs | 270.1 ms | 286.7 ms | 288.6 ms |
| Restore 600 rows after search | 398.6 ms | 400.3 ms | 409.2 ms |
| Tab switch median / p95 | 7.8 / 17.1 ms | 8.3 / 17.7 ms | 9.1 / 18.8 ms |
| Tab frame median / p95 | 16.7 / 23.3 ms | 17.0 / 24.2 ms | 17.5 / 26.8 ms |
| Return to Modules, all rows ready | 429.6 ms | 431.5 ms | 456.3 ms |
| JS heap at top / after work | 3.15 / 4.50 MiB | 3.15 / 4.50 MiB | 3.15 / 4.51 MiB |
| Low standard: list ready / return | 487.7 / 451.4 ms | 488.5 / 462.2 ms | 503.0 / 488.1 ms |
| Low standard: peak heap / limit ratio | 7.88 MiB / 0.056 | 8.06 MiB / 0.060 | 8.10 MiB / 0.060 |
| Low narrow: list ready / return | 484.7 / 461.9 ms | 488.3 / 462.8 ms | 492.9 / 480.3 ms |
| Low narrow: peak heap / limit ratio | 7.74 MiB / 0.179 | 8.04 MiB / 0.183 | 8.12 MiB / 0.185 |
| Low standard / narrow frame p95 | 31.3 / 20.3 ms | 25.6 / 21.6 ms | 31.3 / 23.1 ms |

Based on this distribution the budgets were tightened: list ready 1,500 →
1,000 ms, search 1,000 → 750 ms, search restore 1,500 → 1,000 ms, Modules
return 1,200 → 1,000 ms, tab-switch p95 120 → 60 ms, tab frame p95 200 →
120 ms, heap at top 64 → 8 MiB, heap after work 128 → 16 MiB, standard peak
ratio 0.75 → 0.25 and narrow peak ratio 0.9 → 0.40. Eight low-memory timing
checks (list ready, search restore, Modules return and tab frame p95 for both
profiles) were added. The 40-check set passes all three saved CI results with
at least 1.8 times headroom over the slowest observed timing (structural exact
checks and the reported-limit check remain intentionally tight). A fourth
verification run with the calibrated budgets, run 51482745262, passed with
`PERF BUDGETS OK: 40 checks passed.` (list ready 479.1 ms, search 285.4 ms,
search restore 398.5 ms, Modules return 427.8 ms, heap at top 3.15 MiB; low
standard peak 8.12 MiB / ratio 0.056, narrow peak 7.92 MiB / ratio 0.184,
narrow frame p95 30.3 ms).

### Adaptive module-list mounting and row containment

Large module lists still mount the first 24 rows in the first paint (the
browser regression expects that first batch), then double the batch on each
following animation frame up to 128 rows (`ROW_BATCH_MAX`) instead of adding
24 rows per frame throughout. The batch size resets to 24 on a new row set.
Row SVG icons are created once per document/name/class as templates and
cloned with `cloneNode(true)` instead of rebuilding SVG elements and a `<use>`
node for every row. Culled module rows, mount outcomes and long disclosures
also declare `contain: layout style` alongside `content-visibility: auto`.
No blur, colors, motion or observable row behavior changed. The full browser
suite passed 315/315 scenarios (source and bundle).

### On-device Android measurement status

The real-device run was completed on 2026-12-24 on a physical OnePlus CPH2653
(Android 17, WebView 161.0.8219.7) with these changes and a harness refresh
lock; details and limits are in
[`android-webview-measurement.md`](android-webview-measurement.md) and the raw
JSON is `docs/webui-android-results.json`. The device held its 90 Hz display
mode during all six trials and WebView rAF matched it at 11.1 ms (90.09 Hz
observed), so slow-frame percentages are usable (1.96-6.62%). All six trials
(3 normal, 3 pressure) mounted, restored and retained 600 rows with no harness
error. Median list ready was 320.9 ms (normal) and 313.1 ms (pressure); median
search restore 113.5 ms and 96.1 ms; median Modules return ready 130.0 ms and
92.8 ms. Median peak PSS summed over the app and WebView renderer was
349.7 MiB in normal mode and 356.4 MiB in pressure mode (final 345.2 and
342.9 MiB); peak RSS was 708.8 and 714.5 MiB (final 704.2 and 702.5 MiB).
SurfaceFlinger latency was not available. The earlier run on the same device
(commit `234c2f0`) had median list ready 695.9/718.7 ms, search restore
416.5/419.7 ms, Modules return ready 412.2/416.1 ms and peak PSS
388.1/522.8 MiB, with a 60 Hz rAF cadence under a reported 120 Hz display
mode; the 90 Hz cadence and the WebUI changes above both affect the
difference. The 120 Hz display mode could not be forced again from adb, so
the 120 Hz path remains unverified.

These Android numbers are separate from the headless Chromium figures above;
do not compare them as the same hardware profile. The harness and driver live
in `tools/webui/android/`; rerun with
`measure-android.mjs --trials 3 --modes normal,pressure --output
docs/webui-android-results.json` on the same device, WebView version and
display state.

Reproduce and overwrite the saved baseline from the repository root:

```sh
(cd tools/webui && npm run perf -- --trials 3 --output ../../docs/webui-performance-results.json)
(cd tools/webui && npm run perf:check -- --trials 3)
```

Optional overrides: `KAGAMI_PERF_MODULES` (long-list size, default 600),
`KAGAMI_PERF_TRIALS` (default 3), `KAGAMI_PERF_OUTPUT` (JSON file) and
`KAGAMI_BROWSER_EXECUTABLE_PATH` (Chrome/Chromium/Brave binary). Running
`npm --prefix tools/webui run perf` without `--output` still prints the JSON
to stdout, now including `fixture`, `culling`, `lowMemory` (with `profiles`
and per-trial `samples`) and `notes`.
