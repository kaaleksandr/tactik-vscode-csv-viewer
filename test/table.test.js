'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const csvViewerParser = require('../src/csv');

// A small DOM harness exercises the actual webview script and its message protocol.
function table(saved = {}, parser = csvViewerParser) {
  class Element {
    constructor(tag = '') { this.tagName = tag.toUpperCase(); this.dataset = {}; this.children = []; this.events = {}; this.textContent = ''; this.value = ''; this.checked = true; this.options = [{ textContent: '' }]; }
    append(...nodes) {
      for (const node of nodes) {
        if (node.fragment) {
          for (const child of node.children) this.append(child);
          node.children = [];
        } else {
          this.children.push(node);
          node.parentElement = this;
        }
      }
    }
    replaceChildren(...nodes) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this.append(...nodes);
    }
    get sectionRowIndex() { return this.parentElement.children.indexOf(this); }
    get cellIndex() { return this.parentElement.children.indexOf(this); }
    addEventListener(name, callback) { this.events[name] = callback; }
    setAttribute(name, value) { this[name] = value; }
    fire(type, data) {
      const event = { type, target: this, ...data };
      for (let node = this; node; node = node.parentElement) node.events[type]?.(event);
    }
    focus() { this.focused = true; this.fire('focusin'); }
  }
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) { const el = new Element(); if (id === 'delimiter') el.value = 'auto'; elements.set(id, el); }
    return elements.get(id);
  };
  let receive;
  let state;
  const messages = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../media/table.js'), 'utf8'), {
    document: { body: get('documentBody'), addEventListener: (name, callback) => get('document').addEventListener(name, callback), getElementById: get, createElement: tag => new Element(tag), createDocumentFragment: () => Object.assign(new Element(), { fragment: true }) },
    window: { addEventListener: (_, callback) => { receive = callback; } },
    acquireVsCodeApi: () => ({ getState: () => saved, setState: value => { state = value; }, postMessage: message => messages.push(message) }),
    Intl, csvViewerParser: parser
  });
  const sendText = (text, delimiter = ',') => receive({ data: { type: 'data', text, version: 7, delimiter, hasHeader: true } });
  const send = rows => sendText(rows.map(row => row.map(value => '"' + value.replaceAll('"', '""') + '"').join(',') + '\n').join(''));
  return { get, messages, state: () => state, send, sendText, error: message => receive({ data: { type: 'error', message } }), body: () => get('body').children };
}

test('Table: search ignores case and the header row can be toggled', () => {
  const ui = table();
  ui.send([['Name', 'City'], ['Anna', 'San José'], ['Ben', 'York']]);
  assert.equal(ui.body().length, 2);
  ui.get('search').value = 'SAN JOSÉ';
  ui.get('search').fire('input');
  assert.equal(ui.body().length, 1);
  assert.equal(ui.body()[0].children[1].textContent, 'Anna');
  ui.get('search').value = '';
  ui.get('header').checked = false;
  ui.get('header').fire('change');
  assert.equal(ui.body().length, 3);
});
test('Table: sorts numbers in both directions', () => {
  const ui = table();
  ui.send([['Number'], ['100'], ['2'], ['10']]);
  ui.get('head').children[0].children[1].children[0].fire('click');
  assert.deepEqual(ui.body().map(row => row.children[1].textContent), ['2', '10', '100']);
  ui.get('head').children[0].children[1].children[0].fire('click');
  assert.deepEqual(ui.body().map(row => row.children[1].textContent), ['100', '10', '2']);
});

const sortFirst = ui => ui.get('head').children[0].children[1].children[0].fire('click');
const firstColumn = ui => ui.body().map(row => row.children[1].textContent);

test('Table: sorts negative numbers, decimal points and commas, and exponents', () => {
  const ui = table();
  const expected = ['-10', '-2', '-.5', '-0', '+0.00', '.05', '1,02', '1.11', ' 1.2 ', '2e1', '1E+2'];
  ui.send([['Number'], ...['1.11', '1,02', '-2', '-10', ' 1.2 ', '2e1', '-.5', '-0', '+0.00', '.05', '1E+2'].map(value => [value])]);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), expected);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), ['1E+2', '2e1', ' 1.2 ', '1.11', '1,02', '.05', '-0', '+0.00', '-.5', '-2', '-10']);
});

test('Table: compares numbers without rounding or overflow', () => {
  const ui = table();
  const expected = ['-1e400', '-9007199254740993', '-9007199254740992', '1e-400', '1.000000000000000001', '1.000000000000000002', '9007199254740992', '9007199254740993', '1e400'];
  ui.send([['Number'], ...expected.slice().reverse().map(value => [value])]);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), expected);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), expected.slice().reverse());
});

test('Table: preserves the source order of equal numbers and puts empty fields last', () => {
  const ui = table();
  ui.send([['Number', 'Label'], ['', 'empty'], ['2', 'a'], ['  ', 'spaces'], ['02.0', 'b'], ['2e0', 'c'], ['-1', 'd'], []]);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), ['-1', '2', '02.0', '2e0', '', '  ', '']);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), ['2', '02.0', '2e0', '-1', '', '  ', '']);
  ui.body()[1].children[1].focus();
  ui.get('copy').fire('click');
  assert.equal(ui.messages.at(-1).row, 4);
});

test('Table: uses natural text ordering for mixed columns after filtering', () => {
  const ui = table();
  ui.send([['Value', 'Label'], ['-10', 'match'], ['-2', 'match'], ['item10', 'other'], ['item2', 'other']]);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), ['-2', '-10', 'item2', 'item10']);
  ui.get('search').value = 'match';
  ui.get('search').fire('input');
  assert.deepEqual(firstColumn(ui), ['-2', '-10']);
  // A document update changes the column type and reuses the chosen sort direction.
  ui.send([['Value', 'Label'], ['-10', 'match'], ['-2', 'match']]);
  assert.deepEqual(firstColumn(ui), ['-10', '-2']);
});

test('Table: applies numeric sorting and search before pagination', () => {
  const ui = table({ pageSize: 50 });
  ui.send([['Number', 'Label'], ...Array.from({ length: 120 }, (_, i) => [String(59 - i), i % 2 ? 'yes' : 'no'])]);
  sortFirst(ui);
  assert.equal(firstColumn(ui)[0], '-60');
  ui.get('next').fire('click');
  assert.equal(firstColumn(ui)[0], '-10');
  ui.get('search').value = 'yes';
  ui.get('search').fire('input');
  assert.equal(firstColumn(ui)[0], '-60');
  assert.equal(ui.state().page, 0);
  ui.get('next').fire('click');
  assert.deepEqual(firstColumn(ui), ['40', '42', '44', '46', '48', '50', '52', '54', '56', '58']);
});
test('Table: shows 100 records per page and refreshes when the document changes', () => {
  const ui = table();
  ui.send([['Number'], ...Array.from({ length: 205 }, (_, i) => [String(i)])]);
  assert.equal(ui.body().length, 100);
  assert.equal(ui.get('previous').disabled, true);
  ui.get('next').fire('click');
  assert.equal(ui.body()[0].children[1].textContent, '100');
  ui.get('next').fire('click');
  assert.equal(ui.body().length, 5);
  assert.equal(ui.get('next').disabled, true);
  ui.send([['Number'], ['new value']]);
  assert.equal(ui.body()[0].children[1].textContent, 'new value');
  assert.equal(ui.get('previous').disabled, true);
});

test('Table: fully decodes only visible records when opening, paging and searching', () => {
  let decoded = 0;
  const ui = table({ pageSize: 50 }, {
    ...csvViewerParser,
    readCsvRow(...args) { decoded++; return csvViewerParser.readCsvRow(...args); }
  });
  const values = Array.from({ length: 160 }, (_, i) => `${i};${i === 155 ? '"two\nlines"' : 'plain'}`);
  ui.sendText(['ID;Description', ...values].join('\r\n'), ';');
  assert.equal(decoded, 51);
  ui.get('next').fire('click');
  assert.equal(decoded, 101);
  ui.get('search').value = 'two\nlines';
  ui.get('search').fire('input');
  assert.equal(decoded, 102);
  assert.deepEqual(firstColumn(ui), ['155']);
  ui.get('column').value = '1';
  ui.get('column').fire('change');
  assert.equal(decoded, 103);
  ui.body()[0].children[2].focus();
  ui.get('copy').fire('click');
  assert.equal(ui.messages.at(-1).delimiter, ';');
  assert.equal(ui.messages.at(-1).row, 156);
  ui.body()[0].children[0].children[0].fire('click');
  assert.equal(ui.messages.at(-1).delimiter, ';');
  assert.equal(ui.messages.at(-1).row, 156);
});

test('Table: uses filtered-out records when choosing the column sort type', () => {
  const ui = table({ search: 'show' });
  ui.send([['A', 'B'], ['-10', 'show'], ['hidden', ''], ['-2', 'show']]);
  sortFirst(ui);
  assert.deepEqual(firstColumn(ui), ['-2', '-10']);
});

test('Table: scans only previous matches when narrowing a search', () => {
  let scanned = 0;
  const ui = table({}, {
    ...csvViewerParser,
    csvRowSome(...args) { scanned++; return csvViewerParser.csvRowSome(...args); }
  });
  ui.send([['A'], ['York'], ['Yonkers'], ['San José'], ['Bath']]);
  const search = query => {
    scanned = 0;
    ui.get('search').value = query;
    ui.get('search').fire('input');
    return scanned;
  };
  assert.equal(search('yo'), 4);
  assert.equal(search('YOR'), 2);
  assert.deepEqual(firstColumn(ui), ['York']);
  assert.equal(search('yo'), 4);
  assert.deepEqual(firstColumn(ui), ['York', 'Yonkers']);
  ui.send([['A'], ['York'], ['Yonkers'], ['Yorktown']]);
  assert.equal(search('yor'), 3);
  assert.deepEqual(firstColumn(ui), ['York', 'Yorktown']);
});
test('Table: renders HTML as text and preserves extra fields in uneven rows', () => {
  const ui = table();
  const html = '<img src=x onerror=alert(1)>';
  ui.send([['Name'], [html, 'extra field']]);
  assert.equal(ui.body()[0].children[1].textContent, html);
  assert.equal(ui.body()[0].children[2].textContent, 'extra field');
  assert.match(ui.get('warning').textContent, /1 row has a different number of fields/);
});
test('Table: sends delimiter and text-view requests and displays file size errors', () => {
  const ui = table();
  assert.equal(ui.messages[0].type, 'ready');
  ui.get('delimiter').value = 'tab';
  ui.get('delimiter').fire('change');
  assert.equal(ui.messages.at(-1).value, '\t');
  ui.get('text').fire('click');
  assert.equal(ui.messages.at(-1).type, 'text');
  ui.error('File too large');
  assert.equal(ui.get('warning').textContent, 'File too large');
  assert.equal(ui.body().length, 0);
});
test('Table: restores settings and displays an empty search result', () => {
  const ui = table({ header: false, search: 'xyz', delimiter: ';' });
  assert.equal(ui.messages[0].type, 'delimiter');
  assert.equal(ui.messages[0].value, ';');
  ui.send([['Name'], ['Anna']]);
  assert.equal(ui.body().length, 0);
  assert.equal(ui.get('empty').textContent, 'No matches found');
  assert.equal(ui.get('header').checked, false);
});

test('Table: filters a single column and resets all filters', () => {
  const ui = table();
  ui.send([['Name', 'City'], ['Anna', 'San José'], ['San José', 'York']]);
  ui.get('search').value = 'San José';
  ui.get('search').fire('input');
  assert.equal(ui.body().length, 2);
  ui.get('column').value = '1';
  ui.get('column').fire('change');
  assert.equal(ui.body().length, 1);
  assert.equal(ui.body()[0].children[1].textContent, 'Anna');
  ui.get('reset').fire('click');
  assert.equal(ui.get('column').value, 'all');
  assert.equal(ui.get('search').value, '');
  assert.equal(ui.body().length, 2);
  assert.equal(ui.state().sortColumn, -1);
});
test('Table: copies a selected cell and opens its source record after sorting', () => {
  const ui = table();
  ui.send([['Number'], ['100'], ['2']]);
  ui.get('head').children[0].children[1].children[0].fire('click');
  const td = ui.body()[0].children[1];
  td.fire('click');
  assert.equal(td['aria-selected'], 'true');
  assert.equal(ui.get('copy').disabled, false);
  ui.get('copy').fire('click');
  assert.equal(ui.messages.at(-1).type, 'copy');
  assert.equal(ui.messages.at(-1).row, 2);
  assert.equal(ui.messages.at(-1).column, 0);
  assert.equal(ui.messages.at(-1).version, 7);
  let prevented = false;
  ui.get('grid').fire('keydown', { target: td, ctrlKey: true, key: 'c', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  ui.body()[0].children[0].children[0].fire('click');
  assert.equal(ui.messages.at(-1).type, 'source');
  assert.equal(ui.messages.at(-1).row, 2);
});
test('Table: restores the page, sort order and page size', () => {
  const ui = table();
  const rows = [['Number'], ...Array.from({ length: 220 }, (_, i) => [String(i)])];
  ui.send(rows);
  ui.get('head').children[0].children[1].children[0].fire('click');
  ui.get('next').fire('click');
  ui.get('pageSize').value = '50';
  ui.get('pageSize').fire('change');
  assert.equal(ui.body().length, 50);
  assert.equal(ui.body()[0].children[1].textContent, '100');
  assert.equal(ui.state().page, 2);
  const restored = table(ui.state());
  restored.send(rows);
  assert.equal(restored.body()[0].children[1].textContent, '100');
  assert.equal(restored.body().length, 50);
  assert.equal(restored.state().sortColumn, 0);
});
test('Table: clears the copy selection when the data changes', () => {
  const ui = table();
  ui.send([['A'], ['one']]);
  ui.body()[0].children[1].focus();
  ui.send([['A'], ['two']]);
  assert.equal(ui.get('copy').disabled, true);
  const count = ui.messages.length;
  ui.get('copy').fire('click');
  assert.equal(ui.messages.length, count);
});

function press(ui, key, modifiers = {}) {
  const target = ui.body().flatMap(row => row.children).find(td => td['aria-selected'] === 'true');
  let prevented = false;
  ui.get('grid').fire('keydown', { target, key, preventDefault: () => { prevented = true; }, ...modifiers });
  return prevented;
}

test('Table: arrow keys and Home/End move the single cell reachable with Tab', () => {
  const ui = table();
  ui.send([['A', 'B'], ['a', 'b'], ['c']]);
  const first = ui.body()[0].children[1];
  first.focus();
  assert.equal(press(ui, 'ArrowRight'), true);
  assert.equal(first.tabIndex, -1);
  assert.equal(ui.body()[0].children[2]['aria-selected'], 'true');
  press(ui, 'ArrowDown');
  assert.equal(ui.body()[1].children[2]['aria-selected'], 'true');
  assert.equal(ui.get('copy').disabled, true);
  press(ui, 'Home');
  assert.equal(ui.get('copy').disabled, false);
  press(ui, 'ArrowLeft');
  assert.equal(ui.body()[1].children[1]['aria-selected'], 'true');
  press(ui, 'End', { ctrlKey: true });
  assert.equal(ui.body()[1].children[2]['aria-selected'], 'true');
  press(ui, 'Home', { metaKey: true });
  assert.equal(first['aria-selected'], 'true');
  assert.equal(ui.body().flatMap(row => row.children).filter(td => td.tabIndex === 0).length, 1);
});

test('Table: preserves the column and source record when navigating across sorted pages', () => {
  const ui = table({ pageSize: 50 });
  ui.send([['A', 'B'], ...Array.from({ length: 105 }, (_, i) => [String(104 - i), `v${i}`])]);
  ui.get('head').children[0].children[1].children[0].fire('click');
  ui.body()[49].children[2].focus();
  press(ui, 'ArrowDown');
  assert.equal(ui.state().page, 1);
  assert.equal(ui.body()[0].children[2]['aria-selected'], 'true');
  ui.get('copy').fire('click');
  assert.equal(ui.messages.at(-1).row, 55);
  assert.equal(ui.messages.at(-1).column, 1);
  press(ui, 'ArrowUp');
  assert.equal(ui.state().page, 0);
  assert.equal(ui.body()[49].children[2]['aria-selected'], 'true');
  press(ui, 'PageDown');
  assert.equal(ui.state().page, 1);
  assert.equal(ui.body()[49].children[2]['aria-selected'], 'true');
  press(ui, 'End', { ctrlKey: true });
  assert.equal(ui.state().page, 2);
  assert.equal(ui.body()[4].children[2]['aria-selected'], 'true');
  press(ui, 'PageUp');
  assert.equal(ui.state().page, 1);
  assert.equal(ui.body()[4].children[2]['aria-selected'], 'true');
});

test('Table: leaves button shortcuts and modified arrow keys to the browser', () => {
  const ui = table();
  ui.send([['A'], ['one']]);
  ui.body()[0].children[1].focus();
  const count = ui.messages.length;
  let prevented = false;
  ui.get('grid').fire('keydown', { target: ui.body()[0].children[0].children[0], key: 'c', ctrlKey: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(ui.messages.length, count);
  assert.equal(press(ui, 'ArrowDown', { shiftKey: true }), false);
  assert.equal(press(ui, 'ArrowRight', { ctrlKey: true }), false);
  assert.equal(press(ui, 'ArrowLeft', { altKey: true }), false);
});

test('Table: shows the match count and clears the search with the reset button or Escape', () => {
  const ui = table();
  ui.send([['Name'], ['Anna'], ['Ben']]);
  assert.equal(ui.get('reset').disabled, true);
  assert.equal(ui.get('resultsBar').hidden, true);
  ui.get('search').value = 'absent';
  ui.get('search').fire('input');
  assert.equal(ui.get('resultStatus').textContent, 'Showing 0 of 2');
  assert.equal(ui.get('resultsBar').hidden, false);
  assert.equal(ui.get('clearSearch').hidden, false);
  assert.equal(ui.get('emptyReset').hidden, false);
  ui.get('emptyReset').fire('click');
  assert.equal(ui.body().length, 2);
  assert.equal(ui.get('search').focused, true);
  assert.equal(ui.get('clearSearch').hidden, true);
  assert.equal(ui.get('resultsBar').hidden, true);
  ui.get('search').value = 'Anna';
  ui.get('search').fire('input');
  let prevented = false;
  ui.get('search').fire('keydown', { key: 'Escape', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(ui.body().length, 2);
});

test('Table: distinguishes empty fields from missing fields in the cell inspector', () => {
  const ui = table();
  const value = 'First line\n<img src=x onerror=alert(1)>\nLast line';
  ui.send([['A', 'B'], [value, ''], ['short']]);
  ui.body()[0].children[1].focus();
  assert.equal(ui.get('cellValue').textContent, value);
  assert.equal(ui.get('cellLabel').textContent, 'Record 2 · A');
  ui.body()[0].children[2].focus();
  assert.equal(ui.get('cellValue').textContent, 'Empty cell');
  assert.equal(ui.get('copy').disabled, false);
  ui.body()[1].children[2].focus();
  assert.equal(ui.get('cellValue').textContent, 'This record has no field in this column');
  assert.equal(ui.get('copy').disabled, true);
  ui.send([['A'], ['new']]);
  assert.equal(ui.get('cellInspector')['data-selected'], 'false');
});

test('Table: restores row density when reopening the panel', () => {
  const ui = table();
  ui.send([['A'], ['one']]);
  ui.get('density').value = 'compact';
  ui.get('density').fire('change');
  assert.equal(ui.get('documentBody')['data-density'], 'compact');
  const restored = table(ui.state());
  assert.equal(restored.get('density').value, 'compact');
  assert.equal(restored.get('documentBody')['data-density'], 'compact');
  assert.equal(table({ density: 'invalid' }).get('density').value, 'compact');
  assert.equal(table().get('density').value, 'compact');
  assert.equal(table({ density: 'comfortable' }).get('density').value, 'comfortable');
});

test('Table: keeps load errors visible when changing or resetting a search', () => {
  const ui = table();
  ui.error('File too large');
  ui.get('search').value = 'text';
  ui.get('search').fire('input');
  ui.get('reset').fire('click');
  assert.equal(ui.get('warning').textContent, 'File too large');
  assert.equal(ui.get('warning').hidden, false);
  assert.equal(ui.get('summary').textContent, 'Table unavailable');
  assert.equal(ui.get('grid')['aria-busy'], 'false');
  ui.send([['A'], ['one']]);
  assert.equal(ui.get('warning').hidden, true);
  assert.equal(ui.get('summary').textContent, '1 row · 1 column');
});

test('Table: closes settings on an outside click and restores focus on Escape', () => {
  const ui = table();
  const settings = ui.get('settings'), summary = ui.get('settingsSummary');
  const target = ui.get('density');
  settings.contains = element => element === target;
  settings.querySelector = () => summary;
  settings.open = true;
  ui.get('document').fire('click', { target });
  assert.equal(settings.open, true);
  let prevented = false;
  ui.get('document').fire('keydown', { target, key: 'Escape', preventDefault: () => { prevented = true; } });
  assert.equal(settings.open, false);
  assert.equal(prevented, true);
  assert.equal(summary.focused, true);
  settings.open = true;
  ui.get('document').fire('click', { target: ui.get('search') });
  assert.equal(settings.open, false);
});
