# Changelog

All notable changes to **Grok Changes** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-01-06

### Added — Initial Release

**Core change tracking (Git-less)**
- Automatic baseline capture on first edit to any file
- Real-time "Changed Files" tree view in Activity Bar with `+added / -removed` counters
- Native diff view (baseline ↔ current) for any tracked file
- Gutter decorations: green (added), yellow (modified), red (deleted) lines
- CodeLens "↩ Revert this chunk" above every changed hunk
- Editor context menu: "Grok: Revert This Chunk"
- Per-file and global "Accept" commands (clear baseline)

**Powerful revert capabilities**
- Revert entire file to baseline
- Revert individual hunks/chunks
- Revert current selection

**Grok Build workflow support**
- `grokChanges.agentWriteFile` command — the recommended way for Grok Build to edit files with reliable tracking
- `grokChanges.agentPrepareForEdit` — ensures baselines exist before raw edits
- "Rescan for External Changes" command — recovers tracking after heavy Grok Build sessions
- Works reliably with Grok Build, Windsurf, Claude Code, Cursor, etc.

**FTP integration**
- Upload individual changed files or all at once
- Per-workspace FTP configuration (`.grok-changes/ftp.json`)
- Secure credential storage

**Other features**
- "Capture Unsaved Files as Baseline"
- "Set Baseline = Current File State"
- Full support for external file writes (Grok Build, other extensions, terminal, etc.)
- Automatic cleanup of stale baselines
- Works in any workspace — no Git required

### Notes
- Baselines are stored in `<workspace>/.grok-changes/` (automatically gitignored)
- This release focuses on rock-solid change tracking for Grok Build-assisted development
