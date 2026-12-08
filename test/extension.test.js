'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function extension({ text = '\ufeffname,value\r\n"first\nsecond",42\r\nlast,7', config = {}, visibleLines, showText = true } = {}) {
  const listeners = {};
  const listen = name => callback => { (listeners[name] ||= []).push(callback); return { dispose() {} }; };
  let nextTimer = 0;
  const timers = new Map();
  const emit = (name, value) => {
    for (const callback of listeners[name] || []) callback(value);
    for (const [id, callback] of timers) { timers.delete(id); callback(); }
  };
  class Range {
    constructor(start, end) { this.start = start; this.end = end; }
    isEqual(other) {
      return this.start.line === other.start.line && this.start.character === other.start.character &&
        this.end.line === other.end.line && this.end.character === other.end.character;
    }
  }
  const reads = { whole: 0, ranges: [] };
  const document = {
    uri: { path: '/data.csv', toString: () => '/data.csv' }, version: 1, languageId: 'csv',
    text,
    lines() { return this.text.split(/\r\n|\r|\n/); },
    get lineCount() { return this.lines().length; },
    lineAt(line) {
      const length = this.lines()[line].length;
      return { range: new Range({ line, character: 0 }, { line, character: length }) };
    },
    getText(range) {
      if (!range) { reads.whole++; return this.text; }
      reads.ranges.push(range);
      return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
    },
    offsetAt(position) {
      const breaks = /\r\n|\r|\n/g;
      let start = 0;
      for (let i = 0; i < position.line; i++) {
        if (!breaks.exec(this.text)) return this.text.length;
        start = breaks.lastIndex;
      }
      return Math.min(this.text.length, start + position.character);
    },
    positionAt(offset) {
      const lines = this.text.slice(0, offset).split(/\r\n|\r|\n/);
      return { line: lines.length - 1, character: lines.at(-1).length };
    }
  };
  const writes = [], shown = [], commands = new Map(), executed = [], messages = [];
  let provider, receive, indexes = 0;
  const decorated = new Map();
  const textEditor = {
    document,
    get visibleRanges() {
      const [first, last] = visibleLines || [0, document.lineCount - 1];
      return [new Range(document.lineAt(first).range.start, document.lineAt(last).range.end)];
    },
    setDecorations(type, ranges) { decorated.set(type, ranges); }
  };
  const vscode = {
    workspace: {
      getConfiguration: () => ({ get: (name, fallback) => config[name] ?? fallback }),
      onDidChangeTextDocument: listen('change'), onDidCloseTextDocument: listen('close'),
      onDidChangeConfiguration: listen('config')
    },
    window: {
      visibleTextEditors: showText ? [textEditor] : [], activeTextEditor: textEditor,
      createTextEditorDecorationType: () => ({ dispose() {} }),
      onDidChangeVisibleTextEditors: listen('visible'),
      onDidChangeTextEditorVisibleRanges: listen('scroll'),
      registerCustomEditorProvider: (_, value) => { provider = value; return { dispose() {} }; },
      showTextDocument: async (doc, options) => { shown.push({ doc, options }); }
    },
    commands: {
      registerCommand: (name, callback) => { commands.set(name, callback); return { dispose() {} }; },
      executeCommand: async (...args) => { executed.push(args); }
    },
    env: { clipboard: { writeText: async text => { writes.push(text); } } },
    ViewColumn: { Beside: -2 },
    Range,
    Uri: { joinPath: (_, ...parts) => parts.join('/') }
  };
  const realCsv = require('../src/csv');
  const sandbox = {
    require: name => name === 'vscode' ? vscode : name === './csv' ? {
      ...realCsv, buildCsvIndex: (...args) => { indexes++; return realCsv.buildCsvIndex(...args); }
    } : require(name),
    module: { exports: {} }, Buffer,
    setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: id => timers.delete(id)
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8'), sandbox);
  sandbox.module.exports.activate({ subscriptions: [], extensionUri: '/extension' });
  const panel = {
    active: true, visible: true, onDidDispose() {}, onDidChangeViewState: listen('panelState'),
    webview: { asWebviewUri: uri => uri, cspSource: 'vscode-webview:', postMessage: async message => { messages.push(message); }, onDidReceiveMessage: callback => { receive = callback; return { dispose() {} }; } }
  };
  provider.resolveCustomTextEditor(document, panel);
  return { document, panel, vscode, writes, shown, messages, commands, executed, emit, reads, decorated,
    send: message => receive(message), indexes: () => indexes, scroll: (first, last) => { visibleLines = [first, last]; emit('scroll'); } };
}

test('VS Code: copy reads from the document and rejects stale coordinates', async () => {
  const ext = extension();
  await ext.send({ type: 'ready' });
  await ext.send({ type: 'copy', row: 1, column: 0, version: 1, delimiter: ',' });
  assert.deepEqual(ext.writes, ['first\nsecond']);
  ext.document.version++;
  ext.document.text = 'name,value\nnew,5';
  await ext.send({ type: 'copy', row: 1, column: 0, version: 1, delimiter: ',' });
  assert.equal(ext.writes.length, 1);
  assert.equal(ext.messages.at(-1).type, 'notice');
  assert.equal(ext.messages.at(-2).version, 2);
  await ext.send({ type: 'copy', row: -1, column: 0, version: 2, delimiter: ',' });
  await ext.send({ type: 'copy', row: 1, column: 99, version: 2, delimiter: ',' });
  assert.equal(ext.writes.length, 1);
});
test('VS Code: opening a source record handles multiline fields and uses the adjacent editor', async () => {
  const ext = extension();
  await ext.send({ type: 'ready' });
  await ext.send({ type: 'source', row: 2, version: 1, delimiter: ',' });
  assert.equal(ext.shown[0].doc, ext.document);
  assert.equal(ext.shown[0].options.viewColumn, -2);
  assert.deepEqual(ext.shown[0].options.selection.start, { line: 3, character: 0 });
});
test('VS Code: switching from the active table opens its file', async () => {
  const ext = extension();
  ext.vscode.window.activeTextEditor = { document: { uri: '/other.csv' } };
  await ext.commands.get('csvDualViewer.openText')();
  assert.equal(ext.executed[0][1], ext.document.uri);
});
test('VS Code: highlighting reuses the index until the text or delimiter changes', () => {
  const config = {};
  const ext = extension({ config });
  assert.equal(ext.indexes(), 1);
  const initialReads = ext.reads.whole;
  ext.emit('visible');
  assert.equal(ext.reads.whole, initialReads);
  assert.equal(ext.indexes(), 1);
  ext.document.version++;
  ext.emit('change', { document: ext.document });
  assert.equal(ext.indexes(), 2);
  ext.emit('config', { affectsConfiguration: () => true });
  assert.equal(ext.indexes(), 2);
  config.delimiter = ';';
  ext.emit('config', { affectsConfiguration: () => true });
  assert.equal(ext.indexes(), 3);
  config.colorize = false;
  ext.emit('config', { affectsConfiguration: () => true });
  assert.ok([...ext.decorated.values()].every(ranges => ranges.length === 0));
});

test('VS Code: scrolling within a multiline record highlights only visible fields', () => {
  const ext = extension({ visibleLines: [0, 0] });
  const coloredText = () => [...ext.decorated.values()].map(ranges => Array.from(ranges, range =>
    ext.document.text.slice(ext.document.offsetAt(range.start), ext.document.offsetAt(range.end))));
  assert.deepEqual(coloredText(), [['name'], ['value'], [], [], [], []]);
  const initialReads = ext.reads.whole;
  ext.scroll(2, 2);
  assert.deepEqual(coloredText(), [['second"'], ['42'], [], [], [], []]);
  ext.scroll(3, 3);
  assert.deepEqual(coloredText(), [['last'], ['7'], [], [], [], []]);
  assert.equal(ext.indexes(), 1);
  assert.equal(ext.reads.whole, initialReads);
});

test('VS Code: the webview receives the source text and the host indexes records on demand', async () => {
  const ext = extension({ showText: false });
  await ext.send({ type: 'ready' });
  assert.equal(ext.messages[0].text, ext.document.text);
  assert.equal(ext.messages[0].rows, undefined);
  assert.equal(ext.reads.whole, 1);
  assert.equal(ext.indexes(), 0);
  ext.emit('config', { affectsConfiguration: () => true });
  assert.equal(ext.messages.length, 1);
  assert.equal(ext.reads.whole, 1);
  await ext.send({ type: 'copy', row: 2, column: 1, version: 1, delimiter: ',' });
  await ext.send({ type: 'copy', row: 1, column: 1, version: 1, delimiter: ',' });
  assert.deepEqual(ext.writes, ['7', '42']);
  assert.equal(ext.indexes(), 1);
  assert.equal(ext.reads.whole, 2);
});

test('VS Code: showing a hidden table sends the current document version', async () => {
  const ext = extension({ showText: false });
  ext.panel.visible = false;
  await ext.send({ type: 'ready' });
  assert.equal(ext.reads.whole, 0);
  ext.panel.visible = true;
  ext.emit('panelState');
  assert.equal(ext.messages.at(-1).version, 1);
  ext.panel.visible = false;
  ext.emit('panelState');
  ext.document.text = 'a,b\n1,2';
  ext.document.version++;
  ext.emit('change', { document: ext.document });
  assert.equal(ext.messages.length, 1);
  ext.panel.visible = true;
  ext.emit('panelState');
  assert.equal(ext.messages.at(-1).text, ext.document.text);
  await ext.send({ type: 'ready' });
  assert.equal(ext.messages.at(-1).version, 2);
});

test('VS Code: the host rebuilds the index on demand after the last panel is hidden', async () => {
  const ext = extension({ showText: false });
  const copy = { type: 'copy', row: 1, column: 0, version: 1, delimiter: ',' };
  await ext.send({ type: 'ready' });
  await ext.send(copy);
  assert.equal(ext.indexes(), 1);
  ext.panel.visible = false;
  ext.emit('panelState');
  ext.panel.visible = true;
  ext.emit('panelState');
  assert.equal(ext.indexes(), 1);
  await ext.send(copy);
  assert.equal(ext.indexes(), 2);
  assert.deepEqual(ext.writes, ['first\nsecond', 'first\nsecond']);
});

test('VS Code: changing the delimiter invalidates coordinates from the same document version', async () => {
  const ext = extension();
  await ext.send({ type: 'delimiter', value: ';' });
  await ext.send({ type: 'copy', row: 0, column: 0, version: 1, delimiter: ',' });
  assert.equal(ext.writes.length, 0);
  await ext.send({ type: 'copy', row: 0, column: 0, version: 1, delimiter: ';' });
  assert.deepEqual(ext.writes, ['name,value']);
});

test('VS Code: the size limit counts UTF-8 bytes and skips reading obviously oversized documents', async () => {
  const config = { maxFileSizeMB: 1 };
  const ext = extension({ text: 'a'.repeat(1024 * 1024 + 1), showText: false, config });
  await ext.send({ type: 'ready' });
  assert.equal(ext.messages.at(-1).type, 'error');
  assert.equal(ext.reads.whole, 0);
  ext.document.text = 'é'.repeat(512 * 1024 + 1);
  ext.document.version++;
  await ext.send({ type: 'ready' });
  assert.equal(ext.messages.at(-1).type, 'error');
  assert.equal(ext.reads.whole, 1);
  config.maxFileSizeMB = 2;
  ext.emit('config', { affectsConfiguration: () => true });
  assert.equal(ext.messages.at(-1).text, ext.document.text);
});
