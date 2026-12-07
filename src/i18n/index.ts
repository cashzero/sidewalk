import { interfaceMessages } from './interface.ts';
import { detailMessages } from './details.ts';
import { siteMessages } from './site.ts';

export const LANGUAGES = {
  'zh-Hant': '繁體中文',
  'zh-Hans': '简体中文',
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
  ja: '日本語',
} as const;

export type Language = keyof typeof LANGUAGES;
const columns = ['zh-Hant', 'en', 'es', 'de', 'fr', 'ja', 'zh-Hans'] as const;
const storageKey = 'cstr-language';
let language: Language = 'zh-Hant';

export const messages = [...interfaceMessages, ...detailMessages, ...siteMessages];
const catalog = new Map(messages.map((row) => {
  const cells = row.split('|');
  return [cells[0], cells];
}));
const placeholder = /\{(\d+)\}/g;
const hasHan = /\p{Script=Han}/u;
const escapes = /[.*+?^$()|[\]\\]/g;
const buildingEvent = /^(\{0\} \{1\}（\{2\}F|塔吊(?:安排附著|附著完成)：)/;

/** Map a BCP-47 browser language tag (e.g. `en-US`, `zh-TW`, `zh-CN`, `ja-JP`) to a supported language, or null. */
export function matchLanguage(tag: string | null | undefined): Language | null {
  if (!tag) return null;
  const parts = tag.trim().replace(/_/g, '-').toLowerCase().split('-').filter(Boolean);
  if (!parts.length) return null;
  const base = parts[0];
  if (base === 'zh') {
    if (parts.includes('hant')) return 'zh-Hant';
    if (parts.some((p) => p === 'hans' || p === 'cn' || p === 'sg' || p === 'my')) return 'zh-Hans';
    return 'zh-Hant';
  }
  if (base === 'en' || base === 'es' || base === 'de' || base === 'fr' || base === 'ja') return base;
  return null;
}

export function preferredLanguage(saved: string | null, browserLanguages: readonly string[] = []): Language {
  if (saved !== null && Object.hasOwn(LANGUAGES, saved)) return saved as Language;
  for (const tag of browserLanguages) {
    const matched = matchLanguage(tag);
    if (matched) return matched;
  }
  return 'zh-Hant';
}

export function getLanguage() { return language; }

export function setLanguage(next: Language) { language = next; }

export function loadLanguage() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(storageKey); } catch { /* storage unavailable */ }
  const browser = typeof navigator !== 'undefined'
    ? (navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [])
    : [];
  setLanguage(preferredLanguage(saved, browser));
  document.documentElement.lang = language;
}

export function saveLanguage(next: Language) {
  setLanguage(next);
  document.documentElement.lang = next;
  try { localStorage.setItem(storageKey, next); } catch { /* works for this session */ }
}

/** Format a message with numbered arguments, which translations may reorder. */
export function t(source: string, ...args: (string | number)[]): string {
  const pattern = language === 'zh-Hant' ? source : catalog.get(source)?.[columns.indexOf(language)] ?? source;
  return args.length ? pattern.replace(placeholder, (slot, index) => String(args[Number(index)] ?? slot)) : pattern;
}

// Simulation labels predate localization and are stored as Traditional Chinese in existing saves.
// Match their full message templates at the display boundary, including any nested labels.
const legacyPatterns = [...siteMessages.map((row) => row.split('|', 1)[0]), '{0}棟 {1}', '{0}棟', '{0}堆置區'].flatMap((source) => {
  if (!source.includes('{0}') || (!hasHan.test(source) && source !== '{0}：{1}')) return [];
  const fragments = source.split(placeholder);
  let pattern = '^';
  for (let i = 0; i < fragments.length; i++) {
    const buildingId = i === 1 && source.startsWith('{0}棟');
    const buildingName = i === 1 && buildingEvent.test(source);
    const capture = buildingId ? '([A-Z])' : buildingName ? '([A-Z]棟 \\S+)' : '(.*?)';
    pattern += i % 2 ? capture : fragments[i].replace(escapes, '\\$&');
  }
  return [{ source, match: new RegExp(pattern + '$'), specificity: fragments.filter((_, i) => i % 2 === 0).join('').length }];
}).sort((a, b) => b.specificity - a.specificity);
const displayCache = new Map<string, string>();
let cacheLanguage: Language = language;

function translateCompound(source: string): string {
  // These fields have adjacent or otherwise ambiguous arguments in old saves.
  const milestone = /^([A-D]棟 \S+) (.+?)(?:（(.+)）)?完成$/.exec(source);
  if (milestone && catalog.has(milestone[2])) {
    const [, building, work, scope] = milestone;
    return scope
      ? t('{0} · {1}（{2}）完成', display(building), display(work), display(scope))
      : t('{0} · {1}完成', display(building), display(work));
  }
  const namedVehicle = /^(.+) (#[0-9]+|[A-Z]{2}-[0-9]+)$/.exec(source);
  if (namedVehicle && catalog.has(namedVehicle[1])) return `${t(namedVehicle[1])} ${namedVehicle[2]}`;
  const worker = /^(.+)（([^（）]+)）$/.exec(source);
  if (worker && catalog.has(worker[2])) return t('{0}（{1}）', display(worker[1]), t(worker[2]));
  const delivery = /^(\S+) (\d+(?:\.\d+)?)(\p{Script=Han}+)$/u.exec(source);
  if (delivery && catalog.has(delivery[1]) && catalog.has(delivery[3])) {
    return t('{0} {1}{2}', t(delivery[1]), delivery[2], t(delivery[3]));
  }
  return source;
}

export function display(source: string): string {
  if (language === 'zh-Hant' || !hasHan.test(source)) return source;
  if (catalog.has(source)) return t(source);
  if (cacheLanguage !== language) { displayCache.clear(); cacheLanguage = language; }
  const cached = displayCache.get(source);
  if (cached !== undefined) return cached;
  let result = translateCompound(source);
  for (const { source: key, match } of legacyPatterns) {
    if (result !== source) break;
    const parts = match.exec(source);
    if (parts && parts.slice(1).every((part) => part.length < source.length)) {
      result = t(key, ...parts.slice(1).map(display));
    }
  }
  if (displayCache.size >= 2048) displayCache.clear();
  displayCache.set(source, result);
  return result;
}

