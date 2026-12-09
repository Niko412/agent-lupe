// One editor tab per session (`agentLupe.openSession`): opening a session that already has a tab brings that tab to
// the front. Each tab is served under the same strict CSP as the sidebar and gets the session's whole DetailView on
// every hub change (and every few seconds while visible, so ages move); the page only ever asks for that view.

import * as vscode from 'vscode';
import { keepLastDetail } from '../core/viewModel.ts';
import type { DetailView } from '../core/viewModel.ts';
import { validateDetailMessage } from '../core/webviewMessages.ts';
import type { SessionHub } from './hub.ts';
import { newNonce, webviewHtml } from './webviewHtml.ts';

export const DETAIL_VIEW_TYPE = 'agentLupe.detail';
const TICK_MS = 3000;

const titleOf = (v: DetailView): string => `${v.folder} · ${v.host}`;

export class DetailPanels implements vscode.Disposable {
  private readonly extensionUri: vscode.Uri;
  private readonly hub: SessionHub;
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  constructor(extensionUri: vscode.Uri, hub: SessionHub) {
    this.extensionUri = extensionUri;
    this.hub = hub;
  }

  /** Opens the session's tab, or focuses it if it is open. False when the hub knows no such session. */
  open(key: string): boolean {
    const existing = this.panels.get(key);
    if (existing !== undefined) {
      existing.reveal();
      return true;
    }
    const first = this.hub.detail(key);
    if (first === undefined) return false;

    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const scripts = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
    const panel = vscode.window.createWebviewPanel(DETAIL_VIEW_TYPE, titleOf(first), vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [media, scripts],
    });
    this.panels.set(key, panel);
    const webview = panel.webview;
    webview.html = webviewHtml({
      cspSource: webview.cspSource,
      nonce: newNonce(),
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(scripts, 'detail.js')).toString(),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(media, 'detail.css')).toString(),
      title: titleOf(first),
    });

    // A session the hub no longer reports (its machine disconnected) keeps the last view it had, posted again
    // whenever the page is rebuilt (a hidden tab's page is discarded).
    const current = keepLastDetail();
    current(first);
    let ready = false;
    const push = (): void => {
      if (!ready || !panel.visible) return;
      const view = current(this.hub.detail(key));
      if (view === undefined) return;
      const title = titleOf(view);
      if (panel.title !== title) panel.title = title;
      void webview.postMessage({ type: 'view', view });
    };
    const timer = setInterval(push, TICK_MS);
    const subs = [
      this.hub.onDidChange(push),
      panel.onDidChangeViewState(push),
      webview.onDidReceiveMessage((raw: unknown) => {
        if (validateDetailMessage(raw) === null) return;
        ready = true;
        push();
      }),
    ];
    panel.onDidDispose(() => {
      clearInterval(timer);
      for (const s of subs) s.dispose();
      if (this.panels.get(key) === panel) this.panels.delete(key);
    });
    return true;
  }

  dispose(): void {
    for (const p of [...this.panels.values()]) p.dispose();
    this.panels.clear();
  }
}
