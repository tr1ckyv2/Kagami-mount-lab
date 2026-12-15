// SPDX-License-Identifier: MIT
// Pure validation and parsing helpers for stealth.profile and its UI.

export const EVASION_LIMITS = {
  comm: 15,
  propertyName: 127,
  propertyValue: 91,
  whiteoutPath: 255,
};

export const PROPERTY_FLAG_PREFIX = 2;
const encoder = new TextEncoder();

export function utf8Length(value) {
  return encoder.encode(String(value ?? '')).length;
}

export function truncateUtf8(value, maxBytes) {
  let used = 0;
  let out = '';
  for (const char of String(value ?? '')) {
    const size = utf8Length(char);
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}

function assertNoControl(value, label) {
  if (/[\u0000\r\n]/.test(value)) throw new Error(`${label} cannot contain line breaks.`);
}

export function validateUid(uid) {
  if (!Number.isInteger(uid) || uid < -1 || uid > 2147483647) {
    throw new Error('UID must be -1 or a whole number from 0 to 2147483647.');
  }
  return uid;
}

export function validateComm(value, label = 'Comm') {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is required.`);
  if (utf8Length(value) > EVASION_LIMITS.comm) {
    throw new Error(`${label} must be at most ${EVASION_LIMITS.comm} bytes.`);
  }
  assertNoControl(value, label);
  return value;
}

export function validateCamoRule({ uid, origComm, maskedComm }) {
  return {
    uid: validateUid(uid),
    origComm: validateComm(origComm, 'Original comm'),
    maskedComm: validateComm(maskedComm, 'Masked comm'),
  };
}

export function validatePropertyRule({ name, value = '', flags = 0 }) {
  if (typeof name !== 'string' || !name) throw new Error('Property name is required.');
  if (utf8Length(name) > EVASION_LIMITS.propertyName) {
    throw new Error(`Property name must be at most ${EVASION_LIMITS.propertyName} bytes.`);
  }
  assertNoControl(name, 'Property name');
  if (typeof value !== 'string') throw new Error('Property value must be text.');
  if (utf8Length(value) > EVASION_LIMITS.propertyValue) {
    throw new Error(`Property value must be at most ${EVASION_LIMITS.propertyValue} bytes.`);
  }
  assertNoControl(value, 'Property value');
  if (flags !== 0 && flags !== PROPERTY_FLAG_PREFIX) {
    throw new Error('Property flags must be 0 or 2.');
  }
  return { name, value, flags };
}

// Normalize a persisted absolute path: collapse repeated slashes and ".",
// drop trailing slashes, and reject ".." and the root directory. This mirrors
// src/core/path_rules.hpp and NoMount-Suite whiteout.rs.
export function normalizeRulePath(value, maxBytes = 4095) {
  if (typeof value !== 'string' || !value) throw new Error('Path is required.');
  assertNoControl(value, 'Path');
  if (value[0] !== '/') throw new Error('Path must be an absolute path.');
  const segments = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new Error('Path cannot contain "..".');
    segments.push(part);
  }
  if (!segments.length) throw new Error('Path must not be the root directory.');
  const normalized = '/' + segments.join('/');
  if (utf8Length(normalized) > maxBytes) throw new Error(`Path must be at most ${maxBytes} bytes.`);
  return normalized;
}

export function validateWhiteoutPath(path) {
  if (typeof path !== 'string' || !path) throw new Error('Whiteout path is required.');
  if (utf8Length(path) > EVASION_LIMITS.whiteoutPath) {
    throw new Error(`Whiteout path must be at most ${EVASION_LIMITS.whiteoutPath} bytes.`);
  }
  if (path[0] !== '/') throw new Error('Whiteout path must be an absolute path.');
  assertNoControl(path, 'Whiteout path');
  const parts = path.split('/');
  if (parts.includes('..')) throw new Error('Whiteout path cannot contain "..".');
  if (!parts.some((part) => part && part !== '.')) {
    throw new Error('Whiteout path must not be the root directory.');
  }
  return path;
}

// Validate the JSON emitted by `kagamid evasion show`.
export function normalizeEvasionProfile(raw) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
    const array = (value, name) => {
      if (value === undefined) return [];
      if (!Array.isArray(value)) throw new Error(name);
      return value;
    };
    const camo = array(raw.camo_rules, 'camo').map((rule) => {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error();
      const uid = rule.uid === undefined ? 0 : rule.uid;
      const origComm = rule.orig_comm;
      const maskedComm = rule.masked_comm === undefined ? '' : rule.masked_comm;
      if (typeof origComm !== 'string' || typeof maskedComm !== 'string') throw new Error();
      validateUid(uid);
      validateComm(origComm, 'Original comm');
      const effectiveMask = maskedComm || 'kworker/0:2';
      validateComm(effectiveMask, 'Masked comm');
      return { uid, origComm, maskedComm: effectiveMask };
    });
    const property = array(raw.property_rules, 'property').map((rule) => {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error();
      const value = rule.value === undefined ? '' : rule.value;
      const flags = rule.flags === undefined ? 0 : rule.flags;
      if (typeof rule.name !== 'string' || typeof value !== 'string') throw new Error();
      validatePropertyRule({ name: rule.name, value, flags });
      return { name: rule.name, value, flags };
    });
    const whiteouts = array(raw.whiteouts, 'whiteouts').map((path) => validateWhiteoutPath(path));
    return { camo, property, whiteouts };
  } catch (error) {
    if (error instanceof Error && error.message && /must|required|absolute|line breaks/.test(error.message)) throw new Error('Invalid evasion profile response');
    throw new Error('Invalid evasion profile response');
  }
}

export function parseProcessList(stdout) {
  const byPid = new Map();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const uid = Number(match[2]);
    const comm = match[3];
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(uid) || uid < 0
        || !comm || /[\u0000\r\n]/.test(comm)) continue;
    byPid.set(pid, { pid, uid, comm });
  }
  return [...byPid.values()].sort((a, b) => a.pid - b.pid).slice(0, 200);
}

export function parsePackageList(stdout) {
  const byName = new Map();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^package:([A-Za-z0-9_.-]+)\s+uid:(\d+)\s*$/.exec(line.trim());
    if (!match) continue;
    const uid = Number(match[2]);
    if (!Number.isSafeInteger(uid) || uid < 0) continue;
    byName.set(match[1], { package: match[1], uid });
  }
  return [...byName.values()].sort((a, b) => a.package.localeCompare(b.package)).slice(0, 500);
}

export function defaultOriginalComm(processes, uid, packageName) {
  const running = processes.find((item) => item.uid === uid);
  return running ? running.comm : truncateUtf8(packageName, EVASION_LIMITS.comm);
}
