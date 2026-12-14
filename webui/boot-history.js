// SPDX-License-Identifier: MIT
const counts = ['added', 'changed', 'removed'];

export function validateBootHistory(input) {
  if (input?.schema !== 1 || !['observed', 'no_baseline'].includes(input.status))
    throw new Error('Invalid boot inventory result');
  if (input.status === 'no_baseline') return { schema: 1, status: input.status };
  if (!counts.every(key => Number.isInteger(input[key]) && input[key] >= 0 && input[key] <= 256) ||
      input.added + input.changed > 256 || input.changed + input.removed > 256)
    throw new Error('Invalid boot inventory counts');
  return { schema: 1, status: input.status, ...Object.fromEntries(counts.map(key => [key, input[key]])) };
}
