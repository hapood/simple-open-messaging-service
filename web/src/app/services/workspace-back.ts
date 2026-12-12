import { Directive, Injectable, effect, inject, input } from '@angular/core';
import type { WorkspacePanel } from './workspace-pool';

export interface BackHandler { handleBack(): boolean; }

/** Instance-keyed bindings, scoped to one workspace, never a global active-owner search. */
@Injectable()
export class WorkspaceBackScope {
  private readonly handlers = new Map<WorkspacePanel, { handler: BackHandler }>();

  register(panel: WorkspacePanel, handler: BackHandler): () => void {
    const registration = { handler };
    this.handlers.set(panel, registration);
    return () => {
      if (this.handlers.get(panel) === registration) this.handlers.delete(panel);
    };
  }

  handleBack(panel: WorkspacePanel): boolean {
    return this.handlers.get(panel)?.handler.handleBack() ?? false;
  }
}

@Directive({ selector: '[workspacePanel]' })
export class WorkspacePanelBinding {
  readonly workspacePanel = input.required<WorkspacePanel>();
  readonly panelBackHandler = input.required<BackHandler>();
  private readonly scope = inject(WorkspaceBackScope);

  constructor() {
    effect(onCleanup => {
      onCleanup(this.scope.register(this.workspacePanel(), this.panelBackHandler()));
    });
  }
}
