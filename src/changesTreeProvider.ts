import * as vscode from 'vscode';
import * as path from 'path';
import { SnapshotStore } from './snapshotStore';
import { computeHunks, computeStats } from './diffEngine';
import { normalizeEOL } from './util/paths';

export class FileChangeNode extends vscode.TreeItem {
  constructor(
    public readonly uri: vscode.Uri,
    public readonly rel: string,
    added: number,
    removed: number
  ) {
    super(path.basename(rel), vscode.TreeItemCollapsibleState.None);
    this.description = `${path.dirname(rel) === '.' ? '' : path.dirname(rel) + '  '}[+${added} -${removed}]`;
    this.tooltip = `${rel}\n+${added} -${removed}`;
    this.contextValue = 'changedFile';
    this.resourceUri = uri;
    this.command = {
      command: 'grokChanges.openDiff',
      title: 'Open Diff',
      arguments: [uri]
    };
    this.iconPath = vscode.ThemeIcon.File;
  }
}

export class ChangesTreeProvider implements vscode.TreeDataProvider<FileChangeNode> {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  constructor(private store: SnapshotStore) {
    store.onDidChange(() => this.refresh());
  }

  refresh(): void {
    this._onDidChange.fire();
  }

  getTreeItem(el: FileChangeNode): vscode.TreeItem {
    return el;
  }

  async getChildren(): Promise<FileChangeNode[]> {
    const entries = await this.store.listChangedFiles();
    const out: FileChangeNode[] = [];
    for (const { uri, rel, baseline } of entries) {
      let current: string;
      try {
        const buf = await vscode.workspace.fs.readFile(uri);
        current = Buffer.from(buf).toString('utf8');
      } catch {
        current = '';
      }
      const normCurrent = normalizeEOL(current);
      const normBaseline = normalizeEOL(baseline);
      if (normCurrent === normBaseline) continue;
      const stats = computeStats(computeHunks(normBaseline, normCurrent));
      out.push(new FileChangeNode(uri, rel, stats.added, stats.removed));
    }
    out.sort((a, b) => a.rel.localeCompare(b.rel));
    return out;
  }
}
