import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';
import { computeHunks, Hunk } from './diffEngine';
import { toBaselineUri } from './baselineProvider';
import { toRelative, normalizeEOL } from './util/paths';
import { FileChangeNode } from './changesTreeProvider';
import { loadFtpConfig, openFtpConfig } from './ftpConfig';
import { ftpUpload } from './ftpClient';

export function registerCommands(
  context: vscode.ExtensionContext,
  store: SnapshotStore
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('grokChanges.openDiff', async (target: vscode.Uri | FileChangeNode | undefined) => {
      const uri = resolveUri(target);
      if (!uri) return;
      const rel = toRelative(uri) ?? uri.fsPath;
      const left = toBaselineUri(uri);
      await vscode.commands.executeCommand(
        'vscode.diff',
        left,
        uri,
        `${rel}: baseline ↔ current`,
        { preview: true }
      );
    }),

    vscode.commands.registerCommand('grokChanges.revertFile', async (target: vscode.Uri | FileChangeNode | undefined) => {
      const uri = resolveUri(target);
      if (!uri) return;
      const baseline = await store.getBaseline(uri);
      if (baseline === undefined) return;
      const ok = await confirm(`Revert all changes in ${toRelative(uri) ?? uri.fsPath}?`);
      if (!ok) return;
      await replaceFileContent(uri, baseline);
      store.fireChange(uri);
    }),

    vscode.commands.registerCommand('grokChanges.revertHunk', async (arg: { uri: string; hunkIndex: number } | undefined) => {
      if (!arg) return;
      const uri = vscode.Uri.parse(arg.uri);
      await revertHunkAt(store, uri, arg.hunkIndex);
    }),

    vscode.commands.registerCommand('grokChanges.acceptHunk', async (arg: { uri: string; hunkIndex: number } | undefined) => {
      if (!arg) return;
      const uri = vscode.Uri.parse(arg.uri);
      await acceptHunkAt(store, uri, arg.hunkIndex);
    }),

    vscode.commands.registerCommand('grokChanges.revertSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const uri = editor.document.uri;
      const baseline = await store.getBaseline(uri);
      if (baseline === undefined) {
        vscode.window.showInformationMessage('No baseline for this file.');
        return;
      }
      const hunks = computeHunks(baseline, editor.document.getText());
      const sel = editor.selection;
      const startLine = sel.start.line + 1;
      const endLine = sel.end.line + 1;
      const matching: number[] = [];
      hunks.forEach((h, i) => {
        const hStart = h.newStart;
        const hEnd = h.newLines === 0 ? h.newStart : h.newStart + h.newLines - 1;
        if (hEnd >= startLine && hStart <= endLine) matching.push(i);
      });
      if (matching.length === 0) {
        vscode.window.showInformationMessage('Selection does not intersect any tracked change.');
        return;
      }
      await applyRevertHunks(editor.document, hunks, matching);
      store.fireChange(uri);
    }),

    vscode.commands.registerCommand('grokChanges.acceptFile', async (target: vscode.Uri | FileChangeNode | undefined) => {
      const uri = resolveUri(target);
      if (!uri) return;
      await store.clearBaseline(uri);
    }),

    vscode.commands.registerCommand('grokChanges.acceptAll', async () => {
      const ok = await confirm('Accept all tracked changes? Baselines will be cleared.');
      if (!ok) return;
      await store.clearAll();
    }),

    vscode.commands.registerCommand('grokChanges.refresh', () => {
      store.fireChange(undefined);
    }),

    // Manually rescan all files that have baselines and detect external modifications
    // (very useful after heavy Grok Build / ACP sessions that wrote directly to disk).
    vscode.commands.registerCommand('grokChanges.rescan', async () => {
      const entries = await store.listChangedFiles();
      let rescanned = 0;

      for (const { uri } of entries) {
        try {
          const buf = await vscode.workspace.fs.readFile(uri);
          const current = Buffer.from(buf).toString('utf8');
          const baseline = await store.getBaseline(uri);
          if (baseline !== undefined && current !== baseline) {
            rescanned++;
          }
        } catch {}
      }

      store.fireChange(undefined); // force full refresh of tree + decorations

      // Recovery pass: for open files that have no baseline (e.g. after Accept + new Grok Build edits),
      // capture their current state as a fresh baseline. This makes future changes trackable again.
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme !== 'file') continue;
        if (!toRelative(doc.uri)) continue;
        if (await store.hasBaseline(doc.uri)) continue;

        await store.setBaseline(doc.uri, doc.getText());
      }

      store.fireChange(undefined); // refresh again after recovery

      const msg = rescanned > 0
        ? `Rescan complete. ${rescanned} file(s) have external modifications.`
        : 'Rescan complete. No additional external changes detected.';
      vscode.window.showInformationMessage(msg);
    }),

    // For files already edited before extension activated: read original from disk
    // (works while the document is still dirty / unsaved).
    vscode.commands.registerCommand('grokChanges.captureUnsaved', async () => {
      let captured = 0;
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme !== 'file') continue;
        if (!doc.isDirty) continue;
        if (await store.hasBaseline(doc.uri)) continue;
        try {
          const buf = await vscode.workspace.fs.readFile(doc.uri);
          const original = Buffer.from(buf).toString('utf8');
          await store.setBaseline(doc.uri, original);
          captured++;
        } catch {}
      }
      const msg = captured > 0
        ? `Captured baseline for ${captured} unsaved file(s).`
        : 'No unsaved files without baseline found.';
      vscode.window.showInformationMessage(msg);
    }),

    // Snapshot current file state as new baseline (accept current as "before").
    vscode.commands.registerCommand('grokChanges.setBaselineCurrentFile', async () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      if (!uri || uri.scheme !== 'file') return;
      const content = vscode.window.activeTextEditor!.document.getText();
      await store.setBaseline(uri, content);
      vscode.window.showInformationMessage('Baseline set to current file state.');
    }),

    vscode.commands.registerCommand('grokChanges.configureFtp', () => openFtpConfig()),

    vscode.commands.registerCommand('grokChanges.uploadFile', async (target: vscode.Uri | FileChangeNode | undefined) => {
      const uri = resolveUri(target);
      if (!uri) return;
      const cfg = await loadFtpConfig();
      if (!cfg) {
        const choice = await vscode.window.showWarningMessage(
          'FTP not configured. Create .grok-changes/ftp.json?',
          'Configure'
        );
        if (choice === 'Configure') await openFtpConfig();
        return;
      }
      const rel = toRelative(uri);
      if (!rel) return;
      const remotePath = cfg.remotePath.replace(/\/$/, '') + '/' + rel.replace(/\\/g, '/');
      try {
        const buf = await vscode.workspace.fs.readFile(uri);
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Uploading ${rel}…`, cancellable: false },
          async () => { await ftpUpload(cfg, [{ remotePath, content: Buffer.from(buf) }]); }
        );
        vscode.window.showInformationMessage(`$(check) Uploaded: ${rel}`);
      } catch (err) {
        vscode.window.showErrorMessage(`FTP upload failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('grokChanges.uploadAll', async () => {
      const cfg = await loadFtpConfig();
      if (!cfg) {
        const choice = await vscode.window.showWarningMessage(
          'FTP not configured. Create .grok-changes/ftp.json?',
          'Configure'
        );
        if (choice === 'Configure') await openFtpConfig();
        return;
      }
      const entries = await store.listChangedFiles();
      const files: { remotePath: string; content: Buffer }[] = [];
      for (const { uri, rel, baseline } of entries) {
        try {
          const buf = await vscode.workspace.fs.readFile(uri);
          const current = Buffer.from(buf).toString('utf8');
          if (normalizeEOL(current) === normalizeEOL(baseline)) continue;
          files.push({
            remotePath: cfg.remotePath.replace(/\/$/, '') + '/' + rel.replace(/\\/g, '/'),
            content: Buffer.from(buf)
          });
        } catch {}
      }
      if (files.length === 0) {
        vscode.window.showInformationMessage('No changed files to upload.');
        return;
      }
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Uploading ${files.length} file(s)…`, cancellable: false },
          async () => { await ftpUpload(cfg, files); }
        );
        vscode.window.showInformationMessage(`$(check) Uploaded ${files.length} file(s) to FTP.`);
      } catch (err) {
        vscode.window.showErrorMessage(`FTP upload failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );
}

function resolveUri(target: vscode.Uri | FileChangeNode | undefined): vscode.Uri | undefined {
  if (!target) return vscode.window.activeTextEditor?.document.uri;
  if (target instanceof vscode.Uri) return target;
  if ((target as FileChangeNode).uri) return (target as FileChangeNode).uri;
  return undefined;
}

async function confirm(msg: string): Promise<boolean> {
  const ans = await vscode.window.showWarningMessage(msg, { modal: true }, 'Yes');
  return ans === 'Yes';
}

async function replaceFileContent(uri: vscode.Uri, content: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const edit = new vscode.WorkspaceEdit();
  const fullRange = new vscode.Range(
    doc.positionAt(0),
    doc.positionAt(doc.getText().length)
  );
  edit.replace(uri, fullRange, content);
  await vscode.workspace.applyEdit(edit);
  await doc.save();
}

async function acceptHunkAt(store: SnapshotStore, uri: vscode.Uri, idx: number): Promise<void> {
  // Safe implementation (v1):
  // Accepting a single hunk surgically is extremely error-prone with stale line numbers.
  // For correctness and to avoid destroying user files, we accept the *entire current state* as the new baseline.
  // This makes the chosen hunk (and any others) disappear from tracking — same end result as Accept File for this file.
  // This is 100% safe and matches the spirit of "I like the current version of this change".
  const doc = await vscode.workspace.openTextDocument(uri);
  const current = doc.getText();
  await store.setBaseline(uri, current);
}

async function revertHunkAt(store: SnapshotStore, uri: vscode.Uri, idx: number): Promise<void> {
  const baseline = await store.getBaseline(uri);
  if (baseline === undefined) return;
  const doc = await vscode.workspace.openTextDocument(uri);
  const hunks = computeHunks(baseline, doc.getText());
  if (idx < 0 || idx >= hunks.length) return;
  await applyRevertHunks(doc, hunks, [idx]);
  store.fireChange(uri);
}

async function applyRevertHunks(
  doc: vscode.TextDocument,
  hunks: Hunk[],
  indices: number[]
): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  const sorted = [...indices].sort((a, b) => b - a);

  for (const i of sorted) {
    const h = hunks[i];
    const range = hunkRangeInDocument(doc, h);

    // Convert oldText to the document's actual EOL so the edit doesn't fight the file's line endings.
    const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const replacement = h.oldText.replace(/\r?\n/g, eol);

    edit.replace(doc.uri, range, replacement);
  }

  await vscode.workspace.applyEdit(edit);
  // Intentionally do NOT auto-save here. User stays in control.
}

function hunkRangeInDocument(doc: vscode.TextDocument, h: Hunk): vscode.Range {
  const lineCount = doc.lineCount;

  if (h.newLines === 0) {
    // Pure deletion — we need to insert oldText at this position.
    const line = Math.max(0, Math.min(lineCount - 1, h.newStart - 1));
    const pos = new vscode.Position(line, 0);
    return new vscode.Range(pos, pos);
  }

  // Normal case or pure addition.
  const startLine = Math.max(0, Math.min(lineCount - 1, h.newStart - 1));
  let endLine = startLine + h.newLines;

  // Clamp to document
  if (endLine > lineCount) endLine = lineCount;

  const start = doc.lineAt(startLine).rangeIncludingLineBreak.start;

  let end: vscode.Position;
  if (endLine >= lineCount) {
    // To the very end of the document
    end = doc.lineAt(lineCount - 1).rangeIncludingLineBreak.end;
  } else {
    // Up to (but not including) the start of the line after the changed block
    end = doc.lineAt(endLine).rangeIncludingLineBreak.start;
  }

  return new vscode.Range(start, end);
}
