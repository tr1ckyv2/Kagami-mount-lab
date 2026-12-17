// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));

export function iconSprite(mode) {
  return execFileSync('cargo', [
    'run', '--quiet', '--locked', '--offline',
    '--manifest-path', path.join(directory, 'icon-sprite/Cargo.toml'),
    '--target-dir', path.resolve(directory, '../../build/webui-icon-sprite'),
    '--', mode, path.join(directory, 'node_modules/lucide-static/icons'),
  ], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
}
