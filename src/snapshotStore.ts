import * as vscode from 'vscode';
import * as path from 'path';
import { hashPath, toRelative, workspaceRoot, relToUri, normalizeEOL } from './util/paths';

const HEADER_PREFIX = '// grok-changes path: ';

export class SnapshotStore {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri | undefined>();
  readonly onDidChange = this._onDidChange.event;

  private cache = new Map<string, string>();

  private storageDir(): vscode.Uri | undefined {
    const root = workspaceRoot();
    if (!root) return undefined;
    return vscode.Uri.joinPath(root, '.grok-changes', 'snapshots');
  }

  private fileFor(rel: string): vscode.Uri | undefined {
    const dir = this.storageDir();
    if (!dir) return undefined;
    return vscode.Uri.joinPath(dir, hashPath(rel) + '.snap');
  }

  async ensureStorageDir(): Promise<void> {
    const root = workspaceRoot();
    if (!root) return;
    const base = vscode.Uri.joinPath(root, '.grok-changes');
    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(base, 'snapshots'));
    } catch {}
    const gitignore = vscode.Uri.joinPath(base, '.gitignore');
    try {
      await vscode.workspace.fs.stat(gitignore);
    } catch {
      await vscode.workspace.fs.writeFile(gitignore, Buffer.from('*\n', 'utf8'));
    }
  }

  async hasBaseline(uri: vscode.Uri): Promise<boolean> {
    const rel = toRelative(uri);
    if (!rel) return false;
    if (this.cache.has(rel)) return true;
    const f = this.fileFor(rel);
    if (!f) return false;
    try {
      await vscode.workspace.fs.stat(f);
      return true;
    } catch {
      return false;
    }
  }

  async getBaseline(uri: vscode.Uri): Promise<string | undefined> {
    const rel = toRelative(uri);
    if (!rel) return undefined;
    const cached = this.cache.get(rel);
    if (cached !== undefined) return cached;
    const f = this.fileFor(rel);
    if (!f) return undefined;
    try {
      const buf = await vscode.workspace.fs.readFile(f);
      const text = Buffer.from(buf).toString('utf8');
      const nl = text.indexOf('\n');
      const body = nl >= 0 && text.startsWith(HEADER_PREFIX) ? text.slice(nl + 1) : text;
      const norm = normalizeEOL(body);
      this.cache.set(rel, norm);
      return norm;
    } catch {
      return undefined;
    }
  }

  async setBaseline(uri: vscode.Uri, content: string): Promise<void> {
    const rel = toRelative(uri);
    if (!rel) return;
    await this.ensureStorageDir();
    const f = this.fileFor(rel);
    if (!f) return;

    // Always store normalized baselines. This prevents the CRLF vs LF nightmare on future reads.
    const normalized = normalizeEOL(content);
    const payload = HEADER_PREFIX + rel + '\n' + normalized;

    const tmp = vscode.Uri.parse(f.toString() + '.tmp');
    await vscode.workspace.fs.writeFile(tmp, Buffer.from(payload, 'utf8'));
    try {
      await vscode.workspace.fs.rename(tmp, f, { overwrite: true });
    } catch {
      await vscode.workspace.fs.writeFile(f, Buffer.from(payload, 'utf8'));
      try { await vscode.workspace.fs.delete(tmp); } catch {}
    }
    this.cache.set(rel, normalized);
    this._onDidChange.fire(uri);
  }

  async clearBaseline(uri: vscode.Uri): Promise<void> {
    const rel = toRelative(uri);
    if (!rel) return;
    this.cache.delete(rel);
    const f = this.fileFor(rel);
    if (!f) return;
    try {
      await vscode.workspace.fs.delete(f);
    } catch {}
    this._onDidChange.fire(uri);
  }

  async clearAll(): Promise<void> {
    this.cache.clear();
    const dir = this.storageDir();
    if (!dir) return;
    try {
      const entries = await vscode.workspace.fs.readDirectory(dir);
      for (const [name] of entries) {
        await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, name));
      }
    } catch {}
    this._onDidChange.fire(undefined);
  }

  async listChangedFiles(): Promise<{ uri: vscode.Uri; rel: string; baseline: string }[]> {
    const dir = this.storageDir();
    const root = workspaceRoot();
    if (!dir || !root) return [];
    let entries: [string, vscode.FileType][] = [];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return [];
    }
    const out: { uri: vscode.Uri; rel: string; baseline: string }[] = [];
    for (const [name] of entries) {
      if (!name.endsWith('.snap')) continue;
      const f = vscode.Uri.joinPath(dir, name);
      try {
        const buf = await vscode.workspace.fs.readFile(f);
        const text = Buffer.from(buf).toString('utf8');
        const nl = text.indexOf('\n');
        if (nl < 0 || !text.startsWith(HEADER_PREFIX)) continue;
        const rel = text.slice(HEADER_PREFIX.length, nl).trim();
        const baseline = text.slice(nl + 1);
        const uri = relToUri(rel);
        if (!uri) continue;
        const normBaseline = normalizeEOL(baseline);
        this.cache.set(rel, normBaseline);
        out.push({ uri, rel, baseline: normBaseline });
      } catch {}
    }
    return out;
  }

  fireChange(uri?: vscode.Uri): void {
    this._onDidChange.fire(uri);
  }
}
