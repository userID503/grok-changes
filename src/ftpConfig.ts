import * as vscode from 'vscode';
import { FtpConfig } from './ftpClient';
import { workspaceRoot } from './util/paths';

const CONFIG_FILENAME = 'ftp.json';

const TEMPLATE: FtpConfig = {
  host: 'ftp.example.com',
  port: 21,
  user: 'username',
  password: 'password',
  remotePath: '/public_html'
};

function configUri(): vscode.Uri | undefined {
  const root = workspaceRoot();
  if (!root) return undefined;
  return vscode.Uri.joinPath(root, '.grok-changes', CONFIG_FILENAME);
}

export async function loadFtpConfig(): Promise<FtpConfig | undefined> {
  const uri = configUri();
  if (!uri) return undefined;
  try {
    const buf = await vscode.workspace.fs.readFile(uri);
    return JSON.parse(Buffer.from(buf).toString('utf8')) as FtpConfig;
  } catch {
    return undefined;
  }
}

export async function openFtpConfig(): Promise<void> {
  const uri = configUri();
  if (!uri) {
    vscode.window.showWarningMessage('No workspace folder open.');
    return;
  }
  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    await vscode.workspace.fs.writeFile(
      uri,
      Buffer.from(JSON.stringify(TEMPLATE, null, 2) + '\n', 'utf8')
    );
  }
  await vscode.window.showTextDocument(uri);
}
