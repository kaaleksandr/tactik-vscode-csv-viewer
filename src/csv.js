'use strict';

(() => {
  const firstOffset = input => input.charCodeAt(0) === 0xfeff ? 1 : 0;

  // All consumers share the same record boundaries, even for malformed CSV.
  // An explicit start is already a record offset and may point to a literal BOM.
  function scanCsv(input, delimiter, {
    start = firstOffset(input), end = input.length, maxRows = Infinity, onField, onRow, warnings
  }) {
    let rowStart = start, column = 0, rowCount = 0;
    while (start < end || column > 0) {
      let i = start, closingQuote = -1, escaped = false;
      if (input[i] === '"' && i < end) {
        let quote = input.indexOf('"', i + 1);
        while (quote >= 0 && quote + 1 < end && input[quote + 1] === '"') {
          escaped = true;
          quote = input.indexOf('"', quote + 2);
        }
        if (quote < 0 || quote >= end) {
          warnings?.push('Unclosed quote at the end of the file.');
          i = end;
        } else {
          closingQuote = quote;
          i = quote + 1;
        }
      }

      let afterQuote = closingQuote >= 0;
      while (i < end) {
        const ch = input[i];
        if (ch === delimiter || ch === '\r' || ch === '\n') break;
        if (warnings && warnings.length < 10) {
          if (afterQuote && ch !== ' ' && ch !== '\t') {
            warnings.push(`Unexpected character after a closing quote at position ${i + 1}.`);
            afterQuote = false;
          }
          if (ch === '"' && warnings.length < 10) {
            warnings.push(`Quote in an unquoted field at position ${i + 1}.`);
          }
        }
        i++;
      }

      if (onField && onField(start, i, column, closingQuote, escaped) === false) return;
      if (i < end && input[i] === delimiter) {
        column++;
      } else {
        onRow?.(rowStart, column + 1);
        rowCount++;
        if (i === end || rowCount >= maxRows) return;
        if (input[i] === '\r' && input[i + 1] === '\n') i++;
        rowStart = i + 1;
        column = 0;
      }
      start = i + 1;
    }
  }

  function unescapeQuotes(content) {
    // Keep temporary pieces bounded even when a single cell contains millions of quotes.
    const blockSize = 32 * 1024;
    if (content.length <= blockSize) return content.split('""').join('"');
    const blocks = [];
    for (let start = 0; start < content.length;) {
      const end = Math.min(start + blockSize, content.length);
      const pieces = content.slice(start, end).split('""');
      blocks.push(pieces.join('"'));
      // An unmatched quote at the block edge pairs with the next block's first quote.
      start = pieces.at(-1).endsWith('"') ? end + 1 : end;
    }
    return blocks.join('');
  }

  function fieldValue(input, start, end, closingQuote, escaped) {
    if (start === end || input[start] !== '"') return input.slice(start, end);
    const content = input.slice(start + 1, closingQuote < 0 ? end : closingQuote);
    const value = escaped ? unescapeQuotes(content) : content;
    return closingQuote >= 0 && closingQuote + 1 < end ? value + input.slice(closingQuote + 1, end) : value;
  }

  function parseCsv(input, delimiter = ',', maxRows = Infinity, collectFields = true) {
    const rows = [], fields = [], warnings = [], rowOffsets = [];
    let row = [];
    scanCsv(input, delimiter, {
      maxRows, warnings,
      onField(start, end, column, closingQuote, escaped) {
        row.push(fieldValue(input, start, end, closingQuote, escaped));
        if (collectFields) fields.push({ start, end, column });
      },
      onRow(start) {
        rows.push(row);
        rowOffsets.push(start);
        row = [];
      }
    });
    return { rows, fields, warnings, rowOffsets };
  }

  function buildCsvIndex(input, delimiter = ',') {
    const warnings = [];
    let offsets = new Uint32Array(Math.min(64, input.length));
    let count = 0, width = 0, firstWidth = 0, mismatches = 0;
    scanCsv(input, delimiter, {
      warnings,
      onRow(start, size) {
        if (count === offsets.length) {
          const grown = new Uint32Array(Math.min(offsets.length * 2, input.length));
          grown.set(offsets);
          offsets = grown;
        }
        offsets[count++] = start;
        if (count === 1) firstWidth = size;
        if (size !== firstWidth) mismatches++;
        width = Math.max(width, size);
      }
    });
    return { rowOffsets: count === offsets.length ? offsets : offsets.slice(0, count), width, mismatches, warnings };
  }

  function forEachCsvField(input, delimiter, callback, startOffset, endOffset) {
    scanCsv(input, delimiter, {
      start: startOffset, end: endOffset,
      onField(start, end, column) { callback(start, end, column); }
    });
  }

  function readCsvRow(input, delimiter, rowOffset) {
    const row = [];
    scanCsv(input, delimiter, {
      start: rowOffset, maxRows: 1,
      onField(start, end, column, closingQuote, escaped) {
        row.push(fieldValue(input, start, end, closingQuote, escaped));
      }
    });
    return row;
  }

  function readCsvCell(input, delimiter, rowOffset, targetColumn) {
    let value;
    scanCsv(input, delimiter, {
      start: rowOffset, maxRows: 1,
      onField(start, end, column, closingQuote, escaped) {
        if (column === targetColumn) {
          value = fieldValue(input, start, end, closingQuote, escaped);
          return false;
        }
      }
    });
    return value;
  }

  function csvRowSome(input, delimiter, rowOffset, predicate) {
    let matched = false;
    scanCsv(input, delimiter, {
      start: rowOffset, maxRows: 1,
      onField(start, end, column, closingQuote, escaped) {
        if (predicate(fieldValue(input, start, end, closingQuote, escaped), column)) {
          matched = true;
          return false;
        }
      }
    });
    return matched;
  }

  function detectDelimiter(input) {
    let best = ',', bestScore = -Infinity;
    for (const delimiter of [',', ';', '\t', '|']) {
      const frequencies = new Map();
      let nonempty = false, sampleSize = 0, width = 0, count = 0;
      scanCsv(input, delimiter, {
        maxRows: 30,
        onField(start, end, column, closingQuote) {
          // A quoted field contributes its contents and any suffix after the closing quote.
          if (input[start] === '"') {
            if (end - start > (closingQuote < 0 ? 1 : 2)) nonempty = true;
          } else if (end > start) nonempty = true;
        },
        onRow(start, size) {
          if (!nonempty) return;
          nonempty = false;
          sampleSize++;
          const frequency = (frequencies.get(size) || 0) + 1;
          frequencies.set(size, frequency);
          if (frequency > count || (frequency === count && size > width)) {
            width = size;
            count = frequency;
          }
        }
      });
      if (width <= 1) continue;
      const score = count / sampleSize * 100 + Math.min(width, 20);
      if (score > bestScore) { bestScore = score; best = delimiter; }
    }
    return best;
  }

  const api = { parseCsv, detectDelimiter, buildCsvIndex, forEachCsvField, readCsvRow, readCsvCell, csvRowSome };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.csvViewerParser = api;
})();
