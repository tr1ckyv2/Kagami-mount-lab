// SPDX-License-Identifier: MIT
export const moduleFilters = Object.freeze([
  ['all', 'ui.all'], ['active', 'ui.mounted'], ['pending', 'ui.pendingActivation'],
  ['conflict', 'ui.conflicts'], ['unknown', 'ui.unverified'], ['xposed', 'ui.xposedFramework'],
  ['zygisk-provider', 'ui.zygiskProvider'], ['auto'], ['kasumi'], ['overlay'], ['magic'], ['none'],
]);
const allowedFilters = new Set(moduleFilters.map(([id]) => id));
const MAX_VIEWS = 5;
export function viewSettings(input) {
  const filter = allowedFilters.has(input?.filter) ? input.filter : 'all';
  const query = typeof input?.query === 'string' ? input.query.slice(0, 120) : '';
  const order = input?.order === 'name' ? 'name' : 'default';
  return { filter, query, order };
}
export function savedViews(input) {
  const rows = [];
  if (Array.isArray(input)) for (const item of input.slice(0, MAX_VIEWS)) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name) || rows.some(row => row.name === name)) continue;
    rows.push({ name, ...viewSettings(item) });
  }
  return rows;
}
export function saveView(input, name, settings) {
  if (typeof name !== 'string') return null;
  name = name.trim();
  if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name)) return null;
  const rows = savedViews(input);
  const at = rows.findIndex(row => row.name === name);
  if (at < 0 && rows.length >= MAX_VIEWS) return null;
  rows[at < 0 ? rows.length : at] = { name, ...viewSettings(settings) };
  return rows;
}
export function moduleRole(module) {
  if (['rezygisk', 'zygisksu', 'yukizygisk'].includes(module.id)) return 'ui.zygiskProvider';
  if (['zygisk_vector', 'zygisk_lsposed', 'riru_lsposed'].includes(module.id)) return 'ui.xposedFramework';
  return null;
}
export function hasKagamiMount(module) {
  return !module.runtime?.error && ['overlay', 'magic', 'kasumi'].includes(module.runtime?.backend)
    && ['mounted', 'partial'].includes(module.runtime?.state);
}
export function moduleMatches(module, filter, { readFailed = false, conflicts = null } = {}) {
  switch (filter) {
    case 'all': return true;
    case 'active': return !readFailed && hasKagamiMount(module);
    case 'pending': return !readFailed && module.pending === true;
    case 'unknown':
      return readFailed || !['mounted', 'partial', 'unmounted'].includes(module.runtime?.state)
        || Boolean(module.runtime?.error || module.nativeOnly || module.runtime?.backend === 'native');
    case 'conflict': return conflicts?.has(module.id) ?? false;
    case 'xposed': return moduleRole(module) === 'ui.xposedFramework';
    case 'zygisk-provider': return moduleRole(module) === 'ui.zygiskProvider';
    default: return module.mode === filter;
  }
}
const conflictIndexes = new WeakMap();
export function conflictModuleIds(rows) {
  if (!Array.isArray(rows)) return null;
  let ids = conflictIndexes.get(rows);
  if (!ids) {
    ids = new Set();
    for (const row of rows) {
      for (const id of row.modules ?? []) ids.add(id);
      for (const child of row.descendants ?? []) for (const id of child.modules ?? []) ids.add(id);
    }
    conflictIndexes.set(rows, ids);
  }
  return ids;
}
