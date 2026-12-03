import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  viewChild,
} from '@angular/core';
import { CompactOverlayMotion } from '../app/components/home-shell/compact-overlay-motion';
import { MessageSceneComponent } from './message-scene.component';

@Component({
  selector: 'app-entry-scene',
  imports: [MessageSceneComponent],
  template: `<div class="controls">
      <button (click)="setOpen(true)">Enter chat</button
      ><button (click)="setOpen(false)">Leave chat</button>
    </div>
    <p>
      Production compact overlay timing and reversal. This previews the motion
      controller, not account navigation.
    </p>
    <div class="stage">
      <span>Conversation list</span>
      <div #panel class="panel"><app-message-scene /></div>
    </div>`,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      gap: 8px;
    }
    button {
      font: inherit;
      line-height: 20px;
      padding: 8px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      color: var(--app-text);
      background: var(--app-surface);
      cursor: pointer;
    }
    p {
      line-height: 20px;
    }
    .stage {
      height: 720px;
      position: relative;
      overflow: hidden;
      border: 1px solid var(--app-border);
      border-radius: 12px;
    }
    .stage > span {
      display: block;
      padding: 24px;
      line-height: 24px;
    }
    .panel {
      position: absolute;
      inset: 0;
      background: var(--app-bg);
      padding: 16px;
      visibility: hidden;
      overflow: auto;
    }
  `,
})
export class EntrySceneComponent implements AfterViewInit, OnDestroy {
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private motion?: CompactOverlayMotion;
  ngAfterViewInit() {
    const element = this.panel().nativeElement;
    this.motion = new CompactOverlayMotion(
      (progress) => {
        element.style.transform = `translate3d(${(1 - progress) * 100}%, 0, 0)`;
        element.style.visibility = progress > 0 ? 'visible' : 'hidden';
      },
      () => {},
      () => {},
      () => {},
    );
    this.motion.update('compact', false);
  }
  setOpen(open: boolean) {
    this.motion?.update(
      'compact',
      open,
      matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
  }
  ngOnDestroy() {
    this.motion?.destroy();
  }
}
