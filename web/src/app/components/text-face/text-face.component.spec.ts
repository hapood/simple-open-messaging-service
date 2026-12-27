import { TestBed } from '@angular/core/testing';
import { TextFaceComponent } from './text-face.component';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { Component, input } from '@angular/core';
import { OutboxIndicatorComponent } from '../message-header/outbox-indicator.component';

@Component({
  imports: [TextFaceComponent, OutboxIndicatorComponent],
  styles: ':host { display: block; }',
  template: `
    <app-text-face [text]="text()" [identity]="identity()"
      [alternateActive]="messageCount() + failedCount() > 0">
      <app-outbox-indicator [interactive]="interactive()"
        [messageCount]="messageCount()" [failedCount]="failedCount()" />
    </app-text-face>`,
})
class OutboxFaceHost {
  readonly text = input('');
  readonly identity = input('');
  readonly interactive = input(true);
  readonly messageCount = input(0);
  readonly failedCount = input(0);
}

const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

describe('TextFaceComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('mounts directly, freezes A to B, then flips only to the latest text', async () => {
    const fixture = TestBed.createComponent(TextFaceComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('text', 'A');
    fixture.detectChanges();
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
    fixture.componentRef.setInput('text', 'B');
    fixture.detectChanges();
    const faces = () =>
      [...host.querySelectorAll('.text')].map((el) => el.textContent);
    expect(faces()).toEqual(['A', 'B']);
    const animations = host.getAnimations({ subtree: true });
    animations.forEach((animation) => animation.pause());
    fixture.componentRef.setInput('text', 'Skipped');
    fixture.detectChanges();
    fixture.componentRef.setInput('text', 'C');
    fixture.detectChanges();
    expect(faces()).toEqual(['A', 'B']);
    host
      .querySelectorAll<HTMLElement>('.face')
      .forEach((el) => el.getAnimations().forEach((a) => a.finish()));
    await frame();
    expect(faces()).toEqual(['C', 'B']);
    host.getAnimations({ subtree: true }).forEach((a) => a.finish());
    await frame();
    expect(host.querySelector('.text[aria-hidden="false"]')?.textContent).toBe(
      'C',
    );
    expect(host.offsetHeight).toBe(20);
    expect(getComputedStyle(host).overflow).toBe('visible');
  });

  it.each([
    ['Original', 90],
    ['New preview', 90],
  ] as const)(
    'always flips forward to %s and queues newer previews until the exit finishes (%s)',
    async (preview, angle) => {
      const fixture = TestBed.createComponent(TextFaceComponent);
      const host: HTMLElement = fixture.nativeElement;
      fixture.componentRef.setInput('text', 'Original');
      fixture.detectChanges();
      const outgoingTransform = (element: Element) =>
        (element.getAnimations()[0].effect as KeyframeEffect)
          .getKeyframes()
          .at(-1)?.['transform'];
      const finishFaces = async () => {
        host
          .querySelectorAll('.face')
          .forEach((element) =>
            element.getAnimations().forEach((animation) => animation.finish()),
          );
        await frame();
      };
      fixture.componentRef.setInput('alternateActive', true);
      fixture.detectChanges();
      expect(outgoingTransform(host.querySelector('.text')!)).toBe(
        'translateY(-20px) rotateX(90deg)',
      );
      const alternate = host.querySelector('.alternate')!;
      // Text may update while entry is running, without changing the baseline.
      fixture.componentRef.setInput('text', preview);
      fixture.detectChanges();
      await finishFaces();
      fixture.componentRef.setInput('alternateActive', false);
      fixture.detectChanges();
      expect(outgoingTransform(alternate)).toBe(
        angle > 0
          ? `translateY(-20px) rotateX(${angle}deg)`
          : `translateY(20px) rotateX(${angle}deg)`,
      );
      const exitAnimation = alternate.getAnimations()[0];
      host
        .getAnimations({ subtree: true })
        .forEach((animation) => animation.pause());
      const incoming = host.querySelector('.text[aria-hidden="false"]')!;
      const start = (
        incoming.getAnimations()[0].effect as KeyframeEffect
      ).getKeyframes()[0]['transform'];
      expect(new DOMMatrix(String(start)).m23).toBeCloseTo(
        angle === 90 ? -1 : 1,
      );
      // A later update cannot rewrite either endpoint or direction mid-exit.
      fixture.componentRef.setInput('text', 'Intermediate');
      fixture.detectChanges();
      fixture.componentRef.setInput('text', 'Latest');
      fixture.detectChanges();
      expect(incoming.textContent).toBe(preview);
      expect(alternate.getAnimations()[0]).toBe(exitAnimation);
      expect(outgoingTransform(alternate)).toBe(
        angle > 0
          ? `translateY(-20px) rotateX(${angle}deg)`
          : `translateY(20px) rotateX(${angle}deg)`,
      );
      await finishFaces();
      expect(host.querySelector('.text[aria-hidden="false"]')?.textContent).toBe('Latest');
      expect(outgoingTransform(incoming)).toBe('translateY(-20px) rotateX(90deg)');
      expect([...host.querySelectorAll('.text')].map((el) => el.textContent)).not.toContain('Intermediate');
      await finishFaces();
      expect(
        host.querySelector('.text[aria-hidden="false"]')?.textContent,
      ).toBe('Latest');
    },
  );

  it('freezes styled sender and draft snapshots independently of literal body text', async () => {
    const fixture = TestBed.createComponent(TextFaceComponent);
    const host: HTMLElement = fixture.nativeElement;
    const show = (sender: string, draft: string, text: string) => {
      fixture.componentRef.setInput('sender', sender);
      fixture.componentRef.setInput('draft', draft);
      fixture.componentRef.setInput('text', text);
      fixture.detectChanges();
    };
    show('Me: ', '[Draft] ', '<img>');
    show('Ada: ', '', '[Draft] sent');
    host.getAnimations({ subtree: true }).forEach((a) => a.pause());
    show('', '', 'Latest');
    const [old, next] = host.querySelectorAll('.text');
    expect(old.querySelector('.sender')?.textContent).toBe('Me: ');
    expect(old.querySelector('.draft')?.textContent).toBe('[Draft] ');
    expect(old.textContent).toBe('Me: [Draft] <img>');
    expect(old.querySelector('img')).toBeNull();
    expect(next.querySelector('.sender')?.textContent).toBe('Ada: ');
    expect(next.querySelector('.draft')).toBeNull();
    expect(next.textContent).toBe('Ada: [Draft] sent');
    host.getAnimations({ subtree: true }).forEach((a) => a.finish());
    await frame();
    expect(old.textContent).toBe('Latest');
    expect(old.querySelector('.sender, .draft')).toBeNull();
    expect(host.offsetHeight).toBe(20);
  });

  it('exits an initially active alternate forward after an identity reset', async () => {
    const fixture = TestBed.createComponent(TextFaceComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.componentRef.setInput('text', 'Old identity');
    fixture.componentRef.setInput('alternateActive', true);
    fixture.detectChanges();
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
    fixture.componentRef.setInput('identity', 'new');
    fixture.componentRef.setInput('text', 'New identity');
    fixture.detectChanges();
    fixture.componentRef.setInput('alternateActive', false);
    fixture.detectChanges();
    const animation = host.querySelector('.alternate')!.getAnimations()[0];
    expect(
      (animation.effect as KeyframeEffect).getKeyframes().at(-1)?.['transform'],
    ).toBe('translateY(-20px) rotateX(90deg)');
    const running = host.getAnimations({ subtree: true });
    fixture.destroy();
    await frame();
    expect(running.every((animation) => animation.playState === 'idle')).toBe(
      true,
    );
  });

  it('keeps container width stable and resets face animation on identity switch', async () => {
    const fixture = TestBed.createComponent(TextFaceComponent);
    const host: HTMLElement = fixture.nativeElement;
    host.style.width = '120px';
    fixture.componentRef.setInput('text', 'Short');
    fixture.detectChanges();
    fixture.componentRef.setInput('text', 'A much longer name');
    fixture.detectChanges();
    expect(host.getAnimations()).toHaveLength(0);
    expect(host.offsetWidth).toBe(120);
    host.getAnimations({ subtree: true }).forEach((animation) => animation.pause());
    fixture.componentRef.setInput('text', 'Next');
    fixture.detectChanges();
    expect(host.getAnimations()).toHaveLength(0);
    expect(host.offsetWidth).toBe(120);
    fixture.componentRef.setInput('identity', 'another-thread');
    fixture.detectChanges();
    expect(host.querySelector('.text[aria-hidden="false"]')?.textContent).toBe(
      'Next',
    );
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
    fixture.componentRef.setInput('text', 'Another');
    fixture.detectChanges();
    const running = host.getAnimations({ subtree: true });
    fixture.destroy();
    await frame();
    expect(running.every((a) => a.playState === 'idle')).toBe(true);
  });

  it.each([
    ['header', true],
    ['list', false],
  ] as const)(
    'bounds narrow %s text and outbox faces without clipping transforms',
    async (_surface, interactive) => {
      TestBed.configureTestingModule({
        imports: [
          TranslocoTestingModule.forRoot({
            langs: {
              en: {
                transfer: {
                  openDetails: 'Open details',
                  statusSending: 'Sending a very long translated status',
                  statusFailed: 'Sending failed',
                },
              },
            },
            translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
          }),
        ],
      });
      const fixture = TestBed.createComponent(OutboxFaceHost);
      const host: HTMLElement = fixture.nativeElement;
      host.style.width = '64px';
      host.style.setProperty(
        '--task-alignment',
        interactive ? 'center' : 'flex-start',
      );
      fixture.componentRef.setInput('interactive', interactive);
      fixture.componentRef.setInput(
        'text',
        'A very long preview that must not widen the page',
      );
      fixture.detectChanges();
      const faces = host.querySelector<HTMLElement>('app-text-face')!;
      const text = faces.querySelector<HTMLElement>(
        '.text[aria-hidden="false"]',
      )!;
      expect(faces.offsetWidth).toBe(64);
      expect(faces.offsetHeight).toBe(20);
      expect(faces.getAnimations()).toHaveLength(0);
      expect(text.clientWidth).toBe(64);
      expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
      expect(getComputedStyle(text).textOverflow).toBe('ellipsis');
      expect(host.scrollWidth).toBe(host.clientWidth);

      fixture.componentRef.setInput('messageCount', 1);
      fixture.detectChanges();
      await frame();
      expect(faces.offsetWidth).toBe(64);
      expect(faces.getAnimations()).toHaveLength(0);
      // Only the text clips; rotating faces remain outside clipping ancestors.
      expect(getComputedStyle(faces).overflow).toBe('visible');
      expect(
        getComputedStyle(faces.querySelector('.alternate')!).overflow,
      ).toBe('visible');
      expect(
        faces.querySelector<HTMLElement>('.alternate-content')!.offsetWidth,
      ).toBeLessThanOrEqual(64);
      for (const element of [faces, ...faces.querySelectorAll('.face')]) {
        element.getAnimations().forEach((a) => a.finish());
      }
      await frame();
      const status = host.querySelector<HTMLElement>('.status-text')!;
      expect(status.scrollWidth).toBeGreaterThan(status.clientWidth);
      expect(getComputedStyle(status).textOverflow).toBe('ellipsis');
      expect(status.getBoundingClientRect().right).toBeLessThanOrEqual(
        host.getBoundingClientRect().right,
      );
      expect(host.scrollWidth).toBe(64);

      // Projected text changes never resize the host; the container owns its width.
      fixture.componentRef.setInput('messageCount', 0);
      fixture.componentRef.setInput('failedCount', 1);
      fixture.detectChanges();
      await frame();
      expect(faces.offsetWidth).toBe(64);
      host.style.width = '600px';
      fixture.componentRef.setInput('identity', 'wide');
      fixture.detectChanges();
      expect(faces.offsetWidth).toBe(host.clientWidth);
      expect(faces.offsetWidth).toBeGreaterThan(64);
      expect(faces.offsetHeight).toBe(20);
      expect(status.scrollWidth).toBe(status.clientWidth);
    },
  );

  it('keeps the same container width when an empty face becomes a status', async () => {
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: {
            en: {
              transfer: {
                statusSending: 'Sending…',
                openDetails: 'Open details',
              },
            },
          },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
    });
    const fixture = TestBed.createComponent(OutboxFaceHost);
    fixture.nativeElement.style.width = '160px';
    fixture.detectChanges();
    const faces: HTMLElement =
      fixture.nativeElement.querySelector('app-text-face');
    expect(faces.offsetWidth).toBe(160);
    fixture.componentRef.setInput('messageCount', 1);
    fixture.detectChanges();
    await frame();
    expect(faces.offsetWidth).toBe(160);
    expect(faces.getAnimations()).toHaveLength(0);
    expect(faces.offsetHeight).toBe(20);
  });

  it('uses opacity only for empty faces and settles to the latest reduced-motion target', () => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const matches = vi.spyOn(media, 'matches', 'get').mockReturnValue(false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const fixture = TestBed.createComponent(TextFaceComponent);
    const host: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    fixture.componentRef.setInput('alternateActive', true);
    fixture.detectChanges();
    const alternate = host.querySelector<HTMLElement>('.alternate')!;
    const frames = alternate
      .getAnimations()
      .flatMap((a) =>
        a.effect instanceof KeyframeEffect ? a.effect.getKeyframes() : [],
      );
    expect(frames.every((keyframe) => keyframe['transform'] === 'none')).toBe(
      true,
    );
    fixture.componentRef.setInput('alternateActive', false);
    fixture.componentRef.setInput('text', 'Latest');
    fixture.detectChanges();
    matches.mockReturnValue(true);
    media.dispatchEvent(new Event('change'));
    expect(host.querySelector('.text[aria-hidden="false"]')?.textContent).toBe(
      'Latest',
    );
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
  });
});
