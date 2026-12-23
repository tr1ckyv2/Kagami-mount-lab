// SPDX-License-Identifier: MIT
export const MAX_HELP_BYTES = 64 * 1024;
// Bundled text only. No links, remote requests, or executable examples.
export const projectGuide = [
  { title: 'Getting around', entries: [
    ['Status', 'Shows boot protection, observed mounts, storage and diagnostics. Matching package or API versions alone do not verify a live mount.'],
    ['Modules', 'Find installed modules and inspect the backend used on the current boot. Pending changes may require a restart.'],
    ['Kasumi Next', 'Shows controller connection, kernel compatibility and reported module status.'],
    ['Hosts & DNS', 'Check whether the prepared hosts file is loaded and when sources last updated. A listed domain does not prove how a particular app resolves it.'],
    ['Settings', 'Manage appearance and configuration checkpoints. A checkpoint is not a backup of apps, app data or kernel state.'],
  ] },
  { title: 'Mount Lab · Diagnostics', entries: [
    ['Run feature diagnostics', 'Reads available evidence from the running kernel. It does not change feature settings or rules.'],
    ['Working / Off', 'Working means the check found supporting evidence. Off means the preference is disabled. Neither is a guarantee of app-specific behavior.'],
    ['Unsupported / Unavailable this boot', 'The running kernel did not advertise the required support, or the required runtime component was not available on this boot. A saved switch can still be on.'],
    ['Unverified', 'The WebUI could not confirm the current state. Treat it as unknown, not as working or failed.'],
    ['Mount Lab / Kernel Hooks', 'The reported capability list and technical evidence for this boot. An entry in the list is not proof that it is active for every app.'],
  ] },
  { title: 'Mount Lab · Behavior and policy', entries: [
    ['Enable Kasumi Next', 'Requests use of the Kasumi Next backend where the running kernel and module are compatible.'],
    ['Enable Stealth', 'The main switch for optional visibility-altering behavior. Individual controls still depend on kernel support.'],
    ['Policy owner', 'Identifies which supported manager or local policy supplies decisions for app identities. The saved owner and the live result can differ.'],
    ['Check UID decision', 'Shows the current decision for an Android user ID on this boot. It does not change the policy.'],
    ['Concealed apps / Excluded apps', 'The allow and deny lists are inputs to the policy. A saved entry is not proof that its rule was applied.'],
    ['Add root detector apps', 'A preset selector under app policy. It lists candidate apps; its presence does not establish whether detection works or is prevented.'],
  ] },
  { title: 'Mount Lab · Visibility', entries: [
    ['Mount hide', 'Changes which mount records are reported to selected processes. It does not remove a mount.'],
    ['Hide OverlayFS xattrs', 'Changes visibility of certain OverlayFS extended attributes. File contents are unaffected.'],
    ['Maps spoof', 'Alters reported metadata in process memory maps. It does not change the memory mappings themselves.'],
    ['Statfs spoof', 'Alters the filesystem type reported by a filesystem-stat query. It does not convert the filesystem.'],
    ['SELinux Guard', 'A kernel-dependent control for how certain SELinux interface results are handled. It is not a general SELinux protection status indicator.'],
  ] },
  { title: 'Mount Lab · Rule engine', entries: [
    ['Kstat spoof', 'Alters reported file metadata for matching rules without changing the underlying file attributes.'],
    ['Merge directory', 'Combines module directory entries with entries already visible at the destination.'],
    ['Managed hide', 'A visibility control for paths managed by Kasumi Next rules. It does not delete files.'],
    ['Rule bypass policy', 'An advanced option that changes policy scope for marked rules. A saved rule and a live policy decision are separate.'],
    ['Safe rule retirement', 'Tracks replaced rules so the previous rule can be restored when its replacement is removed.'],
  ] },
  { title: 'Mount Lab · Reported values and rule lists', entries: [
    ['Process camouflage / Camouflage rules', 'Changes a reported process label. The rule list shows saved entries; it does not change what code the process runs.'],
    ['Property spoof / Property rules', 'Changes reported system property values. It does not change the installed firmware or hardware. The standard property action loads a preset, not a compatibility check.'],
    ['uname spoof', 'Changes reported kernel identity fields. It does not change the running kernel.'],
    ['Cmdline spoof', 'Changes the reported kernel command-line text. It does not change how the device booted.'],
    ['Whiteout rules', 'Can exclude a module-provided path from the merged directory view without deleting the original system file.'],
    ['statx override', 'Changes some reported mount-related attribute flags. It does not change the mount or file itself.'],
    ['d_path cleanup', 'Changes how certain resolved paths are reported. It does not move or rename files on disk.'],
  ] },
  { title: 'Mount Lab · Lifecycle', entries: [
    ['Unload quiesce', 'Requests an orderly pause before removing a loaded kernel module. It does not make a built-in component unloadable.'],
  ] },
];

export async function readLocalHelp(file) {
  if (!file || typeof file.name !== 'string' || !/\.(md|txt)$/i.test(file.name) ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_HELP_BYTES)
    throw new Error('INVALID_HELP_FILE');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_HELP_BYTES) throw new Error('INVALID_HELP_FILE');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!text.trim() || text.includes('\0')) throw new Error('INVALID_HELP_FILE');
  return text;
}
