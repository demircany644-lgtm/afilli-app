/**
 * Shared manuscript parser. Used by the mobile reader (HtmlView) and the API
 * paragraph registry so both sides agree on paragraph paths and text.
 */
export type El = { tag: string; attrs: Record<string, string>; kids: Node[] };
export type Node = El | string;

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** Decodes the server's entity set exactly once (mirrors writer-text decodeEntities). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    const v = ENTITY[e.toLowerCase()];
    return v ?? m;
  });
}

export const VOID = new Set(['br', 'img', 'hr']);
export const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math']);
export const BLOCK = new Set(['p', 'div', 'h1', 'h2', 'h3', 'blockquote', 'ul', 'ol', 'li', 'img', 'hr']);

/** Deeper tags are flattened (their text kept) so hostile nesting cannot overflow recursive walkers. */
export const MAX_DEPTH = 128;

export function parseHtml(html: string): El {
  const root: El = { tag: 'root', attrs: {}, kids: [] };
  const stack: El[] = [root];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s=>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)|</g;
  let m: RegExpExecArray | null;
  let skip = 0;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (m[4] !== undefined || m[0] === '<') { if (!skip) top.kids.push(decodeEntities(m[4] ?? '<')); continue; }
    const close = m[1] === '/', tag = m[2].toLowerCase();
    if (DROP.has(tag)) { skip += close ? -1 : 1; if (skip < 0) skip = 0; continue; }
    if (skip) continue;
    if (close) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; }
      continue;
    }
    const attrs: Record<string, string> = {};
    const ar = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let a: RegExpExecArray | null;
    while ((a = ar.exec(m[3] ?? ''))) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    if (!VOID.has(tag) && stack.length > MAX_DEPTH) continue;
    const el: El = { tag, attrs, kids: [] };
    top.kids.push(el);
    if (!VOID.has(tag)) stack.push(el);
  }
  return root;
}

export const hasImg = (n: Node): boolean => typeof n !== 'string' && (n.tag === 'img' || n.kids.some(hasImg));
export const isBlock = (n: Node): boolean => typeof n !== 'string' && (BLOCK.has(n.tag) || hasImg(n));

/** Text exactly as HtmlView's inline renderer produces it (whitespace runs collapsed, br as newline). */
function inlineText(n: Node): string {
  if (typeof n === 'string') return n.replace(/\s+/g, ' ');
  if (n.tag === 'br') return '\n';
  return n.kids.map(inlineText).join('');
}

export type ReaderParagraphText = { path: string; text: string };

/**
 * Every non-empty text flow with the same key HtmlView gives its flowText:
 * root "b", direct blocks k.i, inline runs k+"r"+out.length, list items k+"l"+j.
 */
export function getReaderParagraphs(html: string): ReaderParagraphText[] {
  const found: ReaderParagraphText[] = [];
  const flow = (nodes: Node[], k: string) => {
    const text = nodes.map(inlineText).join('');
    if (text.trim()) found.push({ path: k, text });
  };
  const blocks = (nodes: Node[], k: string) => {
    let count = 0; let run: Node[] = [];
    const flush = () => { if (run.some((r) => typeof r !== 'string' || r.trim())) { flow(run, k + 'r' + count); count++; } run = []; };
    nodes.forEach((n, i) => {
      if (!isBlock(n)) { run.push(n); return; }
      flush();
      block(n as El, k + '.' + i);
      count++;
    });
    flush();
  };
  const block = (n: El, k: string) => {
    switch (n.tag) {
      case 'img': case 'hr': return;
      case 'blockquote': blocks(n.kids, k); return;
      case 'ul': case 'ol':
        n.kids.filter((c): c is El => typeof c !== 'string' && c.tag === 'li').forEach((li, j) => {
          if (hasImg(li) || li.kids.some(isBlock)) blocks(li.kids, k + 'l' + j); else flow(li.kids, k + 'l' + j);
        });
        return;
      default:
        if (hasImg(n) || n.kids.some((c) => typeof c !== 'string' && BLOCK.has(c.tag))) { blocks(n.kids, k); return; }
        if (!n.kids.length || n.kids.every((c) => (typeof c === 'string' ? !c.trim() : c.tag === 'br'))) return;
        flow(n.kids, k);
    }
  };
  blocks(parseHtml(html).kids, 'b');
  return found;
}

/** Whitespace-normalized paragraph text, the basis for registry hashing. */
export function normalizeParagraphText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export const SUPPORTED_LANGUAGES = [
  'tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'ar', 'ja', 'zh', 'ko',
  'nl', 'hi', 'bn', 'ur', 'fa', 'pl', 'uk', 'sv', 'no', 'da', 'fi', 'el',
  'he', 'id', 'ms', 'th', 'vi', 'sw',
] as const;

export type SupportedLanguage = typeof SUPPORTED_LANGUAGES[number];

export { createQuoteCardArtwork } from './quote-card-image';
export type { QuoteCardArtwork, QuoteCardArtworkInput } from './quote-card-image';

// Country codes remain stable; labels are localized for each user.
export const SUPPORTED_COUNTRIES = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(' ');

const languageSet = new Set<string>(SUPPORTED_LANGUAGES);
const countrySet = new Set(SUPPORTED_COUNTRIES);
const countryLanguage: Partial<Record<string, SupportedLanguage>> = {
  TR: 'tr', GB: 'en', US: 'en', CA: 'en', AU: 'en', NZ: 'en', IE: 'en',
  DE: 'de', AT: 'de', CH: 'de', LI: 'de', FR: 'fr', BE: 'fr', MC: 'fr',
  ES: 'es', MX: 'es', AR: 'es', CL: 'es', CO: 'es', PE: 'es', IT: 'it',
  PT: 'pt', BR: 'pt', RU: 'ru', BY: 'ru', KZ: 'ru', JP: 'ja', CN: 'zh',
  TW: 'zh', HK: 'zh', KR: 'ko', SA: 'ar', AE: 'ar', EG: 'ar', IQ: 'ar',
  JO: 'ar', KW: 'ar', LB: 'ar', MA: 'ar', QA: 'ar', TN: 'ar', YE: 'ar',
  NL: 'nl', IN: 'hi', BD: 'bn', PK: 'ur', IR: 'fa', PL: 'pl', UA: 'uk',
  SE: 'sv', NO: 'no', DK: 'da', FI: 'fi', GR: 'el', IL: 'he', ID: 'id',
  MY: 'ms', TH: 'th', VN: 'vi', KE: 'sw', TZ: 'sw',
};

export function isSupportedCountry(value: unknown): value is string {
  return typeof value === 'string' && countrySet.has(value.toUpperCase());
}

export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return typeof value === 'string' && languageSet.has(value.toLowerCase().split('-')[0]);
}

export function deviceLanguage(locale?: string | null): SupportedLanguage {
  const current = locale ?? Intl.DateTimeFormat().resolvedOptions().locale ?? 'tr';
  const language = current.replaceAll('_', '-').split('-')[0].toLowerCase();
  return isSupportedLanguage(language) ? language : 'tr';
}

export function countryFromDeviceLocale(locale?: string | null): string {
  const current = locale ?? Intl.DateTimeFormat().resolvedOptions().locale ?? '';
  const region = current.replaceAll('_', '-').split('-').find(part => /^[A-Za-z]{2}$/.test(part));
  return region && isSupportedCountry(region) ? region.toUpperCase() : '';
}

export function defaultLanguageForCountry(countryCode: string): SupportedLanguage {
  return countryLanguage[countryCode.toUpperCase()] ?? 'en';
}

export function isRightToLeftLanguage(language: string): boolean {
  return ['ar', 'fa', 'he', 'ur'].includes(language.toLowerCase().split('-')[0]);
}

export function localeLanguageName(language: string, displayLanguage: string): string {
  try {
    return new Intl.DisplayNames([displayLanguage], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

export function localeRegionName(countryCode: string, displayLanguage: string): string {
  try {
    return new Intl.DisplayNames([displayLanguage], { type: 'region' }).of(countryCode) ?? countryCode;
  } catch {
    return countryCode;
  }
}

export function splitTranslationText(text: string, maxLength = 3600): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new Error('maxLength must be a positive integer.');
  if (text.length <= maxLength) return [text];
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxLength, text.length);
    if (end < text.length) {
      const paragraphBreak = text.lastIndexOf('\n\n', end);
      const wordBreak = text.lastIndexOf(' ', end);
      const breakAt = paragraphBreak > start + maxLength * 0.45 && paragraphBreak + 2 <= start + maxLength
        ? paragraphBreak + 2
        : wordBreak > start + maxLength * 0.45 ? wordBreak + 1 : end;
      end = breakAt;
      const previous = text.charCodeAt(end - 1), next = text.charCodeAt(end);
      if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        end = end - 1 > start ? end - 1 : Math.min(start + 2, text.length);
      }
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}
