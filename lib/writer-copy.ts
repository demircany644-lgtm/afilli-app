import type { WriterDocument } from '@workspace/api-client-react';

/** Copy the manuscript and guide records with fresh identities; reader discussions stay on the source book. */
export function copyWriterDocument(document: WriterDocument, createId: () => string): WriterDocument {
  return {
    ...document,
    characters: (document.characters ?? []).map(character => ({ ...character, id: createId() })),
    locations: (document.locations ?? []).map(location => ({ ...location, id: createId() })),
    chapters: document.chapters.map(chapter => ({
      ...chapter,
      id: createId(),
      status: 'draft',
    })),
  };
}
