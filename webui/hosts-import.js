// Preview an explicitly selected local backup. This module neither reads
// paths nor writes settings. Callers must show the preview before any apply.
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 8192;
const fields = ['sources', 'allow', 'deny', 'mappings'];
const files = {
  'sources.txt': 'sources', 'whitelist.txt': 'allow',
  'blacklist.txt': 'deny', 'custom.txt': 'mappings',
  'sources_whitelist.txt': 'unsupported',
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const length = value => new TextEncoder().encode(value).byteLength;
const sourcePattern = /^https:\/\/[A-Za-z0-9.-]+\/[^\s\p{Cc}]*$/u;
const domain = value => {
  if (typeof value !== 'string' || value.length > 254) return null;
  const name = value.toLowerCase();
  if (!name.includes('.') || /^[.0-9]+$/.test(name)
      || name === 'localhost' || name.endsWith('.localhost')) return null;
  return name.split('.').every(part => part.length <= 63
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)) ? name : null;
};
function source(value) {
  if (typeof value !== 'string' || value.length > 2048 || !sourcePattern.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (!parsed.hostname || parsed.hash || parsed.username || parsed.password) return null;
    return value;
  } catch {
    return null;
  }
}
function mapping(value) {
  if (typeof value !== 'string') return null;
  const [ip, rawHost, ...extra] = value.trim().split(/\s+/);
  const host = domain(rawHost);
  if (!host || extra.length) return null;
  const octets = ip.split('.');
  if (ip !== '::' && ip !== '::1' && (octets.length !== 4
      || octets.some(n => !/^(?:0|[1-9][0-9]{0,2})$/.test(n) || Number(n) > 255))) return null;
  return ip + ' ' + host;
}

export function previewHostsImport(format, input, current = {}) {
  if (!object(current)) throw new Error('Invalid existing Hosts settings');
  const data = Object.fromEntries(fields.map(key => [key, new Set()]));
  const existing = Object.fromEntries(fields.map(key => {
    const value = current[key] ?? [];
    if (!Array.isArray(value) || value.length > MAX_ROWS || value.some(row =>
      typeof row !== 'string' || row.length > 2048)) throw new Error('Invalid existing Hosts settings');
    const canonicalize = key === 'sources' ? source : key === 'mappings' ? mapping : domain;
    return [key, new Set(value.map(canonicalize).filter(Boolean))];
  }));
  const skipped = { disabled: 0, duplicate: 0, unsupported: 0, invalid: 0, conflict: 0, limit: 0 };
  let rows = 0;
  function count() {
    if (++rows > MAX_ROWS) throw new Error('Too many Hosts backup entries');
  }
  function push(key, value) {
    if (value === null) { skipped.invalid++; return; }
    if (data[key].has(value) || existing[key].has(value)) { skipped.duplicate++; return; }
    data[key].add(value);
  }
  if (format === 'adaway') {
    if (typeof input !== 'string' || input.length > MAX_BYTES || length(input) > MAX_BYTES) {
      throw new Error('Invalid or oversized AdAway backup');
    }
    let backup;
    try { backup = JSON.parse(input); } catch { throw new Error('Invalid AdAway JSON'); }
    const recognized = ['sources', 'blocked', 'allowed', 'redirected'];
    if (!object(backup) || !recognized.every(key => own(backup, key) && Array.isArray(backup[key]))) {
      throw new Error('Not an AdAway Hosts backup');
    }
    for (const key of recognized) {
      for (const row of backup[key]) {
        count();
        if (!object(row) || typeof row.enabled !== 'boolean') { skipped.invalid++; continue; }
        if (!row.enabled) { skipped.disabled++; continue; }
        if (key === 'sources') {
          if (typeof row.allow !== 'boolean' || typeof row.redirect !== 'boolean') {
            skipped.invalid++; continue;
          }
          if (row.allow || row.redirect) { skipped.unsupported++; continue; }
          push('sources', source(row.url));
        } else if (typeof row.host !== 'string') {
          skipped.invalid++;
        } else if (/[*?]/.test(row.host)) {
          skipped.unsupported++;
        } else if (key === 'redirected') {
          if (typeof row.redirect !== 'string') { skipped.invalid++; continue; }
          const rule = mapping(row.redirect + ' ' + row.host);
          if (!rule && row.redirect.includes(':')) skipped.unsupported++;
          else push('mappings', rule);
        } else {
          push(key === 'allowed' ? 'allow' : 'deny', domain(row.host));
        }
      }
    }
  } else if (format === 'bindhosts') {
    if (!object(input)) throw new Error('Select bindhosts configuration files');
    const names = Object.keys(input);
    if (!names.length || names.length > Object.keys(files).length || names.some(name => !own(files, name))) {
      throw new Error('Unknown bindhosts configuration file');
    }
    let bytes = 0;
    for (const name of names) {
      const raw = input[name];
      if (typeof raw !== 'string' || raw.length > MAX_BYTES || (bytes += length(raw)) > MAX_BYTES) {
        throw new Error('Invalid or oversized bindhosts configuration');
      }
      const key = files[name];
      for (const row of raw.split(/\r?\n/)) {
        const value = row.split('#', 1)[0].trim();
        if (!value) continue;
        count();
        if (value.startsWith('disabled|')) { skipped.disabled++; continue; }
        if (key === 'unsupported' || (key !== 'sources' && /[*?]/.test(value))) {
          skipped.unsupported++; continue;
        }
        if (key === 'sources') push(key, source(value));
        else if (key === 'mappings') {
          const rule = mapping(value);
          if (!rule && value.includes(':')) skipped.unsupported++;
          else push(key, rule);
        } else {
          push(key, domain(value));
        }
      }
    }
  } else {
    throw new Error('Unsupported Hosts backup format');
  }
  // Do not silently choose a winner when the imported policy disagrees with
  // itself or with an existing explicit rule.
  const has = (field, name) => existing[field].has(name) || data[field].has(name);
  const seenMappings = new Map();
  for (const rule of [...existing.mappings, ...data.mappings]) {
    const host = rule.split(' ')[1];
    if (!seenMappings.has(host)) seenMappings.set(host, new Set());
    seenMappings.get(host).add(rule);
  }
  const conflicted = {
    allow: [...data.allow].filter(host => has('deny', host) || seenMappings.has(host)),
    deny: [...data.deny].filter(host => has('allow', host) || seenMappings.has(host)),
    mappings: [...data.mappings].filter(rule => {
      const host = rule.split(' ')[1];
      return has('allow', host) || has('deny', host) || seenMappings.get(host).size > 1;
    }),
  };
  for (const [key, values] of Object.entries(conflicted)) {
    for (const value of values) {
      data[key].delete(value);
      skipped.conflict++;
    }
  }
  const additions = {};
  for (const key of fields) {
    const limit = key === 'mappings' ? 16384 : 32768;
    let bytes = [...existing[key]].reduce((sum, value) => sum + length(value) + 1, 0);
    additions[key] = [];
    for (const value of data[key]) {
      const next = length(value) + 1;
      if (bytes + next > limit || (key === 'sources'
            && existing.sources.size + additions.sources.length >= 16)) {
        skipped.limit++;
        continue;
      }
      additions[key].push(value);
      bytes += next;
    }
  }
  return {
    format, additions, skipped,
    counts: Object.fromEntries(fields.map(key => [key, additions[key].length])),
  };
}
