export type QuoteCardArtworkInput = {
  quote: string;
  bookTitle: string;
  author: string;
  chapterTitle: string;
  coverUrl?: string | null;
};

export type QuoteCardArtwork = {
  width: number;
  height: number;
  svg: string;
};

const WIDTH = 1080;
const MARGIN = 82;

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  })[char]!);
}

function wrapText(value: string, maxChars: number) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (Array.from(word).length > maxChars) {
      if (line) { lines.push(line); line = ''; }
      const chars = Array.from(word);
      while (chars.length > maxChars) lines.push(chars.splice(0, maxChars).join(''));
      line = chars.join('');
      continue;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (Array.from(candidate).length > maxChars && line) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function textLines(lines: string[], x: number, y: number, lineHeight: number, options: {
  size: number; fill: string; family?: string; weight?: number; anchor?: 'start' | 'middle';
}) {
  const { size, fill, family = 'Georgia, serif', weight = 400, anchor = 'start' } = options;
  return `<text x="${x}" y="${y}" fill="${fill}" font-family="${family}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${lines.map((line, index) => `<tspan x="${x}" y="${y + index * lineHeight}">${escapeXml(line)}</tspan>`).join('')}</text>`;
}

/** Builds the same self-contained artwork for native PNG sharing and Web PNG downloads. */
export function createQuoteCardArtwork(input: QuoteCardArtworkInput): QuoteCardArtwork {
  const quoteLines = wrapText(input.quote, 36);
  const chapterLines = wrapText(input.chapterTitle, 42);
  const titleLines = wrapText(input.bookTitle || 'Adsız kitap', 27);
  const authorLines = wrapText(input.author || 'Afilli yazarı', 31);
  const quoteTop = 296;
  const quoteLineHeight = 68;
  const chapterTop = quoteTop + quoteLines.length * quoteLineHeight + 60;
  const coverY = chapterTop + chapterLines.length * 38 + 78;
  const coverX = MARGIN;
  const coverWidth = 176;
  const coverHeight = 264;
  const detailsX = 302;
  const titleTop = coverY + 58;
  const authorTop = titleTop + titleLines.length * 49 + 28;
  const detailsBottom = authorTop + authorLines.length * 34;
  const height = Math.max(1050, coverY + coverHeight + 82, detailsBottom + 78);
  const cover = input.coverUrl?.trim();
  const coverContent = cover
    ? `<image href="${escapeXml(cover)}" x="${coverX}" y="${coverY}" width="${coverWidth}" height="${coverHeight}" preserveAspectRatio="xMidYMid slice" clip-path="url(#cover-clip)"/>`
    : `<g clip-path="url(#cover-clip)"><rect x="${coverX}" y="${coverY}" width="${coverWidth}" height="${coverHeight}" fill="url(#cover-fallback)"/><path d="M${coverX + 18} ${coverY + 24}h${coverWidth - 36}" stroke="#C9A24B" stroke-width="2" opacity=".9"/>${textLines(titleLines.slice(0, 4), coverX + coverWidth / 2, coverY + 96, 25, { size: 21, fill: '#FFF8EC', weight: 700, anchor: 'middle' })}<text x="${coverX + coverWidth / 2}" y="${coverY + coverHeight - 36}" fill="#E8CD8D" font-family="Arial, sans-serif" font-size="13" letter-spacing="1.4" text-anchor="middle">${escapeXml(authorLines[0] ?? '')}</text></g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
<defs>
  <linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFBF3"/><stop offset="1" stop-color="#F5EFE6"/></linearGradient>
  <linearGradient id="cover-fallback" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4A2E1C"/><stop offset="1" stop-color="#211810"/></linearGradient>
  <clipPath id="cover-clip"><rect x="${coverX}" y="${coverY}" width="${coverWidth}" height="${coverHeight}" rx="14"/></clipPath>
</defs>
<rect width="${WIDTH}" height="${height}" rx="38" fill="url(#paper)"/>
<rect x="2" y="2" width="${WIDTH - 4}" height="${height - 4}" rx="36" fill="none" stroke="#C9A24B" stroke-width="3"/>
<path d="M${MARGIN} 88h76" stroke="#C9A24B" stroke-width="5" stroke-linecap="round"/>
<text x="${MARGIN}" y="140" fill="#9A7430" font-family="Arial, sans-serif" font-size="21" font-weight="700" letter-spacing="4">KİTAPTAN ALINTI</text>
<text x="${MARGIN - 8}" y="255" fill="#C9A24B" font-family="Georgia, serif" font-size="116" font-weight="700">“</text>
${textLines(quoteLines, MARGIN, quoteTop, quoteLineHeight, { size: 49, fill: '#3E2A1A', family: 'Georgia, serif', weight: 700 })}
${textLines(chapterLines, MARGIN, chapterTop, 38, { size: 27, fill: '#8C7660', family: 'Arial, sans-serif', weight: 500 })}
<path d="M${MARGIN} ${coverY - 34}H${WIDTH - MARGIN}" stroke="#D6C8AE" stroke-width="2"/>
${coverContent}
${textLines(titleLines, detailsX, titleTop, 49, { size: 38, fill: '#3E2A1A', family: 'Georgia, serif', weight: 700 })}
${textLines(authorLines, detailsX, authorTop, 34, { size: 24, fill: '#8C7660', family: 'Arial, sans-serif', weight: 500 })}
<text x="${WIDTH - MARGIN}" y="${height - 48}" fill="#9A7430" font-family="Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="3" text-anchor="end">AFILLI</text>
</svg>`;
  return { width: WIDTH, height, svg };
}
