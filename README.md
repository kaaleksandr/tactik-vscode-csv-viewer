# tactik-vscode-csv-viewer

Edit CSV and TSV files in the VS Code text editor with color-coded columns, or open the same document as a searchable, sortable table. The table updates as you type in the text editor, including before you save. All file processing happens locally.

![Searching employee records, sorting by salary and inspecting a cell](docs/demo.gif)

## Install

1. Download the `.vsix` attachment from [GitHub Releases](https://github.com/kaaleksandr/tactik-vscode-csv-viewer/releases).
2. In VS Code 1.85 or later, open the Command Palette, run **Extensions: Install from VSIX...**, and select the downloaded file.

If you previously installed **CSV Dual Viewer**, uninstall it before installing the renamed VSIX. VS Code treats the two package names as separate extensions. Your existing `csvDualViewer.*` settings, keyboard shortcuts and default editor associations continue to work.

After an update, run **Developer: Reload Window** and reopen the table to load the new interface.

## Open a file

1. Open a `.csv` or `.tsv` file. In text view, six repeating colors help you follow columns as you edit.
2. Click the table icon in the editor title bar or run **CSV: Open Table**. You can also right-click the file in the Explorer and select the same command.
3. Click a record number in the table to open that record in a text editor beside it. To switch the table itself back to the text editor, click **Text** or run **CSV: Open Text**.

To make the table the default editor for a file type, use **Reopen Editor With...**, then **Configure default editor** and choose **CSV: Table**.

## Explore the table

- Search all columns or pick one from the column selector. Press `Esc` in the search box or use its clear button to remove the query. **Reset** clears the query, column filter and sort order together.
- Click a column heading to sort. Click again to reverse the order. The headings and source record numbers stay visible as you scroll. Record numbers count the header and treat a quoted multiline field as part of one record, so they still lead to the right source text after filtering and sorting.
- Select a cell to see its full value below the table. Click **Copy** to copy it. Use the text editor beside the table to edit the value.
- Choose 50, 100, 250 or 500 rows per page. Under **View and format**, you can change the delimiter, toggle headers and switch between compact (default) and comfortable rows. The table remembers these choices, the current page, search and sort when VS Code restores its panel during a session.

The interface adapts to narrow editor groups and to light, dark and high-contrast VS Code themes.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Tab` | Move between a focusable cell and the surrounding controls. |
| Arrow keys | Move to an adjacent cell. |
| `Home` / `End` | Move to the first or last cell in the row. |
| `Page Up` / `Page Down` | Move one page through the current results. |
| `Ctrl+Home` / `Ctrl+End` (`Cmd` on macOS) | Move to the first or last cell in the results. |
| `Ctrl+C` (`Cmd+C` on macOS) | Copy the focused cell, or copy selected text if you have highlighted part of a value. |

### Sorting and file formats

A column sorts numerically when all its nonempty values are numbers. It recognizes signs, decimal points or commas, and exponents such as `2e3`. Long integers retain their precision. Filtering preserves the column's sort rules. Mixed and text columns use natural order, so `item2` comes before `item10`. Empty cells come last in both directions, and equal values keep their original order.

A comma inside a number is a decimal separator. For example, `1,234` represents 1.234. Quote that field when the CSV delimiter is also a comma.

The reader supports UTF-8 BOM, LF and CRLF line endings, doubled quotes (`""`) and newlines inside quoted fields. It warns about malformed quotes and inconsistent field counts. VS Code handles text decoding. Use **Reopen with Encoding** if a file uses an encoding such as Windows-1251.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `csvDualViewer.delimiter` | `"auto"` | Detect the separator, or set it to a comma, semicolon, tab (`"\t"`) or pipe. |
| `csvDualViewer.hasHeader` | `true` | Use the first record as the column headings. |
| `csvDualViewer.colorize` | `true` | Color columns in the text editor. |
| `csvDualViewer.maxFileSizeMB` | `10` | Size limit for the table and column colors, from 1 to 100 MB. Larger files can still be opened as text. |

Automatic detection samples the first 30 records of a CSV file. For `.tsv` files, automatic mode uses a tab. If detection chooses the wrong separator, select it under **View and format** for that table. To change it for text highlighting as well, use the extension setting.

The table keeps the document text and a four-byte offset per record. It reads cell values on demand for the current page, scans values during a search and temporarily stores keys for the column being sorted. The text editor highlights fields in the visible area as you scroll.

## Develop and test

Open the repository in VS Code and press **F5** with the **Run tactik-vscode-csv-viewer** launch configuration. The Extension Development Host opens `examples/demo.csv`. The extension has no runtime package dependencies and uses the [VS Code Custom Editor API](https://code.visualstudio.com/api/extension-guides/custom-editors).

Try the two sample files in `examples/`.

- [demo.csv](examples/demo.csv) contains 120 employee records. Go to page 2 to see the last 20 at the default page size, or search for `Developer` in the **Role** column. Sort **Salary** in descending order to find the highest-paid developer. Clear the filters with **Reset**, then click the record number for Denis, who follows a multiline field. Edit his salary in the text editor and watch the table update.
- [semicolon.csv](examples/semicolon.csv) contains 105 pantry items. Open it in table view to try semicolon detection, then click **Price** to sort decimal-comma values numerically.

To run the checks and build a VSIX, use Node.js 24 and run these commands from the repository root.

```sh
npm ci
npm run check
npm test
npm run package
```

The tests cover parsing, filtering, sorting, pagination, state restoration, copying and navigation to a source record. Interface tests use a simulated DOM and VS Code API. Use the Extension Development Host for visual checks. If PowerShell blocks `npm.ps1`, use `npm.cmd` for the commands above.

## Release on GitHub

The Git tag sets the release version. Run `npm ci` once in a new clone to install the local tag hook. Commit the release changes and changelog, then tag the current commit with `v` followed by the desired semantic version. For example, to release version 0.2.3, run

```sh
git tag v0.2.3
git push origin v0.2.3
```

Creating the tag updates the `version` field in the working copy of `package.json`, the single file that stores the extension version. The tagged commit keeps its original contents. If you use a custom Git hooks directory or an existing `reference-transaction` hook, local packaging also reads the release tag on the current commit.

If an npm command skips lifecycle scripts and copies the extension version into `package-lock.json`, run `npm run prepare` to remove those fields.

On GitHub, pushing the tag sets the version in the build checkout, runs the checks and attaches the VSIX to the release. The VSIX filename and its manifests use the pushed tag's version.

## License

Copyright (c) 2026 tactik-vscode-csv-viewer contributors.

Licensed under the [Apache License, Version 2.0](LICENSE).
