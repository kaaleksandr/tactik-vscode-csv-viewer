'use strict';

const vscode = require('vscode');
const crypto = require('node:crypto');
const { buildCsvIndex, detectDelimiter, forEachCsvField, readCsvCell } = require('./csv');
const VIEW = 'csvDualViewer.table';
const COLORS = ['#e5a454', '#65b5e8', '#99c56a', '#d894df', '#5fc7bc', '#e88888'];

// Find the logical record containing an offset, including inside a quoted newline.
function recordAt(offsets, offset) {
  let low = 0, high = offsets.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= offset) low = mid;
    else high = mid;
  }
  return low;
}

function activate(context) {
  const panels = new Map();
  const documents = new Map();
  const highlighted = new Map();
  const settings = uri => vscode.workspace.getConfiguration('csvDualViewer', uri);
  const canHighlight = (doc, config) => (doc.languageId === 'csv' || doc.languageId === 'tsv') && config.get('colorize', true);
  function csvSource(doc, config, override) {
    let cached = documents.get(doc);
    if (!cached || cached.version !== doc.version) {
      const end = doc.lineAt(doc.lineCount - 1).range.end;
      cached = { version: doc.version, length: doc.offsetAt(end) };
      documents.set(doc, cached);
    }
    let text;
    const getText = () => text ??= doc.getText();
    const limit = config.get('maxFileSizeMB', 10) * 1024 * 1024;
    // A UTF-16 code unit needs at most three UTF-8 bytes.
    if (cached.length <= limit && cached.length * 3 > limit) {
      cached.bytes ??= Buffer.byteLength(getText(), 'utf8');
    }
    if ((cached.bytes ?? cached.length) > limit) {
      cached.index = undefined;
      return;
    }
    let delimiter = override || config.get('delimiter', 'auto');
    if (delimiter === 'auto') {
      delimiter = cached.autoDelimiter ??= (/\.tsv$/i.test(doc.uri.path) ? '\t' : detectDelimiter(getText()));
    }
    function rowOffsets() {
      if (cached.index?.delimiter !== delimiter) {
        cached.index = { delimiter, offsets: buildCsvIndex(getText(), delimiter).rowOffsets };
      }
      return cached.index.offsets;
    }
    return { delimiter, length: cached.length, getText, rowOffsets };
  }
  const decorations = COLORS.map((color, i) => vscode.window.createTextEditorDecorationType({
    dark: { color }, light: { color: ['#925000', '#005a96', '#3e680a', '#803b91', '#006d63', '#a62d2d'][i] }
  }));
  context.subscriptions.push(...decorations);
  function colorize() {
    for (const editor of vscode.window.visibleTextEditors) {
      const doc = editor.document;
      const config = settings(doc.uri);
      const source = canHighlight(doc, config) && csvSource(doc, config);
      if (!source) {
        if (highlighted.delete(editor)) decorations.forEach(decoration => editor.setDecorations(decoration, []));
        continue;
      }
      const visible = editor.visibleRanges;
      const previous = highlighted.get(editor);
      if (previous?.document === doc && previous.version === doc.version && previous.delimiter === source.delimiter &&
          previous.visible.length === visible.length && visible.every((range, i) => range.isEqual(previous.visible[i]))) continue;
      const ranges = COLORS.map(() => []);
      const offsets = source.rowOffsets();
      for (const range of visible) {
        const start = doc.offsetAt(range.start), end = doc.offsetAt(range.end);
        if (!offsets.length || end <= start) continue;
        const recordStart = offsets[recordAt(offsets, start)];
        if (recordStart >= end) continue;
        const text = doc.getText(new vscode.Range(doc.positionAt(recordStart), range.end));
        forEachCsvField(text, source.delimiter, (from, to, column) => {
          const fieldStart = Math.max(start, recordStart + from), fieldEnd = recordStart + to;
          if (fieldEnd > fieldStart) ranges[column % COLORS.length].push(new vscode.Range(doc.positionAt(fieldStart), doc.positionAt(fieldEnd)));
        }, 0, text.length);
      }
      decorations.forEach((d, i) => editor.setDecorations(d, ranges[i]));
      highlighted.set(editor, { document: doc, version: doc.version, delimiter: source.delimiter, visible });
    }
  }
  let timer, scrollTimer;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(colorize, 180); };
  const scheduleScroll = () => {
    if (scrollTimer === undefined) scrollTimer = setTimeout(() => { scrollTimer = undefined; colorize(); }, 32);
  };
  function releaseUnusedDocuments() {
    const editors = vscode.window.visibleTextEditors;
    for (const editor of highlighted.keys()) if (!editors.includes(editor)) highlighted.delete(editor);
    const inUse = new Set();
    for (const { document } of editors) if (canHighlight(document, settings(document.uri))) inUse.add(document);
    for (const [panel, entry] of panels) if (panel.visible) inUse.add(entry.document);
    for (const doc of documents.keys()) if (!inUse.has(doc)) documents.delete(doc);
  }
  context.subscriptions.push({ dispose() { clearTimeout(timer); clearTimeout(scrollTimer); } });
  const activeUri = () => {
    for (const [panel, entry] of panels) if (panel.active) return entry.document.uri;
    return vscode.window.activeTextEditor?.document.uri;
  };
  const openText = async uri => {
    const target = uri || activeUri();
    if (target) await vscode.commands.executeCommand('vscode.openWith', target, 'default');
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('csvDualViewer.openTable', async uri => {
      const target = uri || activeUri();
      if (target) await vscode.commands.executeCommand('vscode.openWith', target, VIEW);
    }),
    vscode.commands.registerCommand('csvDualViewer.openText', openText),
    vscode.window.onDidChangeVisibleTextEditors(() => { releaseUnusedDocuments(); schedule(); }),
    vscode.window.onDidChangeTextEditorVisibleRanges(scheduleScroll),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (vscode.window.visibleTextEditors.some(editor => editor.document === event.document)) schedule();
    }),
    vscode.workspace.onDidCloseTextDocument(doc => documents.delete(doc)),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('csvDualViewer')) return;
      releaseUnusedDocuments();
      schedule();
      for (const entry of panels.values()) entry.refresh();
    }),
    vscode.window.registerCustomEditorProvider(VIEW, {
      resolveCustomTextEditor(document, panel) {
        const webview = panel.webview;
        webview.options = { enableScripts: true, localResourceRoots: ['media', 'src'].map(dir => vscode.Uri.joinPath(context.extensionUri, dir)) };
        let override, snapshot, updateTimer;
        let ready = false;
        const refresh = (force = false) => {
          clearTimeout(updateTimer);
          if (!ready || !panel.visible) {
            if (force) snapshot = undefined;
            return;
          }
          const config = settings(document.uri);
          const source = csvSource(document, config, override);
          if (!source) {
            snapshot = undefined;
            void webview.postMessage({ type: 'error', message: `This file exceeds the ${config.get('maxFileSizeMB', 10)} MB limit. Open it in the text editor or increase csvDualViewer.maxFileSizeMB.` });
            return;
          }
          const hasHeader = config.get('hasHeader', true);
          if (!force && snapshot?.version === document.version && snapshot.delimiter === source.delimiter && snapshot.hasHeader === hasHeader) return;
          snapshot = { delimiter: source.delimiter, version: document.version, hasHeader };
          void webview.postMessage({ type: 'data', text: source.getText(), ...snapshot, fileName: document.uri.path.split('/').pop() });
        };
        panels.set(panel, { refresh, document });
        const visibility = panel.onDidChangeViewState(() => {
          if (panel.visible) refresh();
          else releaseUnusedDocuments();
        });
        const changes = vscode.workspace.onDidChangeTextDocument(event => {
          if (event.document === document && ready && panel.visible) {
            clearTimeout(updateTimer);
            updateTimer = setTimeout(refresh, 180);
          }
        });
        const messages = webview.onDidReceiveMessage(async message => {
          if (!message || typeof message !== 'object') return;
          try {
            if (message.type === 'ready') { ready = true; refresh(true); }
            else if (message.type === 'delimiter' && ['auto', ',', ';', '\t', '|'].includes(message.value)) {
              ready = true;
              override = message.value;
              refresh(true);
            } else if (message.type === 'text') await openText(document.uri);
            else if (['copy', 'source'].includes(message.type)) {
              if (!snapshot || message.version !== snapshot.version || snapshot.version !== document.version || message.delimiter !== snapshot.delimiter) {
                refresh(true);
                void webview.postMessage({ type: 'notice', message: 'The document has changed. Select the cell again.' });
                return;
              }
              if (!Number.isInteger(message.row) || message.row < 0) return;
              const source = csvSource(document, settings(document.uri), snapshot.delimiter);
              if (!source) { refresh(); return; }
              const offsets = source.rowOffsets();
              if (message.row >= offsets.length) return;
              const start = document.positionAt(offsets[message.row]);
              if (message.type === 'copy') {
                if (!Number.isInteger(message.column) || message.column < 0) return;
                const end = document.positionAt(offsets[message.row + 1] ?? source.length);
                const text = document.getText(new vscode.Range(start, end));
                const value = readCsvCell(text, source.delimiter, 0, message.column);
                if (value === undefined) return;
                await vscode.env.clipboard.writeText(value);
                void webview.postMessage({ type: 'notice', message: 'Cell copied.' });
              } else {
                await vscode.window.showTextDocument(document, {
                  viewColumn: vscode.ViewColumn.Beside,
                  selection: new vscode.Range(start, start),
                  preview: true
                });
              }
            }
          } catch (error) {
            void webview.postMessage({ type: 'notice', message: `The action failed. ${error.message}` });
          }
        });
        panel.onDidDispose(() => {
          clearTimeout(updateTimer);
          changes.dispose();
          messages.dispose();
          visibility.dispose();
          panels.delete(panel);
          releaseUnusedDocuments();
        });
        webview.html = tableHtml(webview, context.extensionUri);
      }
    }, { supportsMultipleEditorsPerDocument: true })
  );
  colorize();
}

function tableHtml(webview, uri) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const parser = webview.asWebviewUri(vscode.Uri.joinPath(uri, 'src', 'csv.js'));
  const script = webview.asWebviewUri(vscode.Uri.joinPath(uri, 'media', 'table.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(uri, 'media', 'table.css'));
  const paths = {
    table: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 9v12"/>',
    text: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
    reset: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/>',
    left: '<path d="m14 6-6 6 6 6"/>',
    right: '<path d="m10 6 6 6-6 6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>'
  };
  const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${style}"><title>CSV Table</title></head>
<body>
<header class="app-header">
  <div class="document-heading"><span class="document-icon">${icon('table')}</span><div class="document-info"><div class="eyebrow">tactik-vscode-csv-viewer</div><h1 id="filename">CSV Table</h1><p id="summary" role="status">Loading…</p></div></div>
  <div class="view-switch" role="group" aria-label="Document view"><span class="view-active">${icon('table')}Table</span><button id="text" title="Open the document in the text editor">${icon('text')}Text</button></div>
</header>
<main class="workspace" aria-label="CSV viewer">
  <section class="toolbar" aria-label="Search and settings">
    <label class="search"><span class="sr-only">Search the table</span>${icon('search')}<input id="search" type="search" placeholder="Search the table…" autocomplete="off" spellcheck="false"><button id="clearSearch" class="icon-button" title="Clear search" aria-label="Clear search" hidden>${icon('close')}</button></label>
    <label class="column-filter"><span class="sr-only">Column to search</span><select id="column" aria-label="Column to search"><option value="all">All columns</option></select></label>
    <details id="settings" class="settings"><summary>${icon('settings')}<span>View and format</span></summary><div class="settings-panel">
      <p class="panel-title">Table settings</p>
      <label>Delimiter<select id="delimiter"><option value="auto">Auto</option><option value=",">Comma (,)</option><option value=";">Semicolon (;)</option><option value="tab">Tab</option><option value="|">Pipe (|)</option></select></label>
      <label>Row density<select id="density"><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
      <label class="checkbox"><input id="header" type="checkbox" checked>Use the first row as headers</label>
    </div></details>
  </section>
  <section id="resultsBar" class="results-bar" aria-label="Table status"><span id="resultStatus" role="status">Preparing table…</span><button id="reset" class="quiet-button" title="Reset filters and sorting" disabled>${icon('reset')}Reset</button></section>
  <p id="warning" role="status" hidden></p>
  <div id="grid" tabindex="0" role="region" aria-label="CSV data" aria-describedby="keyboard-help" aria-busy="true"><table><thead id="head"></thead><tbody id="body"></tbody></table><div id="emptyState" class="empty-state" hidden><span class="empty-icon">${icon('search')}</span><p id="empty">No data</p><p id="emptyHint">Records from your file will appear here.</p><button id="emptyReset" hidden>Reset search</button></div></div>
  <section id="cellInspector" class="cell-inspector" aria-label="Selected cell"><div class="cell-detail"><span id="cellLabel" class="eyebrow">Cell value</span><pre id="cellValue" tabindex="0">Select a cell to see its full value</pre></div><button id="copy" title="Copy selected cell (Ctrl+C / Cmd+C)" aria-label="Copy selected cell" disabled>${icon('copy')}<span>Copy</span></button></section>
  <footer><span id="count" aria-live="polite"></span><div class="pagination"><label class="page-size"><span>Rows per page</span><select id="pageSize"><option value="50">50</option><option value="100" selected>100</option><option value="250">250</option><option value="500">500</option></select></label><nav class="page-controls" aria-label="Table pages"><button id="previous" class="icon-button" title="Previous page" aria-label="Previous page" disabled>${icon('left')}</button><span id="page" aria-live="polite">1 / 1</span><button id="next" class="icon-button" title="Next page" aria-label="Next page" disabled>${icon('right')}</button></nav></div></footer>
</main>
<div class="status-bar"><span id="notice" role="status">Click a record number to open it in the source file.</span><details id="keyboardTips" class="keyboard-tips"><summary title="Keyboard shortcuts" aria-label="Keyboard shortcuts">Shortcuts <kbd>?</kbd></summary><div id="keyboard-help"><strong>Table navigation</strong><p><kbd>↑ ↓ ← →</kbd> Move to an adjacent cell</p><p><kbd>Home / End</kbd> Move to the first or last cell in the row</p><p><kbd>PageUp / PageDown</kbd> Move up or down one page</p><p><kbd>Ctrl / Cmd + Home / End</kbd> Move to the first or last result</p><p><kbd>Ctrl / Cmd + C</kbd> Copy the cell</p><p><kbd>Esc</kbd> Clear the search when the search box has focus</p></div></details></div>
<script nonce="${nonce}" src="${parser}"></script><script nonce="${nonce}" src="${script}"></script></body></html>`;
}

module.exports = { activate };
