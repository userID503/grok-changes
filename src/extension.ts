import * as vscode from 'vscode';
import { SnapshotStore } from './snapshotStore';
import { ChangesTreeProvider } from './changesTreeProvider';
import { DecorationManager } from './decorations';
import { RevertCodeLensProvider } from './codeLensProvider';

import { BaselineContentProvider, BASELINE_SCHEME } from './baselineProvider';
import { registerCommands } from './commands';
import { isInsideStorage, toRelative, workspaceRoot, normalizeEOL } from './util/paths';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const store = new SnapshotStore();
  await store.ensureStorageDir();

  const tree = new ChangesTreeProvider(store);
  const treeView = vscode.window.createTreeView('grokChanges.filesView', {
    treeDataProvider: tree,
    showCollapseAll: false
  });
  context.subscriptions.push(treeView);

  async function updateBadge(): Promise<void> {
    const entries = await store.listChangedFiles();
    let count = 0;
    for (const { uri, baseline } of entries) {
      try {
        const buf = await vscode.workspace.fs.readFile(uri);
        const current = Buffer.from(buf).toString('utf8');
        if (normalizeEOL(current) !== normalizeEOL(baseline)) count++;
      } catch {}
    }
    treeView.badge = count > 0
      ? { value: count, tooltip: `${count} changed file(s)` }
      : undefined;
  }

  const decorations = new DecorationManager(store);
  context.subscriptions.push(decorations);

  const codeLens = new RevertCodeLensProvider(store);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, codeLens)
  );

  const baselineProvider = new BaselineContentProvider(store);
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(BASELINE_SCHEME, baselineProvider)
  );

  registerCommands(context, store);

  const lastKnownContent = new Map<string, string>();
  const baselineCaptured = new Set<string>();

  // ============================================================
  // GROK BUILD EDIT PROTOCOL (reliable path for Grok Build edits)
  // ============================================================
  // Grok Build should prefer these commands over raw filesystem writes
  // when it wants proper chunk / snapshot tracking.
  //
  // Benefits:
  // - Baseline is captured synchronously *before* the change
  // - Edit goes through WorkspaceEdit (proper editor path)
  // - lastKnownContent is updated immediately
  // - No reliance on flaky FileSystemWatcher for Grok Build changes
  // ============================================================

  context.subscriptions.push(
    vscode.commands.registerCommand('grokChanges.agentWriteFile', async (args: { uri: string; content: string }) => {
      if (!args || typeof args.uri !== 'string' || typeof args.content !== 'string') {
        throw new Error('grokChanges.agentWriteFile expects { uri: string, content: string }');
      }

      const uri = vscode.Uri.parse(args.uri);
      const key = uri.toString();

      if (!toRelative(uri)) {
        throw new Error('Cannot edit file outside workspace');
      }

      // 1. Capture baseline if we don't have one yet (this is the critical "before" state)
      if (!baselineCaptured.has(key) && !(await store.hasBaseline(uri))) {
        try {
          const buf = await vscode.workspace.fs.readFile(uri);
          const beforeContent = Buffer.from(buf).toString('utf8');
          await store.setBaseline(uri, beforeContent);
          lastKnownContent.set(key, beforeContent);
        } catch {
          // File does not exist yet → treat as pure addition
          await store.setBaseline(uri, '');
          lastKnownContent.set(key, '');
        }
        baselineCaptured.add(key);
      }

      // 2. Apply change through the proper VS Code edit mechanism
      const document = await vscode.workspace.openTextDocument(uri);
      const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length)
      );

      const workspaceEdit = new vscode.WorkspaceEdit();
      workspaceEdit.replace(uri, fullRange, args.content);

      const success = await vscode.workspace.applyEdit(workspaceEdit);
      if (!success) {
        throw new Error(`Failed to apply edit for ${args.uri}`);
      }

      // 3. Update tracking state immediately (so subsequent comparisons are correct)
      lastKnownContent.set(key, args.content);
      baselineCaptured.add(key);

      // 4. Refresh all UI components
      tree.refresh();
      codeLens.refresh();
      void updateBadge();

      const visibleEditor = vscode.window.visibleTextEditors.find(ed => ed.document.uri.toString() === key);
      if (visibleEditor) {
        void decorations.refreshEditor(visibleEditor);
      }

      return { success: true };
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('grokChanges.agentPrepareForEdit', async (args: { files?: string[] }) => {
      if (!args || !Array.isArray(args.files)) {
        throw new Error('grokChanges.agentPrepareForEdit expects { files: string[] }');
      }

      let prepared = 0;

      for (const filePath of args.files) {
        const uri = vscode.Uri.parse(filePath);
        const key = uri.toString();

        if (!toRelative(uri)) continue;

        if (!baselineCaptured.has(key) && !(await store.hasBaseline(uri))) {
          try {
            const buf = await vscode.workspace.fs.readFile(uri);
            const content = Buffer.from(buf).toString('utf8');
            await store.setBaseline(uri, content);
            lastKnownContent.set(key, content);
          } catch {
            await store.setBaseline(uri, '');
            lastKnownContent.set(key, '');
          }
          baselineCaptured.add(key);
          prepared++;
        }
      }

      // Refresh UI so the panel reflects any newly captured baselines
      tree.refresh();
      codeLens.refresh();
      void updateBadge();

      return { success: true, prepared };
    })
  );

  // Future: grokChanges.agentApplyEdits can be added for multi-range edits if needed.

  async function rememberContent(uri: vscode.Uri): Promise<void> {
    if (uri.scheme !== 'file') return;
    if (!toRelative(uri)) return;
    if (isInsideStorage(uri)) return;
    const key = uri.toString();
    try {
      const buf = await vscode.workspace.fs.readFile(uri);
      lastKnownContent.set(key, Buffer.from(buf).toString('utf8'));
    } catch {}
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.uri.scheme === 'file') void rememberContent(doc.uri);
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme === 'file') void rememberContent(doc.uri);
    })
  );

  const existing = await store.listChangedFiles();
  for (const e of existing) {
    baselineCaptured.add(e.uri.toString());
    // Seed lastKnownContent from existing baselines.
    // This is critical so that external Grok Build writes on files not opened in this session still produce diffs.
    if (e.baseline) {
      lastKnownContent.set(e.uri.toString(), e.baseline);
    }
  }

  async function onFileChanged(uri: vscode.Uri, document: vscode.TextDocument): Promise<void> {
    const key = uri.toString();
    const content = document.getText();
    lastKnownContent.set(key, content);

    if (!baselineCaptured.has(key)) {
      baselineCaptured.add(key);
      if (!(await store.hasBaseline(uri))) {
        await store.setBaseline(uri, content);
      }
    }
    tree.refresh();
    codeLens.refresh();
    void updateBadge();
    const editor = vscode.window.visibleTextEditors.find((ed) => ed.document === document);
    if (editor) void decorations.refreshEditor(editor);
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(async (e) => {
      const uri = e.document.uri;
      if (uri.scheme !== 'file') return;
      if (!toRelative(uri)) return;
      if (isInsideStorage(uri)) return;
      await onFileChanged(uri, e.document);
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.scheme !== 'file') return;
      if (!toRelative(doc.uri)) return;
      if (isInsideStorage(doc.uri)) return;

      const key = doc.uri.toString();
      lastKnownContent.set(key, doc.getText());

      // If this file is already tracked, make sure the UI reflects any external save.
      if (baselineCaptured.has(key)) {
        tree.refresh();
        codeLens.refresh();
        void updateBadge();
      } else {
        // Check asynchronously for files that have a baseline but weren't in the captured set yet.
        void store.hasBaseline(doc.uri).then(has => {
          if (has) {
            tree.refresh();
            codeLens.refresh();
            void updateBadge();
          }
        });
      }
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidCreateFiles(async (e) => {
      for (const uri of e.files) {
        if (uri.scheme !== 'file') continue;
        if (!toRelative(uri)) continue;
        if (isInsideStorage(uri)) continue;
        if (await store.hasBaseline(uri)) continue;
        await store.setBaseline(uri, '');
        lastKnownContent.set(uri.toString(), '');
        baselineCaptured.add(uri.toString());
      }
      tree.refresh();
      void updateBadge();
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed) void decorations.refreshEditor(ed);
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors(() => {
      void decorations.refreshAllVisible();
    })
  );

  // === Filesystem watcher to catch external writes (Grok Build via ACP fs/write_text_file, tools, etc.) ===
  // We listen to both creates and changes for maximum reliability with AI-driven edits.
  const fsWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(workspaceRoot() ?? '/', '**/*'),
    false,  // ignoreCreateEvents — we want creates too
    false,  // ignoreChangeEvents
    true    // ignoreDeleteEvents
  );

  async function handleExternalDiskChange(uri: vscode.Uri): Promise<void> {
    if (uri.scheme !== 'file') return;
    if (!toRelative(uri)) return;
    if (isInsideStorage(uri)) return;

    const key = uri.toString();

    try {
      const buf = await vscode.workspace.fs.readFile(uri);
      let currentContent = Buffer.from(buf).toString('utf8');

      // Get what we knew before this external write
      let previousContent = lastKnownContent.get(key);

      if (previousContent === undefined) {
        // Fallback: load from existing baseline on disk if we have one.
        // This greatly improves reliability for files touched by Grok Build that weren't recently open.
        previousContent = await store.getBaseline(uri) ?? '';
      }
      previousContent = normalizeEOL(previousContent);
      currentContent = normalizeEOL(currentContent);

      // Update our knowledge with the new content
      lastKnownContent.set(key, currentContent);

      if (await store.hasBaseline(uri)) {
        // Already tracking — just refresh UI so the diff appears
        tree.refresh();
        codeLens.refresh();
        void updateBadge();
        const editor = vscode.window.visibleTextEditors.find((ed) => ed.document.uri.toString() === key);
        if (editor) void decorations.refreshEditor(editor);
        return;
      }

      // No baseline (e.g. file was just Accepted).
      // Auto-recovery for Grok Build/external writes:
      // Prefer previousContent if it's a good "before" state.
      // Otherwise fall back to currentContent as the new baseline so the file
      // becomes tracked again and future changes will be visible as chunks.
      const baselineToSet = (previousContent && previousContent !== currentContent)
        ? previousContent
        : currentContent;

      await store.setBaseline(uri, baselineToSet);
      baselineCaptured.add(key);

      // Bring document into model if possible
      await vscode.workspace.openTextDocument(uri);

      tree.refresh();
      codeLens.refresh();
      void updateBadge();
    } catch {}
  }

  fsWatcher.onDidChange((uri) => {
    void handleExternalDiskChange(uri);
  });

  fsWatcher.onDidCreate((uri) => {
    // For newly created files by Grok Build/tools, treat the write as a change.
    // The create event often precedes or coincides with the first content write.
    void handleExternalDiskChange(uri);
  });

  context.subscriptions.push(fsWatcher);

  store.onDidChange(async (uri) => {
    void updateBadge();
    if (!uri) {
      // acceptAll — re-enable tracking for all files next edit
      baselineCaptured.clear();
      lastKnownContent.clear();
      return;
    }
    // If baseline was cleared (acceptFile), remove from captured so next edit
    // starts a fresh baseline from the current file state
    if (!(await store.hasBaseline(uri))) {
      const key = uri.toString();
      baselineCaptured.delete(key);
      try {
        const buf = await vscode.workspace.fs.readFile(uri);
        lastKnownContent.set(key, Buffer.from(buf).toString('utf8'));
      } catch {
        lastKnownContent.delete(key);
      }
    }
  });

  void decorations.refreshAllVisible();
  tree.refresh();
  void updateBadge();

  const root = workspaceRoot();
  if (root) console.log(`[Grok Changes] active in ${root.fsPath} (baseline-seeded lastKnownContent + external watcher v3)`);
}

export function deactivate(): void {}
