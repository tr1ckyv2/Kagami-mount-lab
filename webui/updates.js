// SPDX-License-Identifier: MIT
const api = 'https://api.github.com/repos/tr1ckyv2/Kagami-mount-lab/';
const installedRun = Number(typeof __KG_RUN__ === 'undefined' ? '' : __KG_RUN__);

export const buildNumber = installedRun ? '#' + installedRun : 'Local build';

async function request(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(api + path, {
      signal: controller.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error();
    if (!response.body || Number(response.headers.get('Content-Length')) > 512 * 1024) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 512 * 1024) { controller.abort(); throw new Error(); }
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  } finally { clearTimeout(timer); }
}

async function stable(version) {
  const release = await request('releases/latest');
  const tag = release.tag_name;
  const semver = /^v?(\d+)\.(\d+)\.(\d+)$/;
  if (!semver.test(tag) || !release.assets?.some(a => a.name === 'kagami_mount_lab-' + tag + '.zip')) {
    return 'Release package unavailable';
  }
  if (!semver.test(version)) return { summary: 'Cannot compare installed version · ' + tag };
  const current = version.match(semver);
  const delta = tag.match(semver).slice(1).map((n,i) => Number(n) - Number(current[i+1])).find(Boolean);
  if (delta > 0) return {
    summary: 'A new release is available · ' + tag,
    notes: typeof release.body === 'string' && release.body.trim() ?
      { tag, text: release.body.slice(0, 8192), truncated: release.body.length > 8192 } : null,
  };
  if (delta < 0) return 'No newer release available';
  return 'You’re using the latest release · ' + tag;
}

async function actions() {
  const result = await request('actions/workflows/build.yml/runs?branch=main&status=success&per_page=10');
  const run = result.workflow_runs.find(r => ['push','workflow_dispatch'].includes(r.event));
  if (!run) return 'No successful main build found';
  const { run_number: number, id, head_sha: sha } = run;
  if (!Number.isSafeInteger(number) || !Number.isSafeInteger(id) || !/^[a-f0-9]{40}$/.test(sha)) throw new Error();
  const newer = installedRun > 0 && number > installedRun;
  const label = !installedRun ? 'Local build · CI comparison unavailable' :
    newer ? 'A new CI build is available' :
    number === installedRun ? 'You’re using the latest CI build' : 'No newer CI build available';
  return { text: label, number };
}

export async function checkUpdates(state, render) {
  if (state.checkingUpdates) return;
  state.checkingUpdates = true;
  state.updateResults = null;
  render();
  const [release, build] = await Promise.all([
    stable(state.resources.meta.data?.version).catch(() => 'Release check failed. Try again later.'),
    actions().catch(() => 'Build check failed. Try again later.'),
  ]);
  state.updateResults = {
    release: typeof release === 'string' ? release : release.summary,
    build,
    ...(release?.notes ? { releaseNotes: release.notes } : {}),
  };
  state.checkingUpdates = false;
  if (state.route.view === 'about') render();
}
