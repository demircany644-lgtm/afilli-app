import assert from 'node:assert/strict';
import test from 'node:test';
import { importWriterDocument } from '../src/lib/writer-import.ts';

const contentTypes = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const documentXml = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX test text</w:t></w:r></w:p></w:body></w:document>';

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function docxBytes() {
  const files = [
    ['[Content_Types].xml', contentTypes],
    ['word/document.xml', documentXml],
  ];
  const local = [], central = [];
  let offset = 0;
  for (const [name, source] of files) {
    const nameBytes = Buffer.from(name), data = Buffer.from(source), crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += header.length + nameBytes.length + data.length;
  }
  const centralBytes = Buffer.concat(central), localBytes = Buffer.concat(local);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(localBytes.length, 16);
  return Buffer.concat([localBytes, centralBytes, end]);
}
function pdfBytes(text) {
  const stream = `BT /F1 18 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let result = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(result));
    result += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(result);
  result += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) result += `${String(offset).padStart(10, '0')} 00000 n \n`;
  result += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(result);
}
const input = (fileName, contentType, bytes) => ({
  fileName, contentType, contentBase64: Buffer.from(bytes).toString('base64'),
});

test('TXT, DOCX and PDF import return plain text without storing the source', async () => {
  const txt = await importWriterDocument(input('chapter.txt', 'text/plain', Buffer.from('\uFEFFMerhaba\n\nDünya', 'utf8')));
  assert.equal(txt.text, 'Merhaba\n\nDünya');
  assert.equal(txt.characterCount, Array.from(txt.text).length);

  const docx = await importWriterDocument(input(
    'chapter.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docxBytes(),
  ));
  assert.match(docx.text, /DOCX test text/);

  const pdf = await importWriterDocument(input('chapter.pdf', 'application/pdf', pdfBytes('PDF test text')));
  assert.match(pdf.text, /PDF test text/);
});

test('file extension and content type must agree, and invalid zip input is rejected', async () => {
  await assert.rejects(importWriterDocument(input('chapter.txt', 'application/pdf', Buffer.from('not a pdf'))));
  await assert.rejects(importWriterDocument(input(
    'chapter.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('not a zip'),
  )));
});
