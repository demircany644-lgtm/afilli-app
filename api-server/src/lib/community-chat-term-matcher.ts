const alphanumeric = /[\p{L}\p{N}]/u;
const confusables: Record<string, string> = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'і': 'i', 'ı': 'i',
  'ј': 'j', 'к': 'k', 'м': 'm', 'т': 't', 'в': 'b', 'н': 'h', 'у': 'y',
  'з': '3', 'օ': 'o', '０': 'o', '１': 'i',
};
const substitutions: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b',
  '@': 'a', '$': 's', '!': 'i', '|': 'i',
};

type NormalizedText = { value: string; sourcePositions: number[]; sourceCharacters: string[] };

function normalizeDetailed(text: string): NormalizedText {
  const sourceCharacters = Array.from(text);
  const output: string[] = [], sourcePositions: number[] = [];
  sourceCharacters.forEach((original, index) => {
    const folded = original.normalize('NFKD').toLocaleLowerCase('tr-TR').replace(/\p{M}/gu, '');
    for (const raw of folded) {
      const char = confusables[raw] ?? substitutions[raw] ?? raw;
      if (!alphanumeric.test(char)) continue;
      output.push(char);
      sourcePositions.push(index);
    }
  });
  return { value: output.join(''), sourcePositions, sourceCharacters };
}

export function normalizeCommunityChatTerm(term: string) {
  return normalizeDetailed(term).value;
}

export function findCommunityChatBannedTerm(
  body: string,
  terms: Array<{ id: string; term: string; normalized_term: string }>,
) {
  if (!body) return null;
  const normalized = normalizeDetailed(body);
  for (const term of terms) {
    let from = 0;
    while (from <= normalized.value.length - term.normalized_term.length) {
      const start = normalized.value.indexOf(term.normalized_term, from);
      if (start < 0) break;
      const end = start + term.normalized_term.length - 1;
      const sourceStart = normalized.sourcePositions[start];
      const sourceEnd = normalized.sourcePositions[end];
      const before = sourceStart > 0 ? normalized.sourceCharacters[sourceStart - 1] : '';
      const after = sourceEnd + 1 < normalized.sourceCharacters.length
        ? normalized.sourceCharacters[sourceEnd + 1] : '';
      if (!alphanumeric.test(before) && !alphanumeric.test(after)) return term;
      from = start + 1;
    }
  }
  return null;
}
