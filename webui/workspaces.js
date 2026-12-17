// SPDX-License-Identifier: MIT
import { button, e, notice, resourceState, section } from './ui.js';

export const workspaceAlias = /^[a-z][a-z0-9-]{0,23}$/;
export const workspacePackage = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
export const fixturePresets = ['off', 'empty', 'sample'];
export const workspaceStateLabels = {
  active: 'Active Android user', registered: 'Registered',
  created: 'Not registered',
  missing: 'Android user missing or ownership unverified', pending: 'Creation unconfirmed',
};

export function validateWorkspace(alias, pkg) {
  if (typeof alias !== 'string' || !workspaceAlias.test(alias))
    throw new Error('Use a lowercase workspace name (1–24 letters, digits or hyphens).');
  if (pkg !== undefined && (typeof pkg !== 'string' || pkg.length > 200 || !workspacePackage.test(pkg)))
    throw new Error('Enter a valid installed package name.');
}

export function workspaceList(value) {
  if (!Array.isArray(value) || value.length > 128) throw new Error('Invalid workspace inventory.');
  return value.map(item => {
    if (!item || typeof item.package !== 'string') throw new Error('Invalid workspace entry.');
    validateWorkspace(item.alias, item.package);
    if (item.user_id !== null && (!Number.isSafeInteger(item.user_id) || item.user_id <= 0))
      throw new Error('Invalid Android workspace user.');
    if (!Object.hasOwn(workspaceStateLabels, item.state)) throw new Error('Unknown workspace state.');
    if (item.fixture !== undefined && !fixturePresets.includes(item.fixture)) throw new Error('Invalid workspace fixture.');
    return { alias: item.alias, package: item.package, user_id: item.user_id, state: item.state,
      fixture: item.fixture || 'off', selected: item.selected === true };
  });
}

export function workspacesPage(s) {
  const resource = s.resources.workspaces;
  if (s.preview) return notice('Android QA workspaces', 'An Android device is required.');
  const ready = resource.ready && !resource.error && !resource.loading;
  const busy = Object.entries(s.mutations).some(([key, op]) => key.startsWith('workspace:') && op.phase === 'saving');
  const rows = (resource.data || []).map(({ alias, package: pkg, user_id: id, state, fixture, selected }) => {
    const registered = ['active', 'registered'].includes(state);
    const managed = registered || state === 'created';
    const disable = !ready || busy || !managed;
    const attrs = { 'data-workspace': alias, disabled: disable };
    return section(alias, `<p class="supporting"><code dir="ltr">${e(pkg)}</code> · Android user ${e(id ?? '—')} · ${e(workspaceStateLabels[state])}</p>
      <p class="supporting">Fixture: ${e(fixture)}${selected ? ' · selected for next boot' : ''}</p>
      <div class="toolbar" style="flex-wrap:wrap">${button('workspace-register', 'Register app', { ...attrs, disabled: disable || registered })}
      ${button('workspace-fixture', 'Fixture preset', attrs)}
      ${button('workspace-select', 'Switch user', { ...attrs, disabled: disable || !registered })}
      ${button('workspace-launch', 'Switch and launch', { ...attrs, disabled: disable || !registered })}
      ${button('workspace-remove', 'Remove workspace', { ...attrs, disabled: disable || state === 'active' }, 'text')}</div>`, { key: 'workspace-' + alias });
  }).join('');
  const observation = s.resources.workspaceFixture;
  const published = observation?.ready && !observation.error ? observation.data : 'unverified';
  return `<p class="supporting">Android manages app data and permissions. Fixtures are public and change after a reboot. Never put secrets in the fixture path.</p>
    <p class="supporting">Published this boot: ${e(published || 'unverified')} · <code dir="ltr">/system/etc/kagami-workspace/fixture.json</code></p>
    <div class="toolbar">${button('workspace-create', 'Create workspace', { disabled: !ready || busy }, 'filled')}</div>
    ${resourceState(resource, 'workspaces')}${rows || (ready ? notice('No workspaces yet', 'Create a workspace for an app already installed in the owner profile.') : '')}`;
}
