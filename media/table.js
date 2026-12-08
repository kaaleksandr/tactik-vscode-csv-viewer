'use strict';
(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const saved = vscode.getState() || {};
  const validIndex = value => Number.isInteger(value) && value >= 0;
  const { buildCsvIndex, readCsvRow, readCsvCell, csvRowSome } = csvViewerParser;
  let text = '', delimiter = ',', rowOffsets = [], headings = [], warnings = [], version, errorMessage = '';
  let page = validIndex(saved.page) ? saved.page : 0;
  let sortColumn = validIndex(saved.sortColumn) ? saved.sortColumn : -1;
  let direction = saved.direction === -1 ? -1 : 1;
  let selectedColumn = validIndex(saved.column) ? saved.column : -1;
  let pageSize = [50, 100, 250, 500].includes(saved.pageSize) ? saved.pageSize : 100;
  let headerInitialized = false;
  let resultRows, resultCount = 0, firstRow = 0, width = 0, mismatches = 0, selectedCell, numericSort;
  let previousQuery = '';
  const sourceRowAt = position => resultRows ? resultRows[position] : firstRow + position;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  // Compare decimal digits directly so long integers never lose precision.
  function numericKey(value) {
    const match = /^([+-]?)(\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE]([+-]?\d+))?$/.exec(value);
    if (!match) return null;
    const exponent = Number(match[3] || 0);
    if (!Number.isSafeInteger(exponent)) return null;
    const mantissa = match[2];
    const point = mantissa.search(/[.,]/);
    const raw = point < 0 ? mantissa : mantissa.slice(0, point) + mantissa.slice(point + 1);
    let leading = 0, end = raw.length;
    while (leading < end && raw[leading] === '0') leading++;
    while (end > leading && raw[end - 1] === '0') end--;
    const digits = raw.slice(leading, end);
    const order = (point < 0 ? raw.length : point) + exponent - leading;
    if (!Number.isSafeInteger(order)) return null;
    return { sign: digits ? (match[1] === '-' ? -1 : 1) : 0, digits, order };
  }
  function compareNumbers(a, b) {
    if (a.sign !== b.sign) return a.sign - b.sign;
    if (!a.sign) return 0;
    if (a.order !== b.order) return a.sign * (a.order < b.order ? -1 : 1);
    // Trailing zeroes were removed, so a longer matching prefix always sorts higher.
    return a.sign * (a.digits < b.digits ? -1 : a.digits > b.digits ? 1 : 0);
  }
  $('search').value = typeof saved.search === 'string' ? saved.search : '';
  $('pageSize').value = String(pageSize);
  $('density').value = saved.density === 'comfortable' ? 'comfortable' : 'compact';
  document.body.setAttribute('data-density', $('density').value);
  const persist = () => vscode.setState({
    search: $('search').value, header: $('header').checked, delimiter: $('delimiter').value,
    column: selectedColumn, page, pageSize, sortColumn, direction, density: $('density').value
  });
  const cell = (tag, value) => { const el = document.createElement(tag); el.textContent = value; return el; };
  const columnName = index => headings[index] || `Column ${index + 1}`;
  function updateColumns() {
    firstRow = $('header').checked && rowOffsets.length ? 1 : 0;
    headings = firstRow ? readCsvRow(text, delimiter, rowOffsets[0]) : [];
    if (selectedColumn >= width) selectedColumn = -1;
    if (sortColumn >= width) sortColumn = -1;
    const options = document.createDocumentFragment();
    const all = cell('option', 'All columns');
    all.value = 'all';
    options.append(all);
    for (let c = 0; c < width; c++) {
      const option = cell('option', columnName(c));
      option.value = String(c);
      options.append(option);
    }
    $('column').replaceChildren(options);
    $('column').value = selectedColumn < 0 ? 'all' : String(selectedColumn);
    renderHeader();
  }

  function renderHeader() {
    $('head').replaceChildren();
    if (width) {
      const tr = document.createElement('tr');
      const number = cell('th', '#');
      number.scope = 'col';
      tr.append(number);
      for (let c = 0; c < width; c++) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.setAttribute('aria-sort', sortColumn === c ? (direction === 1 ? 'ascending' : 'descending') : 'none');
        const button = cell('button', columnName(c));
        button.title = `Sort by ${columnName(c)} in ${sortColumn === c && direction === 1 ? 'descending' : 'ascending'} order`;
        if (sortColumn === c) button.textContent += direction === 1 ? ' ↑' : ' ↓';
        th.append(button);
        tr.append(th);
      }
      $('head').append(tr);
    }
  }

  function sortedRows(matches, count) {
    const sourceRow = position => matches ? matches[position] : firstRow + position;
    const keys = new Array(count);
    if (numericSort !== false) {
      // Infer from every source record once, even when only a few records match.
      const infer = numericSort === undefined;
      const length = infer ? rowOffsets.length - firstRow : count;
      numericSort = true;
      let nextMatch = 0;
      for (let i = 0; i < length; i++) {
        const row = infer ? firstRow + i : sourceRow(i);
        const value = readCsvCell(text, delimiter, rowOffsets[row], sortColumn)?.trim();
        const key = value ? numericKey(value) : null;
        if (value && !key) { numericSort = false; break; }
        if (nextMatch < count && row === sourceRow(nextMatch)) keys[nextMatch++] = key;
      }
    }
    if (!numericSort) {
      for (let i = 0; i < count; i++) {
        const value = readCsvCell(text, delimiter, rowOffsets[sourceRow(i)], sortColumn);
        keys[i] = value?.trim() ? value : null;
      }
    }
    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    order.sort((a, b) => {
      const left = keys[a], right = keys[b];
      if (left === null || right === null) return Number(left === null) - Number(right === null);
      return direction * (numericSort ? compareNumbers(left, right) : collator.compare(left, right));
    });
    for (let i = 0; i < count; i++) order[i] = sourceRow(order[i]);
    return order;
  }

  function rebuild(refineSearch = false) {
    const total = rowOffsets.length - firstRow;
    const query = $('search').value.toLocaleLowerCase();
    if (query) {
      // Narrow an existing search in place. Its indices start in source order.
      const previous = refineSearch && sortColumn < 0 && Array.isArray(resultRows) && query.includes(previousQuery)
        ? resultRows : undefined;
      const candidates = previous?.length ?? total;
      resultRows = previous ?? [];
      let count = 0;
      const containsQuery = value => value.toLocaleLowerCase().includes(query);
      for (let i = 0; i < candidates; i++) {
        const row = previous ? previous[i] : firstRow + i;
        const matches = selectedColumn < 0
          ? csvRowSome(text, delimiter, rowOffsets[row], containsQuery)
          : containsQuery(readCsvCell(text, delimiter, rowOffsets[row], selectedColumn) || '');
        if (matches) resultRows[count++] = row;
      }
      resultRows.length = count;
    } else {
      resultRows = undefined;
    }
    previousQuery = query;
    resultCount = resultRows?.length ?? total;
    if (sortColumn >= 0 && resultCount > 1) resultRows = sortedRows(resultRows, resultCount);
    page = Math.min(page, Math.max(0, Math.ceil(resultCount / pageSize) - 1));
    const messages = errorMessage ? [errorMessage] : [...warnings];
    if (mismatches) messages.push(`${mismatches} ${mismatches === 1 ? 'row has' : 'rows have'} a different number of fields than the first row.`);
    $('warning').textContent = messages.join(' ');
    $('warning').hidden = !messages.length;
    $('summary').textContent = errorMessage ? 'Table unavailable' : `${total} ${total === 1 ? 'row' : 'rows'} · ${width} ${width === 1 ? 'column' : 'columns'}`;
    const status = [query ? `Showing ${resultCount} of ${total}` : `All records · ${total}`];
    if (sortColumn >= 0) status.push(`${columnName(sortColumn)} ${direction === 1 ? '↑' : '↓'}`);
    $('resultStatus').textContent = errorMessage ? 'Could not load data' : status.join(' · ');
    $('clearSearch').hidden = !$('search').value;
    $('reset').disabled = !$('search').value && selectedColumn < 0 && sortColumn < 0;
    $('resultsBar').hidden = !errorMessage && $('reset').disabled;
    renderPage();
  }

  function copyCell() {
    if (selectedCell && !$('copy').disabled) vscode.postMessage({ type: 'copy', row: sourceRowAt(selectedCell.position), column: selectedCell.column, version, delimiter });
  }
  function renderPage() {
    selectedCell = undefined;
    $('copy').disabled = true;
    $('cellInspector').setAttribute('data-selected', 'false');
    $('cellLabel').textContent = 'Cell value';
    $('cellValue').textContent = 'Select a cell to see its full value';
    $('notice').textContent = 'Click a record number to open it in the source file.';
    const body = $('body');
    body.replaceChildren();
    const fragment = document.createDocumentFragment();
    const start = page * pageSize;
    const end = Math.min(start + pageSize, resultCount);
    for (let position = start; position < end; position++) {
      const index = sourceRowAt(position);
      const values = readCsvRow(text, delimiter, rowOffsets[index]);
      const tr = document.createElement('tr');
      tr.dataset.fieldCount = String(values.length);
      const number = document.createElement('td');
      const source = cell('button', String(index + 1));
      source.title = `Open record ${index + 1} in the source file`;
      number.append(source);
      tr.append(number);
      for (let c = 0; c < width; c++) {
        const td = cell('td', values[c] ?? '');
        td.tabIndex = position === start && c === 0 ? 0 : -1;
        tr.append(td);
      }
      fragment.append(tr);
    }
    body.append(fragment);
    $('empty').hidden = resultCount > 0;
    $('emptyState').hidden = resultCount > 0;
    $('empty').textContent = errorMessage ? 'Table unavailable' : $('search').value ? 'No matches found' : 'No data';
    $('emptyHint').textContent = errorMessage ? 'Open the file in the text editor or change the file settings.' : $('search').value ? 'Try a different search, select all columns, or reset the search.' : 'Check the delimiter and first-row header settings.';
    $('emptyReset').hidden = !!errorMessage || !$('search').value;
    $('count').textContent = resultCount ? `${start + 1}–${end} of ${resultCount}` : '0 rows';
    $('page').textContent = `${page + 1} / ${Math.max(1, Math.ceil(resultCount / pageSize))}`;
    $('previous').disabled = page === 0;
    $('next').disabled = end >= resultCount;
    $('grid').scrollTop = 0;
    persist();
  }

  $('head').addEventListener('click', ({ target }) => {
    if (target.tagName !== 'BUTTON') return;
    const column = target.parentElement.cellIndex - 1;
    if (column !== sortColumn) numericSort = undefined;
    direction = sortColumn === column ? -direction : 1;
    sortColumn = column;
    page = 0;
    renderHeader();
    rebuild();
    $('head').children[0].children[column + 1].children[0].focus();
  });
  function onBodyEvent(event) {
    const target = event.target;
    const button = target.tagName === 'BUTTON';
    const td = button ? target.parentElement : target;
    if (td.tagName !== 'TD') return;
    const tr = td.parentElement;
    const position = page * pageSize + tr.sectionRowIndex;
    const row = sourceRowAt(position);
    if (button) {
      if (event.type === 'click') vscode.postMessage({ type: 'source', row, version, delimiter });
      return;
    }
    const column = td.cellIndex - 1;
    if (column < 0 || selectedCell?.element === td) return;
    const previous = selectedCell?.element ?? $('body').children[0].children[1];
    previous.tabIndex = -1;
    previous.setAttribute('aria-selected', 'false');
    selectedCell = { position, column, element: td };
    td.tabIndex = 0;
    td.setAttribute('aria-selected', 'true');
    const missing = column >= Number(tr.dataset.fieldCount);
    const label = `Record ${row + 1} · ${columnName(column)}`;
    $('copy').disabled = missing;
    $('notice').textContent = label;
    $('cellInspector').setAttribute('data-selected', 'true');
    $('cellLabel').textContent = label;
    $('cellValue').textContent = missing ? 'This record has no field in this column' : td.textContent || 'Empty cell';
  }
  $('body').addEventListener('click', onBodyEvent);
  $('body').addEventListener('focusin', onBodyEvent);
  $('copy').addEventListener('click', copyCell);
  const popovers = [$('settings'), $('keyboardTips')];
  document.addEventListener('click', event => {
    for (const popover of popovers) if (popover.open && !popover.contains(event.target)) popover.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    for (const popover of popovers) {
      if (!popover.open || !popover.contains(event.target)) continue;
      event.preventDefault();
      popover.open = false;
      popover.querySelector('summary').focus();
    }
  });
  $('grid').addEventListener('keydown', event => {
    if (!selectedCell || event.target !== selectedCell.element) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !window.getSelection?.()?.toString()) {
      event.preventDefault();
      copyCell();
      return;
    }
    if (event.altKey || event.shiftKey || window.getSelection?.()?.toString()) return;
    const modified = event.ctrlKey || event.metaKey;
    let row = selectedCell.position, column = selectedCell.column;
    if (event.key === 'Home') { column = 0; if (modified) row = 0; }
    else if (event.key === 'End') { column = width - 1; if (modified) row = resultCount - 1; }
    else if (modified) return;
    else if (event.key === 'ArrowLeft') column--;
    else if (event.key === 'ArrowRight') column++;
    else if (event.key === 'ArrowUp') row--;
    else if (event.key === 'ArrowDown') row++;
    else if (event.key === 'PageUp') row -= pageSize;
    else if (event.key === 'PageDown') row += pageSize;
    else return;
    event.preventDefault();
    row = Math.max(0, Math.min(resultCount - 1, row));
    column = Math.max(0, Math.min(width - 1, column));
    const nextPage = Math.floor(row / pageSize);
    if (nextPage !== page) {
      page = nextPage;
      renderPage();
    }
    $('body').children[row % pageSize].children[column + 1].focus();
  });
  $('search').addEventListener('input', () => { page = 0; rebuild(true); });
  const clearSearch = () => {
    $('search').value = '';
    page = 0;
    rebuild();
    $('search').focus();
  };
  $('clearSearch').addEventListener('click', clearSearch);
  $('emptyReset').addEventListener('click', clearSearch);
  $('search').addEventListener('keydown', event => {
    if (event.key === 'Escape' && $('search').value) { event.preventDefault(); clearSearch(); }
  });
  $('density').addEventListener('change', () => {
    document.body.setAttribute('data-density', $('density').value === 'compact' ? 'compact' : 'comfortable');
    persist();
  });
  $('column').addEventListener('change', () => {
    selectedColumn = $('column').value === 'all' ? -1 : Number($('column').value);
    page = 0;
    rebuild();
  });
  $('header').addEventListener('change', () => { page = 0; sortColumn = -1; updateColumns(); rebuild(); });
  $('delimiter').addEventListener('change', () => {
    page = 0; sortColumn = -1; persist();
    vscode.postMessage({ type: 'delimiter', value: $('delimiter').value === 'tab' ? '\t' : $('delimiter').value });
  });
  $('pageSize').addEventListener('change', () => {
    const nextSize = Number($('pageSize').value);
    if (![50, 100, 250, 500].includes(nextSize)) return;
    page = Math.floor(page * pageSize / nextSize);
    pageSize = nextSize;
    renderPage();
  });
  $('reset').addEventListener('click', () => {
    $('search').value = '';
    selectedColumn = -1; sortColumn = -1; direction = 1; page = 0;
    updateColumns(); rebuild();
  });
  $('text').addEventListener('click', () => vscode.postMessage({ type: 'text' }));
  $('previous').addEventListener('click', () => { page = Math.max(0, page - 1); renderPage(); });
  $('next').addEventListener('click', () => { page = Math.min(page + 1, Math.max(0, Math.ceil(resultCount / pageSize) - 1)); renderPage(); });
  window.addEventListener('message', ({ data }) => {
    if (data.type === 'notice') {
      $('notice').textContent = data.message;
    } else if (data.type === 'error') {
      errorMessage = data.message;
      $('grid').setAttribute('aria-busy', 'false');
      text = ''; rowOffsets = []; width = 0; mismatches = 0; warnings = []; numericSort = undefined;
      updateColumns(); rebuild();
    } else if (data.type === 'data') {
      errorMessage = '';
      $('grid').setAttribute('aria-busy', 'false');
      $('filename').textContent = data.fileName || 'CSV Table';
      $('filename').title = data.fileName || 'CSV Table';
      text = data.text;
      delimiter = data.delimiter;
      ({ rowOffsets, width, mismatches, warnings } = buildCsvIndex(text, delimiter));
      numericSort = undefined;
      version = data.version;
      if (!headerInitialized) {
        $('header').checked = typeof saved.header === 'boolean' ? saved.header : data.hasHeader;
        headerInitialized = true;
      }
      const label = data.delimiter === '\t' ? 'tab' : data.delimiter;
      $('delimiter').options[0].textContent = `Auto (${label})`;
      updateColumns();
      rebuild();
    }
  });
  if (['auto', ',', ';', 'tab', '|'].includes(saved.delimiter)) $('delimiter').value = saved.delimiter;
  if ($('delimiter').value !== 'auto') vscode.postMessage({ type: 'delimiter', value: $('delimiter').value === 'tab' ? '\t' : $('delimiter').value });
  else vscode.postMessage({ type: 'ready' });
})();
