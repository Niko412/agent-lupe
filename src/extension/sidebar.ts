// The sidebar's WebviewViewProvider: serves the page under a strict CSP, posts the whole view on every hub change
// (and every few seconds while visible, so ages move), and turns validated messages into the extension's commands.

import * as vscode from 'vscode';
import { sidebarCommand, validateSidebarMessage } from '../core/webviewMessages.ts';
import type { SessionHub } from './hub.ts';
import { newNonce, webviewHtml } from './webviewHtml.ts';

export const SIDEBAR_VIEW_ID = 'agentLupe.sidebar';
const TICK_MS = 3000;

export class SidebarProvider implements vscode.WebviewViewProvider {
  private readonly extensionUri: vscode.Uri;
  private readonly hub: SessionHub;
  private readonly onResolve: () => void;

  /** onResolve runs each time the view is resolved, before it is drawn (it starts everything, R38). */
  constructor(extensionUri: vscode.Uri, hub: SessionHub, onResolve: () => void = () => undefined) {
    this.extensionUri = extensionUri;
    this.hub = hub;
    this.onResolve = onResolve;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.onResolve();
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const scripts = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
    const webview = view.webview;
    webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media, scripts] };
    webview.html = webviewHtml({
      cspSource: webview.cspSource,
      nonce: newNonce(),
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(scripts, 'sidebar.js')).toString(),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'sidebar.css')).toString(),
      title: 'Agent Lupe',
    });

    let ready = false;
    const push = (): void => {
      if (ready && view.visible) void webview.postMessage({ type: 'view', view: this.hub.sidebar() });
    };
    const timer = setInterval(push, TICK_MS);
    const subs = [
      this.hub.onDidChange(push),
      view.onDidChangeVisibility(push),
      webview.onDidReceiveMessage((raw: unknown) => {
        const m = validateSidebarMessage(raw);
        if (m === null) return;
        if (m.type === 'ready') {
          ready = true;
          push();
          return;
        }
        const [command, arg] = sidebarCommand(m);
        void vscode.commands.executeCommand(command, arg);
      }),
    ];
    view.onDidDispose(() => {
      clearInterval(timer);
      for (const s of subs) s.dispose();
    });
  }
}
