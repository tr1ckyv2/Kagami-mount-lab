// SPDX-License-Identifier: MIT
import { createLocaleLoader } from "./locale-cache.js";
import locale0 from "./locales/en.js";
import locale1 from "./locales/zh-CN.js";
import locale2 from "./locales/zh-TW.js";
import locale3 from "./locales/fr.js";
import locale4 from "./locales/es.js";
import locale5 from "./locales/ja.js";
import locale6 from "./locales/ko.js";
import locale7 from "./locales/ru.js";
import locale8 from "./locales/ar.js";

export const getMessages = createLocaleLoader({
  "en": locale0,
  "zh-CN": locale1,
  "zh-TW": locale2,
  "fr": locale3,
  "es": locale4,
  "ja": locale5,
  "ko": locale6,
  "ru": locale7,
  "ar": locale8,
});
