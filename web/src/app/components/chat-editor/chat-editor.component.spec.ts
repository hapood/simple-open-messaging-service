import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import type { Editor } from '@tiptap/core';
import { parseComposerSegments } from '../../../../../shared/composer-codec';
import { ALL_MENTION_ID } from '../../lib/message-entity';
import { InputDeviceService } from '../../services/input-device.service';
import { LanguageService } from '../../services/language.service';
import { AvatarPresentationService } from '../user-avatar/avatar-presentation.service';
import { ChatEditorComponent } from './chat-editor.component';

describe('ChatEditorComponent minimal schema & ComposerSegment integration', () => {
  async function createEditor() {
    const enterToSend = signal(true);
    TestBed.configureTestingModule({
      imports: [ChatEditorComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        { provide: LanguageService, useValue: { lang: signal('en') } },
        { provide: InputDeviceService, useValue: { enterToSend } },
        {
          provide: AvatarPresentationService,
          useValue: { resolve: vi.fn(), initialView: vi.fn() },
        },
      ],
    });
    const fixture = TestBed.createComponent(ChatEditorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    const editor = (component as unknown as { editor: Editor }).editor;
    expect(editor).toBeDefined();
    return { fixture, component, editor, enterToSend };
  }

  it('strips unsupported rich marks on paste while keeping plain text, line breaks, and paint-only safe links', async () => {
    const { component, editor } = await createEditor();

    expect(
      editor.view.pasteHTML(
        '<p style="color:red" onclick="void 0">' +
          '<strong>Bold</strong> <em>italic</em> <code>code</code> ' +
          '<a href="javascript:void(0)">bad</a> ' +
          '<a href="https://example.test/path">safe</a>' +
          '<img src="data:image/png;base64," onerror="void 0">' +
          '<script>void 0</script></p><p>Next</p>',
      ),
    ).toBe(true);

    expect(component.getCanonicalText()).toBe(
      'Bold italic code bad safe\nNext',
    );
    expect(component.isEmpty()).toBe(false);
    expect(
      editor.view.dom.querySelector(
        'strong, em, code, h1, h2, script, img, [style], [onclick], [onerror]',
      ),
    ).toBeNull();
    const links = editor.view.dom.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe('https://example.test/path');
  });

  it('keeps pasted literal mention syntax as plain text rather than promoting it into an entity', async () => {
    const { component, editor } = await createEditor();

    editor.view.pasteHTML(
      '<p>[@<strong>Alice</strong>](somfp://user/12/alice)</p>',
    );

    expect(component.getText()).toBe('[@Alice](somfp://user/12/alice)');
    expect(component.getCanonicalText()).toBe(
      '\\[@Alice](somfp://user/12/alice)',
    );
    expect(editor.view.dom.querySelector('[data-type="mention"]')).toBeNull();
  });

  it('round-trips atomic user and audience mentions through setSegments and getSegments', async () => {
    const { component, editor } = await createEditor();
    const stored =
      'Hello [@Alice](somfp://user/12/alice)\n' +
      '[@Everyone](somfp://audience/all)';
    const segments = parseComposerSegments(stored);

    component.setSegments(segments);

    expect(editor.schema.nodes['mention']!.isAtom).toBe(true);
    expect(component.isEmpty()).toBe(false);
    expect(component.getText()).toBe('Hello @Alice\n@Everyone');
    expect(component.getSegments()).toEqual(segments);
    expect(component.getCanonicalText()).toBe(stored);
    const chips = editor.view.dom.querySelectorAll('.cb-mention');
    expect(chips).toHaveLength(2);
    expect(chips[0]!.getAttribute('contenteditable')).toBe('false');
    expect(chips[0]!.getAttribute('data-id')).toBe('12/alice');
    expect(chips[1]!.getAttribute('data-id')).toBe(ALL_MENTION_ID);

    component.clear();
    expect(component.isEmpty()).toBe(true);
    expect(component.getSegments()).toEqual([]);
  });

  it('undoes and redoes edits without losing mention identity', async () => {
    const { component, editor } = await createEditor();
    editor.view.pasteHTML(
      '<p>Hello <span data-type="mention" data-id="12/alice" ' +
        'data-label="Alice">@Alice</span><br><strong>again</strong></p>',
    );
    const stored = 'Hello [@Alice](somfp://user/12/alice)\nagain';
    expect(component.getCanonicalText()).toBe(stored);

    expect(editor.commands.undo()).toBe(true);
    expect(component.isEmpty()).toBe(true);
    expect(component.getCanonicalText()).toBe('');

    expect(editor.commands.redo()).toBe(true);
    expect(component.isEmpty()).toBe(false);
    expect(component.getCanonicalText()).toBe(stored);
    expect(
      editor.view.dom.querySelector('.cb-mention')?.getAttribute('data-id'),
    ).toBe('12/alice');
  });

  it('routes clipboard files to the attachment output without inserting accompanying HTML', async () => {
    const { component, editor } = await createEditor();
    component.insertText('Draft', false);
    const attachmentPaste = vi.fn();
    component.attachmentPaste.subscribe(attachmentPaste);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File(['image'], 'image.png', { type: 'image/png' }),
    );
    clipboardData.setData('text/html', '<p>Clipboard text</p>');
    const event = new ClipboardEvent('paste', { clipboardData });

    expect(editor.view.pasteHTML('<p>Clipboard text</p>', event)).toBe(true);

    expect(attachmentPaste).toHaveBeenCalledExactlyOnceWith(event);
    expect(component.getCanonicalText()).toBe('Draft');
  });

  it('sends on desktop Enter, confirms open mention rows before sending, and inserts hard breaks for Shift+Enter and touch Enter', async () => {
    const { fixture, component, editor, enterToSend } = await createEditor();
    const send = vi.fn();
    component.send.subscribe(send);
    const pressEnter = (shiftKey = false) =>
      editor.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );

    pressEnter();
    expect(send).not.toHaveBeenCalled();

    component.insertText('Draft', false);
    pressEnter();
    expect(send).toHaveBeenCalledTimes(1);

    const picked = vi.fn();
    component.mentions.start({
      items: [{ id: '12/alice', label: 'Alice' }],
      command: picked,
    });
    fixture.detectChanges();
    pressEnter();
    expect(picked).toHaveBeenCalledExactlyOnceWith({
      id: '12/alice',
      label: 'Alice',
    });
    expect(send).toHaveBeenCalledTimes(1);
    component.mentions.close();

    pressEnter(true);
    expect(component.getCanonicalText()).toBe('Draft\n');
    enterToSend.set(false);
    pressEnter();
    expect(component.getCanonicalText()).toBe('Draft\n\n');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
