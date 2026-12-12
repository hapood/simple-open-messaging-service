import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MessageThreadComponent } from '../app/components/message-thread/friend-message.component';
import { ShowcaseRuntime } from './showcase-runtime';
import { showcaseProviders } from './showcase-providers';

@Component({
  selector: 'app-sticky-avatar-scene',
  imports: [MessageThreadComponent],
  providers: showcaseProviders,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-message-thread
      [workspaceActive]="isActive"
      [threadId]="runtime.conversation()?.threadId"
      [userMsgTrd]="runtime.conversation()"
    />
  `,
  styles: `
    :host {
      display: block;
      height: 640px;
    }
    app-message-thread {
      display: block;
      height: 100%;
    }
  `,
})
export class StickyAvatarSceneComponent {
  readonly isActive = () => true;
  readonly runtime = inject(ShowcaseRuntime);
}
