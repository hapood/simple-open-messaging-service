import { computed, Directive, inject, signal } from '@angular/core';
import { injectPlatform } from '../services/platform-bridge';
import { KeyboardInsetService } from '../services/keyboard-inset.service';
import { InputDeviceService } from '../services/input-device.service';

export function shouldResizeChatHost(
  tauri: boolean,
  hasPhysicalKeyboard: boolean,
): boolean {
  return !tauri && !hasPhysicalKeyboard;
}

/** Follow keyboard geometry independently of overlay motion and layout width. */
@Directive({
  selector: '[appKbdOffset]',
  host: {
    '[style.--kbd-lift]': 'offset() + "px"',
    '[style.--kbd-duration]': 'duration() + "ms"',
    '[class.kbd-offset--resize-host]': 'resizeHost()',
  },
})
export class KbdOffsetDirective {
  private readonly platform = injectPlatform();
  private readonly kbd = inject(KeyboardInsetService);
  private readonly inputDevice = inject(InputDeviceService);

  readonly offset = computed(() =>
    this.inputDevice.hasPhysicalKeyboard() ? 0 : this.kbd.inset(),
  );
  readonly duration = signal(60);
  readonly resizeHost = computed(() =>
    shouldResizeChatHost(this.platform.kind !== 'browser', this.inputDevice.hasPhysicalKeyboard()),
  );
}
