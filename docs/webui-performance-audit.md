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

```sh
npm --prefix tools/webui ci
npm --prefix tools/webui run bundle
npm --prefix tools/webui run test:api
(cd tools/webui && npx --no-install playwright-core install chromium)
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
