// SPDX-License-Identifier: MIT
// Keep only the selected locale's dictionary. Factory bodies stay inside the
// offline bundle, but are not evaluated until that locale is selected.
export function createLocaleLoader(factories) {
  let selected;
  let dictionary;
  return locale => {
    if (!Object.prototype.hasOwnProperty.call(factories, locale)) return undefined;
    if (locale !== selected) {
      dictionary = factories[locale]();
      selected = locale;
    }
    return dictionary;
  };
}
