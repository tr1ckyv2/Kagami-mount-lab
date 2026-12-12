// SPDX-License-Identifier: MIT
export const DNS_PROFILES = ['off', 'quad9', 'google', 'cloudflare', 'adguard', 'cleanbrowsing', 'custom'];
const ipv4 = value => typeof value === 'string' &&
  /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value) &&
  value.split('.').every(part => Number(part) <= 255);

export function dnsProfileArgs(profile, primary = '', secondary = '') {
  if (!DNS_PROFILES.includes(profile)) throw new Error('Invalid DNS profile');
  if (profile !== 'custom') return [profile];
  primary = String(primary).trim();
  secondary = String(secondary).trim() || primary;
  if (!ipv4(primary) || !ipv4(secondary)) throw new Error('Enter valid IPv4 addresses');
  return [profile, primary, secondary];
}

export function parseDnsStatus(output, connection = '') {
  const rows = output.trimEnd().split(/\r?\n/);
  if (rows.length !== 3) throw new Error('Invalid DNS status');
  const profile = rows[0].split(/\s+/)[0];
  if (!DNS_PROFILES.includes(profile)) throw new Error('Invalid DNS profile');
  const [kind, primary, secondary] = rows[1].split(/\s+/);
  const custom = kind === 'custom' && ipv4(primary) && ipv4(secondary) ? [primary, secondary] : ['', ''];
  const [applied] = rows[2].split(' ');
  if (DNS_PROFILES.includes(applied) && applied !== 'off' && rows[2] === `${applied} (IPv4)`) {
    const connected = connection.trim() === `connected ${applied} (IPv4)`;
    return { profile, custom, applied, state: connected ? 'connected' : 'unknown' };
  }
  const statuses = {
    inactive: 'inactive', 'inactive (profile changed)': 'inactive',
    'pending (Android settings)': 'pending', 'blocked (Android Private DNS)': 'blocked',
    'failed (Android settings unavailable)': 'unavailable', failed: 'failed',
  };
  return { profile, custom, applied: null, state: Object.hasOwn(statuses, rows[2]) ? statuses[rows[2]] : 'unknown' };
}
