import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';

export const BASELINE_SCHEME = 'grok-baseline';

export class BaselineContentProvider implements vscode.TextDocumentContentProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  constructor(private store: SnapshotStore) {
    store.onDidChange((uri) => {
      if (!uri) return;
      this._onDidChange.fire(toBaselineUri(uri));
    });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const original = fromBaselineUri(uri);
    if (!original) return '';
    const baseline = await this.store.getBaseline(original);
    return baseline ?? '';
  }
}

export function toBaselineUri(fileUri: vscode.Uri): vscode.Uri {
  return fileUri.with({ scheme: BASELINE_SCHEME, query: 'baseline' });
}

export function fromBaselineUri(uri: vscode.Uri): vscode.Uri | undefined {
  if (uri.scheme !== BASELINE_SCHEME) return undefined;
  return uri.with({ scheme: 'file', query: '' });
}
