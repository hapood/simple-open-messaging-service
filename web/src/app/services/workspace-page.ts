import type { ForwardWireBundle } from '../components/forward-detail/forward-bundle.model';

export interface ChatWorkspacePage {
  readonly kind: 'chat';
  readonly threadId: number;
}

export interface ForwardWorkspacePage {
  readonly kind: 'forward';
  readonly rootBundleId: string;
  readonly bundleId: string;
  /** The message granting access to the root, never a child-local message. */
  readonly accessContext: { readonly threadId: number; readonly seq: number };
  /** Nested pages reuse the authorized root closure, not a child endpoint. */
  readonly closure?: ForwardWireBundle;
}

export type WorkspacePage = ChatWorkspacePage | ForwardWorkspacePage;
export type WorkspacePageKey = string & { readonly workspacePageKey: unique symbol };

export function workspacePageKey(page: WorkspacePage): WorkspacePageKey {
  return JSON.stringify(page.kind === 'chat'
    ? ['chat', page.threadId]
    : ['forward', page.bundleId]) as WorkspacePageKey;
}
