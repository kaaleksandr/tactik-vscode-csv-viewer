'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, detectDelimiter, buildCsvIndex, forEachCsvField, readCsvRow, readCsvCell, csvRowSome } = require('../src/csv');

test('parses commas, CRLF, Cyrillic characters and trailing empty fields', () => {
  assert.deepEqual(parseCsv('Name,Letter,\r\nAnna,\u0411,\r\n').rows, [['Name', 'Letter', ''], ['Anna', '\u0411', '']]);
});
test('handles quotes, delimiters and line breaks inside fields', () => {
  const result = parseCsv('a,b\n"one, two","He said ""yes""\r\nagain"');
  assert.deepEqual(result.rows, [['a', 'b'], ['one, two', 'He said "yes"\r\nagain']]);
  assert.deepEqual(result.warnings, []);
});
test('keeps highlight offsets relative to the source when it starts with a BOM', () => {
  const text = '\ufeffname;"two;three"\r\nx;y';
  const result = parseCsv(text, ';');
  assert.deepEqual(result.rows, [['name', 'two;three'], ['x', 'y']]);
  assert.deepEqual(result.fields.map(f => [text.slice(f.start, f.end), f.column]), [['name', 0], ['"two;three"', 1], ['x', 0], ['y', 1]]);
});
test('handles empty files, empty rows and single columns', () => {
  assert.deepEqual(parseCsv('').rows, []);
  assert.deepEqual(parseCsv('\ufeff').rows, []);
  assert.deepEqual(parseCsv('\n\n').rows, [[''], ['']]);
  assert.deepEqual(parseCsv('hello').rows, [['hello']]);
  assert.deepEqual(parseCsv('a,').rows, [['a', '']]);
  assert.deepEqual(parseCsv('""').rows, [['']]);
});
test('preserves malformed CSV data and reports warnings', () => {
  const result = parseCsv('a,"unfinished');
  assert.deepEqual(result.rows, [['a', 'unfinished']]);
  assert.match(result.warnings[0], /Unclosed/);
  assert.equal(parseCsv('"a"x,b').warnings.length, 1);
  assert.equal(parseCsv('a"x,b').warnings.length, 1);
});
test('ignores delimiters inside quoted fields during detection', () => {
  for (const delimiter of [',', ';', '\t', '|']) {
    assert.equal(detectDelimiter(`name${delimiter}description\nAnna${delimiter}"many, commas, here"\nBen${delimiter}text`), delimiter);
  }
  assert.equal(detectDelimiter(''), ',');
  assert.equal(detectDelimiter('single column'), ',');
});
test('detects the delimiter with multiline fields and blank rows', () => {
  assert.equal(detectDelimiter('a;b\n\n"line\nanother";x\n1;2'), ';');
});
test('limits the number of records in a parsing preview', () => {
  assert.equal(parseCsv('a,b\n1,2\n3,4', ',', 2).rows.length, 2);
});

test('tracks record offsets across a BOM, CRLF and quoted line breaks', () => {
  const text = '\ufeffa;b\r\n"first\r\nsecond";c\r\nd;e';
  const result = parseCsv(text, ';', Infinity, false);
  assert.equal(result.fields.length, 0);
  assert.deepEqual(result.rowOffsets, [1, text.indexOf('"'), text.indexOf('d;e')]);
  assert.deepEqual(result.rows, parseCsv(text, ';').rows);
  assert.equal(parseCsv(text, ';', 2, false).rowOffsets.length, 2);
});

test('preserves empty records, embedded BOMs and warnings when reading by offset', () => {
  const text = '\ufeffname;value\r\n"one\r\ntwo";"a""b"x"\r\n\r\n\ufeffend;"';
  const expected = parseCsv(text, ';');
  const index = buildCsvIndex(text, ';');
  assert.ok(index.rowOffsets instanceof Uint32Array);
  assert.deepEqual(Array.from(index.rowOffsets), expected.rowOffsets);
  assert.equal(index.width, 2);
  assert.equal(index.mismatches, 1);
  assert.deepEqual(index.warnings, expected.warnings);
  const rows = Array.from(index.rowOffsets, offset => readCsvRow(text, ';', offset));
  assert.deepEqual(rows, [['name', 'value'], ['one\r\ntwo', 'a"bx"'], [''], ['\ufeffend', '']]);
  rows.forEach((row, i) => {
    const offset = index.rowOffsets[i];
    row.forEach((value, column) => assert.equal(readCsvCell(text, ';', offset, column), value));
    assert.equal(readCsvCell(text, ';', offset, row.length), undefined);
  });
  assert.equal(readCsvCell('\ufeffend;', ';', 0, 0), '\ufeffend');
  assert.deepEqual(readCsvRow('\ufeffend;', ';', 0), ['\ufeffend', '']);
  assert.equal(buildCsvIndex('\ufeff', ';').rowOffsets.length, 0);
});

test('returns source field boundaries for a range of records', () => {
  const text = '\ufeffa,b\n"one\ntwo","x""y"\n,,\r\nlast,';
  const { fields, rowOffsets } = parseCsv(text);
  const collect = (startOffset, endOffset) => {
    const result = [];
    forEachCsvField(text, ',', (start, end, column) => result.push({ start, end, column }), startOffset, endOffset);
    return result;
  };
  assert.deepEqual(collect(), fields);
  assert.deepEqual(collect(rowOffsets[1], rowOffsets[3]), fields.slice(2, 7));
  assert.deepEqual(collect(rowOffsets[1], rowOffsets[1]), []);
  assert.deepEqual(collect(rowOffsets[3]), fields.slice(7));
  assert.equal(collect(0, rowOffsets[1])[0].start, 0);
});

test('grows the record index and measures the widest row', () => {
  const text = 'x\n'.repeat(1030) + ',,';
  const { rowOffsets, width, mismatches } = buildCsvIndex(text);
  assert.equal(rowOffsets.length, 1031);
  assert.equal(rowOffsets.at(-1), 2060);
  assert.equal(width, 3);
  assert.equal(mismatches, 1);
  assert.deepEqual(readCsvRow(text, ',', rowOffsets.at(-1)), ['', '', '']);
});

test('stops at the first matching field and stays within the record', () => {
  const text = 'extra,field\n,"two""\nvalues",tail\r\nnext,record';
  const start = buildCsvIndex(text).rowOffsets[1];
  const visited = [];
  assert.ok(csvRowSome(text, ',', start, (value, column) => {
    visited.push([value, column]);
    return value.includes('\n');
  }));
  assert.deepEqual(visited, [['', 0], ['two"\nvalues', 1]]);
  assert.equal(csvRowSome(text, ',', start, value => value === 'next'), false);
});

test('decodes escaped quotes across block boundaries in a long field', () => {
  const value = 'é'.repeat(32767) + '"'.repeat(32770) + 'word"'.repeat(16384);
  const quoted = '"' + value.replaceAll('"', '""') + '"';
  assert.equal(readCsvCell(quoted + ',tail', ',', 0, 0), value);
});
