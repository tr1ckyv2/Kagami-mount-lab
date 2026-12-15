// SPDX-License-Identifier: MIT
export const projectLinks = [['Kagami Mount Lab', 'https://github.com/tr1ckyv2/Kagami-mount-lab'], ['Original Kagami', 'https://github.com/Rouyashiki/Kagami'], ['Kasumi Next', 'https://github.com/tr1ckyv2/kasumi-next'], ['tr1ckyv2', 'https://github.com/tr1ckyv2'], ['Anatdx', 'https://git.anatdx.com/Anatdx/kagami']];
const repo = projectLinks[0][1];
export const releaseLink = repo + '/releases/latest';
export function buildLink(id) {
  return repo + '/actions/' + (/^[1-9][0-9]{0,18}$/.test(String(id)) ? 'runs/' + id : 'workflows/build.yml');
}
export function isAboutLink(url) {
  return typeof url === 'string' && (projectLinks.some(([, href]) => href === url)
    || url === releaseLink || url === buildLink(url.split('/').pop()));
}
