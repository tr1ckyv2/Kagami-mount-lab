// SPDX-License-Identifier: MIT
// Keep only the active dictionary and a lazy English fallback in memory.
// Factories stay inside the offline bundle, so choosing a language needs no I/O.
export function createLocaleLoader(factories) {
  let english;
  let selected;
  let dictionary;
  return locale => {
    if (!Object.prototype.hasOwnProperty.call(factories, locale)) return undefined;
    if (locale === 'en') return english ??= factories.en();
    if (locale !== selected) {
      dictionary = factories[locale]();
      selected = locale;
    }
    return dictionary;
  };
}
