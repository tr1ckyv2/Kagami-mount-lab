// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));

function fallbackSprite(mode) {
  const file = path.resolve(directory, '../../webui/assets/icons.svg');
  const external = readFileSync(file, 'utf8');
  if (mode !== 'inline') return external;
  return external
    .replace('<svg xmlns="http://www.w3.org/2000/svg">',
      '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">')
    .replaceAll(' id="', ' id="kg-icon-');
}

export function iconSprite(mode) {
  try {
    return execFileSync('cargo', [
      'run', '--quiet', '--locked', '--offline',
      '--manifest-path', path.join(directory, 'icon-sprite/Cargo.toml'),
      '--target-dir', path.resolve(directory, '../../build/webui-icon-sprite'),
      '--', mode, path.join(directory, 'node_modules/lucide-static/icons'),
    ], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    // Hosts without a Rust toolchain can still build the offline sprite from
    // the checked-in generated copy. CI keeps regenerating it from source.
    return fallbackSprite(mode);
  }
}
