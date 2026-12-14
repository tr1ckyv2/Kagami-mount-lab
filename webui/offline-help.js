// SPDX-License-Identifier: MIT
export const MAX_HELP_BYTES = 64 * 1024;
export const projectHelp = [
  'Kagami Mount Lab',
  '',
  'Status: see the current mount, storage and diagnostics evidence. A package or API match alone does not verify a live mount.',
  '',
  'Modules: inspect observed mount state and preview ordinary backend selections before saving. A pending update may require a restart.',
  '',
  'Hosts: inspect enabled sources and the prepared file. A blocked entry in the file does not establish how an app resolves a domain.',
  '',
  'Settings: make a configuration checkpoint before an intended change. This is not a backup of apps, their data, or kernel state.',
].join('\n');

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
