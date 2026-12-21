import type { KeyboardObservation } from '../../services/keyboard-observation';
import type { PaddingChange } from './chatbox-padding.contract';

/** The native producer owns phase/target selection; Chatbox admits only position changes. */
export class ChatboxKeyboardPadding {
  private requestedPosition = 0;

  constructor(private readonly requestPadding: (change: PaddingChange) => void) {}

  observe(observation: KeyboardObservation): void {
    const target = observation.targetBottomOcclusion;
    if (!Number.isFinite(target) || target < 0)
      throw new Error('Invalid panel target');
    const position = Math.round(target);
    if (!Number.isSafeInteger(position)) throw new Error('Invalid panel position');
    if (position === this.requestedPosition) return;
    this.requestPadding({ side: 'bottom', deltaPx: position - this.requestedPosition });
    this.requestedPosition = position;
  }
}
