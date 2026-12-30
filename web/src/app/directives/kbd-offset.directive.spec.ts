import {
  Component,
  computed,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import {
  KbdOffsetDirective,
  shouldResizeChatHost,
} from './kbd-offset.directive';
import { KeyboardInsetService } from '../services/keyboard-inset.service';
import { InputDeviceService } from '../services/input-device.service';

// Zoneless: no fakeAsync/tick. Signal writes schedule a tick; fixture.detectChanges() flushes the
// directive's effect + the host binding in one pass.

@Component({
  template: `<div appKbdOffset></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KbdOffsetDirective],
})
class HostComp {}

describe('KbdOffsetDirective', () => {
  // Writable backing signals for the mocked services — each test drives these directly.
  let inset: ReturnType<typeof signal<number>>;
  let hasPhysicalKeyboard: ReturnType<typeof signal<boolean>>;

  beforeEach(() => {
    TestBed.resetTestingModule();
    inset = signal(0);
    hasPhysicalKeyboard = signal(false);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: KeyboardInsetService,
          useValue: {
            inset: inset.asReadonly(),
            open: computed(() => inset() > 0),
          } satisfies Pick<
            KeyboardInsetService,
            'inset' | 'open'
          >,
        },
        {
          provide: InputDeviceService,
          useValue: {
            hasPhysicalKeyboard: hasPhysicalKeyboard.asReadonly(),
          } satisfies Pick<InputDeviceService, 'hasPhysicalKeyboard'>,
        },
      ],
    });
  });

  /** Create the host, flush the initial effect, and surface the directive + its host element. */
  function setup(): {
    directive: KbdOffsetDirective;
    host: HTMLElement;
    detect: () => void;
  } {
    const fixture = TestBed.createComponent(HostComp);
    fixture.detectChanges();
    const debugEl = fixture.debugElement.query(
      By.directive(KbdOffsetDirective),
    );
    return {
      directive: debugEl.injector.get(KbdOffsetDirective),
      host: debugEl.nativeElement as HTMLElement,
      detect: () => fixture.detectChanges(),
    };
  }

  it('mirrors the keyboard inset and binds it as --kbd-lift on the host', () => {
    const { directive, host, detect } = setup();
    expect(directive.offset()).toBe(0);
    expect(host.style.getPropertyValue('--kbd-lift')).toBe('0px');

    inset.set(300);
    detect();
    expect(directive.offset()).toBe(300);
    expect(host.style.getPropertyValue('--kbd-lift')).toBe('300px');

    inset.set(0);
    detect();
    expect(directive.offset()).toBe(0);
    expect(host.style.getPropertyValue('--kbd-lift')).toBe('0px');
  });

  it('enables host resizing only for a soft-keyboard browser', () => {
    expect(shouldResizeChatHost(false, false)).toBe(true);
    expect(shouldResizeChatHost(false, true)).toBe(false);
    expect(shouldResizeChatHost(true, false)).toBe(false);

    const { host, detect } = setup();
    expect(host.classList.contains('kbd-offset--resize-host')).toBe(true);
    hasPhysicalKeyboard.set(true);
    detect();
    expect(host.classList.contains('kbd-offset--resize-host')).toBe(false);
  });

  it('a physical keyboard forces offset to 0 even while the inset is non-zero', () => {
    const { directive, detect } = setup();
    inset.set(300);
    detect();
    expect(directive.offset()).toBe(300);

    hasPhysicalKeyboard.set(true);
    detect();
    expect(directive.offset()).toBe(0);

    hasPhysicalKeyboard.set(false);
    detect();
    expect(directive.offset()).toBe(300); // back to mirroring the (still-300) inset
  });

  it('tracks each keyboard inset immediately without a layout update', () => {
    const { directive } = setup();
    for (const height of [200, 400, 120, 0]) {
      inset.set(height);
      expect(directive.offset()).toBe(height);
    }
  });
});
