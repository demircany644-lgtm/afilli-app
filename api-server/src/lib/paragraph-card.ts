function escapeXml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function wrapText(value: string, maxCharacters: number) {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && (line + ' ' + word).length > maxCharacters) {
        lines.push(line);
        line = word;
      } else line = line ? line + ' ' + word : word;
    }
    lines.push(line);
  }
  return lines.length ? lines : [''];
}

export function renderParagraphCardSvg({
  bookTitle,
  chapterTitle,
  paragraphText,
}: {
  bookTitle: string;
  chapterTitle: string;
  paragraphText: string;
}) {
  const lines = wrapText(paragraphText, 44);
  const height = Math.max(760, 510 + lines.length * 48);
  const quote = lines.map((line, index) =>
    `<text x="88" y="${360 + index * 48}" fill="#fffaf0" font-family="Georgia,serif" font-size="34">${escapeXml(line)}</text>`,
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}" viewBox="0 0 1080 ${height}">
    <defs><linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#481b2a"/><stop offset="0.55" stop-color="#783547"/><stop offset="1" stop-color="#bd7b43"/></linearGradient></defs>
    <rect width="1080" height="${height}" rx="42" fill="url(#paper)"/>
    <path d="M64 64h952" stroke="#e8c783" stroke-width="3" opacity=".85"/>
    <text x="88" y="122" fill="#f1d79e" font-family="Arial,sans-serif" font-size="25" letter-spacing="5">AFİLLİ · KİTAPTAN PARAGRAF</text>
    <text x="88" y="198" fill="#fffaf0" font-family="Georgia,serif" font-size="38" font-weight="700">${escapeXml(bookTitle)}</text>
    <text x="88" y="248" fill="#f3d9b9" font-family="Arial,sans-serif" font-size="27">${escapeXml(chapterTitle)}</text>
    <text x="74" y="330" fill="#f1d79e" font-family="Georgia,serif" font-size="74">“</text>
    ${quote}
    <rect x="88" y="${height - 126}" width="904" height="68" rx="34" fill="#fffaf0"/>
    <text x="540" y="${height - 82}" text-anchor="middle" fill="#481b2a" font-family="Arial,sans-serif" font-size="26" font-weight="700" letter-spacing="3">OKU</text>
    <path d="M64 ${height - 35}h952" stroke="#e8c783" stroke-width="2" opacity=".55"/>
  </svg>`;
}
