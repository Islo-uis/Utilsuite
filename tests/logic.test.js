import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesAccept, escapeHTML, fmtBytes } from '../assets/js/utils.js';
import { parseCsv, csvToJson, jsonToCsv } from '../assets/js/tools/text.js';
import { parseHex, rgbToHsl, hslToRgb } from '../assets/js/tools/color.js';
import { parseLocalDate, localISODate, dayDiff } from '../assets/js/tools/calc.js';

test('matchesAccept handles extensions, wildcards and MIME types', () => {
  const f = (name, type = '') => ({ name, type });
  assert.ok(matchesAccept(f('a.DOCX'), 'image/*,.docx'));
  assert.ok(matchesAccept(f('pic.webp', 'image/webp'), 'image/*'));
  assert.ok(matchesAccept(f('doc.pdf', ''), 'application/pdf'));
  assert.ok(matchesAccept(f('page.html', 'text/html'), '.html,.htm'));
  assert.ok(!matchesAccept(f('song.mp3', 'audio/mpeg'), 'image/*,.pdf'));
  assert.ok(matchesAccept(f('anything.bin'), ''));
});

test('escapeHTML and fmtBytes', () => {
  assert.equal(escapeHTML(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(fmtBytes(0), '0 B');
  assert.equal(fmtBytes(1536), '1.5 KB');
  assert.equal(fmtBytes(5 * 1048576), '5.00 MB');
});

test('parseCsv follows RFC 4180 (quotes, commas, newlines, CRLF)', () => {
  const rows = parseCsv('a,b\r\n"x, y","line1\nline2 ""q"""\r\n1,\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'line1\nline2 "q"'], ['1', '']]);
  assert.throws(() => parseCsv('a\n"unclosed'), /Unclosed quote/);
});

test('csvToJson detects delimiter and types', () => {
  assert.deepEqual(csvToJson('name;age;ok\nAnn;30;true'), [{ name: 'Ann', age: 30, ok: true }]);
  assert.deepEqual(csvToJson('zip\n01234', { typed: true }), [{ zip: '01234' }]); // leading zero stays text
  assert.deepEqual(csvToJson('n\n5', { typed: false }), [{ n: '5' }]);
});

test('jsonToCsv round-trips through csvToJson', () => {
  const data = [{ a: 'x, "y"', b: 2 }, { a: 'multi\nline', c: { nested: true } }];
  const csv = jsonToCsv(data);
  assert.equal(csv.split('\n')[0], 'a,b,c');
  const back = csvToJson(csv);
  assert.equal(back[0].a, 'x, "y"');
  assert.equal(back[1].a, 'multi\nline');
  assert.equal(back[1].c, '{"nested":true}');
});

test('color parsing and conversion', () => {
  assert.deepEqual(parseHex('#fff'), { r: 255, g: 255, b: 255 });
  assert.deepEqual(parseHex('3b82f6'), { r: 59, g: 130, b: 246 });
  assert.equal(parseHex('#12'), null);
  const hsl = rgbToHsl(59, 130, 246);
  assert.deepEqual(hsl, { h: 217, s: 91, l: 60 });
  const rgb = hslToRgb(0, 100, 50);
  assert.deepEqual(rgb, { r: 255, g: 0, b: 0 });
});

test('date helpers work in local time', () => {
  const d = parseLocalDate('2000-03-01');
  assert.equal(d.getFullYear(), 2000);
  assert.equal(d.getMonth(), 2);
  assert.equal(d.getDate(), 1);
  assert.equal(localISODate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dayDiff(parseLocalDate('2026-03-01'), parseLocalDate('2026-04-01')), 31); // across DST in many zones
  assert.equal(dayDiff(parseLocalDate('2024-02-28'), parseLocalDate('2024-03-01')), 2);  // leap year
  assert.ok(isNaN(parseLocalDate('not a date')));
});
