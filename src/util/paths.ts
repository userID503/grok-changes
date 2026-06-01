import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';

export function workspaceRoot(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

export function toRelative(uri: vscode.Uri): string | undefined {
  const root = workspaceRoot();
  if (!root) return undefined;
  if (uri.scheme !== 'file') return undefined;
  const rel = path.relative(root.fsPath, uri.fsPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

export function hashPath(rel: string): string {
  return crypto.createHash('sha1').update(rel).digest('hex');
}

export function isInsideStorage(uri: vscode.Uri): boolean {
  const rel = toRelative(uri);
  return !!rel && (rel === '.grok-changes' || rel.startsWith('.grok-changes/'));
}

export function relToUri(rel: string): vscode.Uri | undefined {
  const root = workspaceRoot();
  if (!root) return undefined;
  // Use path.join for correct Windows separators, then Uri.file for robustness
  return vscode.Uri.file(path.join(root.fsPath, rel));
}

export function normalizeEOL(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
