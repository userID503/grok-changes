import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';
import { computeHunks, computeChangedRanges } from './diffEngine';

export class DecorationManager implements vscode.Disposable {
  private addedType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
    isWholeLine: true,
    gutterIconPath: vscode.Uri.parse(
      `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="18"><rect width="3" height="18" fill="#2ea043"/></svg>').toString('base64')}`
    ),
    gutterIconSize: 'contain',
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.addedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left
  });

  private modifiedType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('diffEditor.modifiedLineBackground'),
    isWholeLine: true,
    gutterIconPath: vscode.Uri.parse(
      `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="18"><rect width="3" height="18" fill="#e3c811"/></svg>').toString('base64')}`
    ),
    gutterIconSize: 'contain',
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.modifiedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left
  });

  private deletedMarker = vscode.window.createTextEditorDecorationType({
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.deletedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
    gutterIconPath: vscode.Uri.parse(
      `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="18"><rect width="3" height="18" fill="#f85149"/></svg>').toString('base64')}`
    ),
    gutterIconSize: 'contain'
  });

  // Word-level highlight for changed chars within modified lines
  private wordChangedType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('diffEditor.insertedTextBackground'),
    border: '1px solid',
    borderColor: new vscode.ThemeColor('diffEditor.insertedTextBorder')
  });

  constructor(private store: SnapshotStore) {}

  async refreshEditor(editor: vscode.TextEditor): Promise<void> {
    const uri = editor.document.uri;
    if (uri.scheme !== 'file') { this.clearAll(editor); return; }
    const baseline = await this.store.getBaseline(uri);
    if (baseline === undefined) { this.clearAll(editor); return; }

    const hunks = computeHunks(baseline, editor.document.getText());
    const added: vscode.DecorationOptions[] = [];
    const modified: vscode.DecorationOptions[] = [];
    const deleted: vscode.DecorationOptions[] = [];
    const wordChanged: vscode.Range[] = [];

    for (const h of hunks) {
      if (h.newLines > 0) {
        const s = Math.max(0, h.newStart - 1);
        const e = Math.min(editor.document.lineCount - 1, h.newStart - 1 + h.newLines - 1);

        if (h.oldLines === 0) {
          // Pure addition
          added.push({ range: new vscode.Range(s, 0, e, 0) });
        } else {
          // Modified: build tooltip from old text and compute word-level ranges
          const oldLines = h.oldText.replace(/\n$/, '').split(/\r?\n/);
          const newLines = h.newText.replace(/\n$/, '').split(/\r?\n/);
          const tooltipText = oldLines.map(l => `- ${l}`).join('\n');

          modified.push({
            range: new vscode.Range(s, 0, e, 0),
            hoverMessage: new vscode.MarkdownString('**Before:**\n```\n' + tooltipText + '\n```')
          });

          // Word-level highlight per line pair
          const pairCount = Math.min(oldLines.length, newLines.length);
          for (let i = 0; i < pairCount; i++) {
            const lineNum = s + i;
            if (lineNum > editor.document.lineCount - 1) break;
            const ranges = computeChangedRanges(oldLines[i], newLines[i]);
            for (const r of ranges) {
              wordChanged.push(new vscode.Range(lineNum, r.start, lineNum, r.end));
            }
          }
          // Extra new lines (no pair) — highlight full line content
          for (let i = pairCount; i < newLines.length; i++) {
            const lineNum = s + i;
            if (lineNum > editor.document.lineCount - 1) break;
            const len = newLines[i].length;
            if (len > 0) wordChanged.push(new vscode.Range(lineNum, 0, lineNum, len));
          }
        }
      } else if (h.oldLines > 0) {
        // Pure deletion — tooltip shows what was removed
        const oldLines = h.oldText.replace(/\n$/, '').split(/\r?\n/);
        const tooltipText = oldLines.map(l => `- ${l}`).join('\n');
        const line = Math.max(0, Math.min(editor.document.lineCount - 1, h.newStart - 1));
        deleted.push({
          range: new vscode.Range(line, 0, line, 0),
          hoverMessage: new vscode.MarkdownString('**Deleted:**\n```\n' + tooltipText + '\n```')
        });
      }
    }

    editor.setDecorations(this.addedType, added);
    editor.setDecorations(this.modifiedType, modified);
    editor.setDecorations(this.deletedMarker, deleted);
    editor.setDecorations(this.wordChangedType, wordChanged);
  }

  async refreshAllVisible(): Promise<void> {
    await Promise.all(vscode.window.visibleTextEditors.map(e => this.refreshEditor(e)));
  }

  private clearAll(editor: vscode.TextEditor): void {
    editor.setDecorations(this.addedType, []);
    editor.setDecorations(this.modifiedType, []);
    editor.setDecorations(this.deletedMarker, []);
    editor.setDecorations(this.wordChangedType, []);
  }

  dispose(): void {
    this.addedType.dispose();
    this.modifiedType.dispose();
    this.deletedMarker.dispose();
    this.wordChangedType.dispose();
  }
}
