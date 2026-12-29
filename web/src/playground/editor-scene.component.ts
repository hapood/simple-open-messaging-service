import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
  viewChild,
} from '@angular/core';
import { parseComposerSegments } from '../../../shared/composer-codec';
import {
  ChatEditorComponent,
  type ChatMember,
} from '../app/components/chat-editor/chat-editor.component';
import { ALL_MENTION_ID } from '../app/lib/message-entity';

const members: readonly ChatMember[] = [
  { id: ALL_MENTION_ID, label: 'Everyone' },
  { id: '0/alex', label: 'Alex' },
  { id: '0/sam', label: 'Sam' },
];

@Component({
  selector: 'app-editor-scene',
  imports: [ChatEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button (click)="insertSample('@')">Open mention suggestions</button>
      <button (click)="enabled.set(!enabled())">
        {{
          enabled()
            ? 'Disable mentions (direct chat)'
            : 'Enable mentions (group chat)'
        }}
      </button>
      <button (click)="loadCanonicalSample()">Load mention + multiline sample</button>
      <button (click)="clear()">Clear editor</button>
    </div>
    <p>
      Type @, filter by name, then select with the keyboard or pointer.
      Backspace deletes a whole mention chip. Enter emits an action only; no
      message is sent.
    </p>
    <div class="editor-preview">
      <app-chat-editor
        [memberSearch]="search"
        [mentionsEnabled]="enabled()"
        placeholder="Write a local sample…"
        (send)="onSend()"
      />
    </div>
    <output aria-live="polite">Submit actions: {{ sent() }}</output>
    <details>
      <summary>Canonical SOMFP output</summary>
      <pre>{{ canonicalPreview() }}</pre>
    </details>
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
  readonly sent = signal(0);
  readonly canonicalPreview = computed(() => {
    this.editor().editRevision();
    return this.editor().getCanonicalText();
  });
  readonly search = async (query: string) =>
    members.filter((member) =>
      member.label.toLowerCase().includes(query.toLowerCase()),
    );

  insertSample(text: string): void {
    this.editor().insertText(text);
  }

  loadCanonicalSample(): void {
    this.editor().setSegments(
      parseComposerSegments(
        'Hello [@Alex](somfp://user/0/alex)\nCheck https://example.test/docs',
      ),
    );
  }

  onSend(): void {
    this.sent.update((value) => value + 1);
  }

  clear(): void {
    this.editor().clear();
    this.sent.set(0);
  }
}
