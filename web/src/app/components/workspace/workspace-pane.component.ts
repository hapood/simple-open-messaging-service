import { afterRenderEffect, ChangeDetectionStrategy, Component, effect, ElementRef, inject, untracked, viewChild, ViewContainerRef } from '@angular/core';
import { ChatInputComponent } from '../../lib/chat-input/chat-input.component';
import { KbdOffsetDirective } from '../../directives/kbd-offset.directive';
import { ComposerActivation } from '../message-thread/composer-activation';
import { providePaneComposer } from '../../services/composer/composer-adapter.provider';

/** A pane stays mounted with its chat, editor and draft when its column changes. */
@Component({
  selector: 'app-workspace-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [ComposerActivation, providePaneComposer()],
  imports: [ChatInputComponent, KbdOffsetDirective],
  template: `
    <ng-container #content />
    <div #safeArea class="safe-area" aria-hidden="true"></div>
    @if (!composer.isNative) {
      @let ctx = composer.context();
      <app-chat-input appKbdOffset
        [class.away]="!composer.visible()"
        [attr.aria-hidden]="!composer.visible()"
        [attr.inert]="composer.interactive() ? null : ''"
        [mentionsEnabled]="ctx?.mentionsEnabled ?? false"
        [memberSearch]="ctx?.memberSearch"
        [dialogs]="ctx?.dialogs"
        [lifecycle]="ctx?.lifecycle"
        [active]="composer.interactive"
        [enabled]="ctx?.enabled ?? false"
        [threadId]="ctx?.binding?.threadId"
        [contextId]="ctx?.contextId"
        [quoteView]="composer.quoteView()"
        [linkView]="composer.linkView()"
        (detectedLinkChange)="composer.onDetectedLinkChange($event.contextId, $event.url)"
        (requestSend)="composer.onRequestSend($event.contextId, $event.segments)"
        (requestOpenLinkCard)="composer.onRequestOpenLinkCard($event.contextId, $event.segments)"
        (requestClearQuote)="composer.onRequestClearQuote($event.contextId)"
        (requestActivateQuote)="composer.onRequestActivateQuote($event.contextId)"
        (mediaIntent)="composer.onMediaIntent($event.contextId, $event.intent)" />
    }
  `,
  styles: [`
    :host { position:absolute; inset-block:0; width:100%; overflow:hidden; visibility:hidden; isolation:isolate; }
    app-chat-input { position:absolute; inset-inline:0; bottom:0; z-index:4; --kbd-lift-effective:max(0px, var(--kbd-lift, 0px) - var(--soms-safe-bottom, 0px)); }
    .safe-area { position:absolute; visibility:hidden; width:0; height:var(--soms-safe-bottom, 0px); }
    app-chat-input.away { visibility:hidden; pointer-events:none; }
  `],
})
export class WorkspacePaneComponent {
  readonly content = viewChild.required('content', { read: ViewContainerRef });
  readonly element = inject(ElementRef<HTMLElement>).nativeElement;
  readonly composer = inject(ComposerActivation);
  private readonly editor = viewChild(ChatInputComponent);
  private readonly safeArea = viewChild<ElementRef<HTMLElement>>('safeArea');

  constructor() {
    effect(onCleanup => {
      const editor = this.editor();
      const area = this.safeArea()?.nativeElement;
      if (area) onCleanup(untracked(() => this.composer.mount(area, editor)));
    });
    afterRenderEffect(() => {
      const id = this.editor()?.contextId();
      if (id) untracked(() => this.composer.measureWeb(id));
    });
  }

  place(index: number, edges: readonly number[]): void {
    const el = this.element;
    const slot = Math.max(0, index);
    el.style.width = `${edges[slot + 1] - edges[slot]}%`;
    el.style.left = `${edges[slot]}%`;
    el.style.visibility = index < 0 ? 'hidden' : 'inherit';
    el.style.zIndex = index < 0 ? '0' : '1';
    el.style.boxShadow = index > 0 ? 'inset 1px 0 #8885' : '';
    el.inert = index < 0;
  }
}
