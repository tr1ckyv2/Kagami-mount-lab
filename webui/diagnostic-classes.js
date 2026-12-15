// SPDX-License-Identifier: MIT
// Only developer-defined classes can leave the WebUI. Never use visible text,
// module IDs, paths, form values, or arbitrary datasets as diagnostic labels.
export const DIALOG_CLASSES = new Set('conflict-warning ci-welcome theme language config-editor module-mode rule-editor checkpoint-create rule-remove clear-logs hide-remove recovery-reset lkm-load lkm-unload hidden-paths partition-add kmi-override apk-remove apk-stage app-launcher hosts-schedule hosts-inspect hosts-allow hosts-deny hosts-sources dns-editor checkpoint-restore module-filter partition-remove experimental workspace-create workspace-remove workspace-launch workspace-fixture'.split(' '));
const cardKeys = new Set('about-link apk-management apk-remove apk-stage background boot-backends boot-error boot-protection brand checkpoint credits diagnose-export diagnostic-pause diagnostics dns-connected dns-routing export-diagnostics feature-engine feature-visibility feature-rules feature-lifecycle feature-diagnostics feature-list filesystems glass-blur hide-paths hooks hosts-blocking hosts-downloads hosts-live hosts-live-status kasumi-behavior kasumi-links kasumi-status kasumi-visibility lkm-actions lkm-settings log-results log-toolbar log-type logging-settings metrics module-count module-heading module-info module-intro module-mode module-results module-rules module-toolbar mount-breakdown mount-settings mount-summary mounted-count mounts native-diagnostics offline-compare offline-comparison-result offline-report offline-summary overview partition-details paths preferences project-links quick-paths rro-report runtime-status storage system-details telegram-links unload-details'.split(' '));
const cardActions = new Set('apk-remove apk-stage app-launcher check-updates checkpoint-create checkpoint-restore choose-background clear-logs config-edit copy-boot-report copy-diagnostics copy-logs dns-editor export-diagnostics features-diagnose gallery hide-add hide-remove hosts-allow hosts-deny hosts-hours hosts-inspect-domain hosts-live hosts-protocol hosts-sources kmi-edit lkm-load lkm-unload log-type module-detail module-filter module-mode obscura-settings offline-clear offline-compare-clear offline-compare-copy offline-compare-file offline-compare-import offline-compare-toggle offline-copy offline-file offline-import offline-toggle open-about open-boot-logs open-telegram open-view partition-add partition-remove partition-scan preference recovery-reset refresh reset-background retry-mutation retry-resource rule-add rule-edit rule-remove'.split(' '));
const views = new Set('about conflicts diagnostics dns hide lkm logs module offline-report partitions rules storage workspaces'.split(' '));
const fields = new Set(['theme', 'language']);
const configFields = new Set('kasumi_enabled enable_stealth enable_overlay_xattr_hide enable_mount_hide enable_maps_spoof enable_statfs_spoof enable_selinux_fix enable_kstat_spoof enable_merge_dir enable_managed_hide enable_rule_bypass enable_safe_rule_retire enable_quiesce enable_kernel_debug debug verbose moduledir work_dir mirror_dir mirror_img mirror_img_size_mb mountsource fs_type mount_backend overlay_writable overlayfs_enabled magic_mount_enabled'.split(' '));
const generic = new Set(['row', 'section', 'metric', 'info', 'overview', 'rule', 'disclosure', 'setting']);

export function surfaceClass(value) {
  if (typeof value !== 'string') return '-';
  const split = value.indexOf('.');
  const group = value.slice(0, split), key = value.slice(split + 1);
  if (group === 'dialog' && DIALOG_CLASSES.has(key) ||
      group === 'view' && views.has(key) ||
      group === 'setting' && configFields.has(key) ||
      group === 'card' && (cardKeys.has(key) || cardActions.has(key) || fields.has(key) || generic.has(key))) return value;
  return '-';
}
export function cardClass(node, control) {
  // No traversal or allocations are needed unless diagnostics are enabled.
  const action = control?.dataset?.action;
  if (action === 'preference' && fields.has(control.dataset.key)) return 'card.' + control.dataset.key;
  if (action === 'config-edit' && configFields.has(control.dataset.field)) return 'setting.' + control.dataset.field;
  if (action === 'open-view' && views.has(control.dataset.view)) return 'view.' + control.dataset.view;
  if (cardActions.has(action)) return 'card.' + action;
  const item = node?.closest?.('.list-row,.section,.metric,.info-row,.runtime-overview,.rule-row,.disclosure,.setting-item,[data-key]');
  if (!item) return '-';
  if (item.classList.contains('setting-item')) {
    const name = item.dataset.key?.slice(6);
    if (configFields.has(name)) return 'setting.' + name;
  }
  if (item.matches('.info-list > div')) return 'card.info';
  if (cardKeys.has(item.dataset.key)) return 'card.' + item.dataset.key;
  for (const [css, label] of fallback) if (item.classList.contains(css)) return 'card.' + label;
  // A keyed descendant may be dynamic. Only attribute its enclosing static section.
  const section = item.closest('.section');
  return cardKeys.has(section?.dataset.key) ? 'card.' + section.dataset.key : section ? 'card.section' : '-';
}
const fallback = [
  ['list-row', 'row'], ['section', 'section'], ['metric', 'metric'],
  ['info-row', 'info'], ['runtime-overview', 'overview'], ['rule-row', 'rule'],
  ['disclosure', 'disclosure'], ['setting-item', 'setting'],
];
