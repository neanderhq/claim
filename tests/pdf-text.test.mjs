import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { pdfText } from '../lib/pdf-text.ts';

test('names in a finance PDF keep their accents', async () => {
  assert.equal(pdfText('José Müller, Café'), 'José Müller, Café');
  assert.equal(pdfText('Jose\u0301'), 'José');
  assert.equal(pdfText('Łódź Šimon'), '?ódz Simon');
  assert.equal(pdfText('東京 5 €\n“ok”…'), '?? 5 € “ok”…');
  assert.equal(pdfText(null), '');
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  let all = '';
  for (let code = 0; code < 0x2100; code++) all += String.fromCodePoint(code);
  assert.doesNotThrow(() => font.widthOfTextAtSize(pdfText(all), 9));
});
