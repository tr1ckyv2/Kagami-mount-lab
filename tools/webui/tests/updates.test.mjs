import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../../../webui/updates.js', import.meta.url), 'utf8');
for (const [run, version, release, ci] of [
  [129, 'v0.1.8', 'A new release is available', 'A new CI build is available'],
  [130, 'v0.1.9', 'You’re using the latest release', 'You’re using the latest CI build'],
  [131, 'v0.1.10', 'No newer release', 'No newer CI build'],
  [0, 'v0.1.9', 'You’re using the latest release', 'Local build'],
]) {
  test('compare installed build ' + run, async t => {
    const code = 'const __KG_RUN__ = ' + run + ';\n' + source;
    const { checkUpdates } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
    t.mock.method(globalThis, 'fetch', async url => Response.json(url.endsWith('latest')
      ? { tag_name: 'v0.1.9', assets: [{ name: 'kagami_mount_lab-v0.1.9.zip' }] }
      : { workflow_runs: [{ event: 'push', run_number: 130, id: 1, head_sha: 'a'.repeat(40) }] }));
    const state = { resources: { meta: { data: { version } } }, route: { view: 'about' } };
    await checkUpdates(state, () => {});
    assert.ok(state.updateResults.release.startsWith(release));
    assert.equal(state.updateResults.build.number, 130);
    assert.ok(state.updateResults.build.text.startsWith(ci));
  });
}
