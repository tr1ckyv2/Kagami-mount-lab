// SPDX-License-Identifier: MIT
// Kasumi Next policy helpers shared by the WebUI and its tests.
export const POLICY_OWNERS = ['auto', 'kernelsu', 'apatch', 'manual', 'magisk', 'disabled'];
export const POLICY_OWNER_LABELS = {
  auto: 'Auto (KernelSU / APatch provider)',
  kernelsu: 'KernelSU unmount policy',
  apatch: 'APatch module-exclude policy',
  manual: 'Manual (explicit UID lists)',
  disabled: 'Disabled',
};

export function validatePolicyUid(value) {
  const text = typeof value === 'string' ? value.trim() : value;
  const uid = typeof text === 'number' ? text : Number(text);
  if (typeof text !== 'number' && typeof text !== 'string' || text === '' ||
      !Number.isInteger(uid) || uid < 1 || uid > 2147483647) {
    throw new Error('UID must be a whole number from 1 to 2147483647.');
  }
  return uid;
}

export function updatePolicyUid(policy, kind, uid, present = true) {
  if (kind !== 'allow' && kind !== 'deny') throw new Error('Unknown policy UID list.');
  const cleanUid = validatePolicyUid(uid);
  const allow = Array.isArray(policy?.allow_uids) ? [...policy.allow_uids] : [];
  const deny = Array.isArray(policy?.deny_uids) ? [...policy.deny_uids] : [];
  const list = kind === 'allow' ? allow : deny;
  const next = present
    ? (list.includes(cleanUid) ? list : [...list, cleanUid])
    : list.filter((item) => item !== cleanUid);
  if (kind === 'allow') allow.splice(0, allow.length, ...next);
  else deny.splice(0, deny.length, ...next);
  return {
    owner: POLICY_OWNERS.includes(policy?.owner) ? policy.owner : 'auto',
    include_isolated_uids: policy?.include_isolated_uids === true,
    allow_uids: allow,
    deny_uids: deny,
    use_allow_uids: allow.length > 0,
    use_deny_uids: deny.length > 0,
  };
}
