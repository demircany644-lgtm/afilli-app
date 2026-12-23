import mammoth from 'mammoth';
import { DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import type { WriterImportInput, WriterImportResult } from '@workspace/api-zod';
import { fail } from './community';

const pdfGlobals = globalThis as typeof globalThis & {
  DOMMatrix?: typeof DOMMatrix;
  ImageData?: typeof ImageData;
  Path2D?: typeof Path2D;
};
pdfGlobals.DOMMatrix ??= DOMMatrix;
pdfGlobals.ImageData ??= ImageData;
pdfGlobals.Path2D ??= Path2D;

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_LENGTH = 500_000;

function decodeBase64(value: string) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return fail(400, 'Dosya kodlaması geçersiz.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > MAX_SOURCE_BYTES || bytes.toString('base64') !== value) {
    return fail(413, 'Dosya boş, geçersiz veya 8 MB sınırını aşıyor.');
  }
  return bytes;
}

function safeDocxArchive(bytes: Buffer) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return fail(400, 'Word dosyası geçerli bir DOCX değil.');
  const floor = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= floor; offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) return fail(400, 'Word dosyasının arşivi okunamadı.');
  const count = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (count < 1 || count > 200 || centralOffset === 0xffffffff || centralSize === 0xffffffff
    || centralOffset + centralSize > eocd) return fail(413, 'Word dosyasının içeriği izin verilen sınırı aşıyor.');
  let offset = centralOffset, expanded = 0;
  const names = new Set<string>();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) {
      return fail(400, 'Word dosyasının arşivi geçersiz.');
    }
    const flags = bytes.readUInt16LE(offset + 8);
    const unpacked = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    if ((flags & 1) !== 0 || unpacked === 0xffffffff || nameLength < 1) return fail(400, 'Şifreli veya desteklenmeyen Word dosyası.');
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (name.startsWith('/') || name.split('/').includes('..')) return fail(400, 'Word dosyasının iç yolları geçersiz.');
    names.add(name);
    expanded += unpacked;
    if (expanded > 20 * 1024 * 1024) return fail(413, 'Word belgesi açıldığında 20 MB sınırını aşıyor.');
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (!names.has('[Content_Types].xml') || !names.has('word/document.xml')) return fail(400, 'Bu dosya DOCX belgesi değil.');
}

function cleanText(value: string): WriterImportResult {
  const text = value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!text) return fail(422, 'Dosyada aktarılabilir metin bulunamadı.');
  if (text.length > MAX_TEXT_LENGTH) return fail(413, 'Çıkarılan metin 500.000 karakter sınırını aşıyor.');
  return { text, characterCount: Array.from(text).length };
}

export async function importWriterDocument(input: WriterImportInput): Promise<WriterImportResult> {
  const extension = input.fileName.toLocaleLowerCase('tr-TR').split('.').at(-1);
  const expected = extension === 'txt' ? 'text/plain'
    : extension === 'pdf' ? 'application/pdf'
      : extension === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : null;
  if (!expected || expected !== input.contentType) return fail(415, 'Yalnızca eşleşen TXT, DOCX veya PDF dosyası aktarılabilir.');
  const bytes = decodeBase64(input.contentBase64);
  if (input.contentType === 'text/plain') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
      return cleanText(text);
    } catch { return fail(400, 'TXT dosyası UTF-8 metin olarak okunamadı.'); }
  }
  if (input.contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    safeDocxArchive(bytes);
    try {
      const result = await mammoth.extractRawText({ buffer: bytes });
      return cleanText(result.value);
    } catch { return fail(400, 'DOCX dosyası okunamadı. Dosyanın bozuk olmadığını kontrol et.'); }
  }
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return fail(400, 'PDF dosyası geçerli bir PDF değil.');
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: bytes });
  try {
    const info = await parser.getInfo();
    if (!Number.isInteger(info.total) || info.total < 1 || info.total > 100) {
      return fail(413, 'PDF dosyası 1–100 sayfa arasında olmalı.');
    }
    const result = await parser.getText();
    return cleanText(result.text);
  } catch { return fail(400, 'PDF dosyası okunamadı veya metin çıkarılamadı.'); }
  finally { await parser.destroy(); }
}
