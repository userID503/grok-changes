import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';
import { computeHunks } from './diffEngine';

export class RevertCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChange.event;

  constructor(private store: SnapshotStore) {
    store.onDidChange(() => this._onDidChange.fire());
  }

  refresh(): void { this._onDidChange.fire(); }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (document.uri.scheme !== 'file') return [];
    const baseline = await this.store.getBaseline(document.uri);
    if (baseline === undefined) return [];

    const hunks = computeHunks(baseline, document.getText());
    const lenses: vscode.CodeLens[] = [];
    const uriStr = document.uri.toString();

    for (let i = 0; i < hunks.length; i++) {
      const h = hunks[i];
      const anchor = Math.max(0, Math.min(document.lineCount - 1, h.newStart - 1));
      const range = new vscode.Range(anchor, 0, anchor, 0);

      // Compact summary of what changed — click opens full diff
      const removed = h.oldLines > 0 ? `$(diff-removed) ${h.oldLines} removed` : '';
      const added   = h.newLines > 0 ? `$(diff-added) ${h.newLines} added`     : '';
      const summary = [removed, added].filter(Boolean).join('  ');

      lenses.push(new vscode.CodeLens(range, {
        title: summary,
        command: 'grokChanges.openDiff',
        arguments: [document.uri]
      }));

      lenses.push(new vscode.CodeLens(range, {
        title: '↩ Revert',
        command: 'grokChanges.revertHunk',
        arguments: [{ uri: uriStr, hunkIndex: i }]
      }));

      lenses.push(new vscode.CodeLens(range, {
        title: '✓ Accept',
        command: 'grokChanges.acceptHunk',
        arguments: [{ uri: uriStr, hunkIndex: i }]
      }));
    }

    return lenses;
  }
}
