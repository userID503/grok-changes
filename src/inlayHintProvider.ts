import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';

export class AcceptRevertInlayProvider implements vscode.InlayHintsProvider {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeInlayHints = this._onDidChange.event;

  constructor(store: SnapshotStore) {
    store.onDidChange(() => this._onDidChange.fire());
  }

  refresh(): void { this._onDidChange.fire(); }

  provideInlayHints(): vscode.InlayHint[] { return []; }
}
