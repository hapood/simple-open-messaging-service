import {
  ChangeDetectionStrategy,
  Component,
  signal,
  viewChild,
} from '@angular/core';
import {
  ChatEditorComponent,
  type ChatMember,
} from '../app/components/chat-editor/chat-editor.component';
import { ALL_MENTION_ID } from '../app/lib/message-entity';

const members: readonly ChatMember[] = [
  { id: ALL_MENTION_ID, label: 'Everyone' },
  { id: 'alex@example.test', label: 'Alex' },
  { id: 'sam@example.test', label: 'Sam' },
];

@Component({
  selector: 'app-editor-scene',
  imports: [ChatEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button (click)="editor().insertText('@')">Open mention suggestions</button>
      <button (click)="enabled.set(!enabled())">{{ enabled() ? 'Disable mentions (direct chat)' : 'Enable mentions (group chat)' }}</button>
      <button (click)="editor().setHtml('<p><strong>Bold</strong> and <em>italic</em>, with <code>inline code</code>.</p>')">Formatting sample</button>
      <button (click)="clear()">Clear editor</button>
    </div>
    <p>Type @, filter by name, then select with the keyboard or pointer. Backspace deletes a whole mention chip. Enter emits an action only; no message is sent.</p>
    <div class="editor-preview">
      <app-chat-editor [memberSearch]="search" [mentionsEnabled]="enabled()" placeholder="Write a local sample…" (html)="html.set($event)" (send)="sent.update(increment)" />
    </div>
    <output aria-live="polite">Submit actions: {{ sent() }}</output>
    <details><summary>Serialized editor output</summary><pre>{{ html() }}</pre></details>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    button {
      font: inherit;
      line-height: 20px;
      padding: 8px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      cursor: pointer;
    }
    p,
    output,
    summary {
      line-height: 20px;
    }
    p {
      color: var(--app-text-muted);
    }
    .editor-preview {
      padding: 16px;
      min-height: 100px;
      border: 1px solid var(--app-border);
      border-radius: 12px;
      background: var(--app-surface);
    }
    output {
      display: block;
      margin: 12px 0;
    }
    pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      line-height: 20px;
    }
  `,
})
export class EditorSceneComponent {
  readonly editor = viewChild.required(ChatEditorComponent);
  readonly enabled = signal(true);
  readonly html = signal('');
  readonly sent = signal(0);
  readonly increment = (value: number) => value + 1;
  readonly search = async (query: string) =>
    members.filter((member) =>
      member.label.toLowerCase().includes(query.toLowerCase()),
    );
  clear() {
    this.editor().clear();
    this.html.set('');
    this.sent.set(0);
  }
}
