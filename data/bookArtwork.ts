const BOOK_ARTWORK: Record<string, number> = {
  'golgelerin mirasi': require('@/assets/images/books/maslak.png'),
  'kisin son mektubu': require('@/assets/images/books/babam-nerede.png'),
  'altin pusula': require('@/assets/images/books/iki-katil-bir-kiz.png'),
  'sisli konak': require('@/assets/images/books/gizli-bir-sevda.png'),
  'ruya kapani': require('@/assets/images/books/saatci.png'),
  maslak: require('@/assets/images/books/maslak.png'),
};

function normalizedTitle(title: string) {
  return title.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/ı/g, 'i')
    .replace(/[?.!]/g, '').replace(/\s+/g, ' ').trim();
}

export function getBookCoverArtwork(title: string) {
  return BOOK_ARTWORK[normalizedTitle(title)];
}

export function getBookChapterArtwork(title: string) {
  return ['maslak', 'golgelerin mirasi'].includes(normalizedTitle(title)) ? BOOK_ARTWORK.maslak : undefined;
}
