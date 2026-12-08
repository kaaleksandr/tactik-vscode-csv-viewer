# Changelog

## 1.0.0

- First stable release of `tactik-vscode-csv-viewer`. Edit CSV and TSV files with color-coded columns, or browse them in a searchable, sortable table. Select a record number to jump to its source in the text editor.

## 0.2.3

- Renamed the extension and its VSIX package to `tactik-vscode-csv-viewer`. Existing settings, keybindings and editor associations keep their identifiers.
- To upgrade, uninstall **CSV Dual Viewer** before installing the new VSIX. VS Code treats the two package names as separate extensions.

## 0.2.2

- Translated the extension interface, commands, settings, documentation and example files into English.
- Expanded the two sample files to 120 employee records and 105 pantry items. The README now includes a recorded walkthrough of filtering, sorting and inspecting a cell.
- The table reads values on demand from an index of record offsets, reducing memory use for large files. The text editor highlights the visible portion of the document as you scroll.
- Creating a release tag sets the version in the working copy. GitHub Actions builds from the pushed tag and attaches the VSIX with the matching version to the release.

## 0.2.1

- Redesigned the table header and search toolbar. Search fields, labels and buttons align on a grid, and the layout adapts to narrow editor groups and light, dark and high-contrast themes.
- Made compact rows the default and added a row density setting that remembers your choice. The cell inspector shows the full value on selection, and the reset controls appear when a filter or sort is active.
- Added a search clear button, support for clearing the search with Escape, and messages for empty results and loading errors.
- Fixed sorting of negative numbers and fractions. Numeric sorting supports decimal commas, exponents and long numbers without loss of precision. Empty cells sort last in both directions. Searching preserves the original column type.
- Added keyboard help and cell navigation with the arrow keys, Home, End, Page Up and Page Down. Ctrl/Cmd+Home and Ctrl/Cmd+End jump to the first and last cells in the results.
- Made the table's data cells share a single Tab stop. Ctrl+C and Cmd+C copy a cell when it has focus, preserving standard keyboard behavior on table buttons.

## 0.2.0

- Added search within a selected column and a control to reset filters and sorting.
- Added copying of a selected cell using the copy button, Ctrl+C or Cmd+C.
- Made record numbers open the corresponding source record, including records that contain multiline fields. Record numbers stay visible during horizontal scrolling.
- Added page sizes of 50, 100, 250 and 500 records. The table restores its page, sort order and filters when VS Code recreates the panel.
- Cached column highlighting by document version and reduced object allocations when parsing the table.
- Added a document version check before copying a cell or opening its source record.

## 0.1.0

- Added a text view with color-coded columns and a table view with search, sorting and pagination.
- Added CSV and TSV support, delimiter detection, escaped quotes and multiline fields.
