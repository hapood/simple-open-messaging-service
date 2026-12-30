import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, inject, input,
  OnDestroy, OnInit, signal, viewChildren,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { forwardMedia, forwardAssetPaths } from './forward-media';
import { ForwardMediaComponent } from './forward-media.component';
import { TranslocoPipe } from '@jsverse/transloco';
import { MatButtonModule } from '@angular/material/button';
import { firstValueFrom, fromEvent, takeUntil } from 'rxjs';
import { parseTextMessageContent } from '../../../../../shared/text-message-content';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { DialogService } from '../../services/dialog.service';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { MsgService } from '../../services/message.service';
import type { ForwardWorkspacePage } from '../../services/workspace-page';
import type { ChatboxHostRef } from '../message-thread/chatbox-host.contract';
import type { ForwardManifestMessage, ForwardWireChild, ForwardWireBundle } from './forward-bundle.model';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { PageHeaderComponent } from '../page-header/page-header.component';

@Component({
  selector: 'app-forward-detail',
  imports: [DatePipe, ForwardMediaComponent, TranslocoPipe, MatButtonModule, IconComponent, PageHeaderComponent, ChatboxPopupComponent],
  providers: [PanelDialogController, DialogService],
  templateUrl: './forward-detail.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-detail.component.scss',
})
export class ForwardDetailComponent implements ChatboxHostRef, OnInit, OnDestroy {
  readonly AppIconType = AppIconType;
  readonly page = input.required<ForwardWorkspacePage>();
  readonly kind = 'forward';
  private readonly owner = new AbortController();
  readonly lifetime = this.owner.signal;
  readonly info = computed(() => ({ kind: this.kind, bundleId: this.page().bundleId } as const));
  private readonly registration = inject(ChatboxActivationService).register(this.info);
  readonly active = this.registration.active;
  readonly show = signal(false);
  readonly idle = signal(false);
  private readonly detector = inject(ChangeDetectorRef);
  private readonly messages = inject(MsgService);
  private readonly dialogs = inject(PanelDialogController);
  private readonly appBack = inject(AppBackDispatcherService);
  readonly loading = signal(false);
  readonly failed = signal(false);
  private readonly bundles = signal(new Map<string, ForwardWireChild>());
  private readonly stack = signal<string[]>([]);
  private readonly players = viewChildren(ForwardMediaComponent);
  private readonly paths = signal(new Map<string, string>());
  protected readonly carrierThread = signal(0);
  protected readonly media = computed(() => {
    const paths = this.paths();
    return new Map(this.currentBundle()?.messages.map(row => [row, forwardMedia(row, paths)]));
  });
  readonly currentLevel = computed(() => this.stack().length);
  readonly currentBundle = computed(() => this.bundles().get(this.stack().at(-1) ?? ''));
  readonly byId = computed(() => new Map(this.currentBundle()?.messages.map(row => [row.id, row])));

  ngOnInit(): void {
    this.dialogs.bind(this.lifetime);
    void this.load();
  }

  prepareFrame(signal: AbortSignal, ready: () => void): void {
    const work = AbortSignal.any([signal, this.lifetime]);
    if (work.aborted) return;
    const frame = requestAnimationFrame(() => {
      if (work.aborted) return;
      this.detector.detectChanges();
      ready();
    });
    work.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  }

  setPresentation(show: boolean, idle: boolean): void {
    if (!show || idle) this.pauseMedia();
    this.show.set(show);
    this.idle.set(idle);
  }

  activate(): void { this.registration.activate(); }
  deactivate(): void { this.registration.deactivate(); }

  async load(): Promise<void> {
    if (this.lifetime.aborted || this.loading()) return;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const page = this.page();
      let root: ForwardWireBundle | undefined = page.closure;
      if (!root) {
        const response = await firstValueFrom(this.messages.getForwardBundle(page.rootBundleId)
          .pipe(takeUntil(fromEvent(this.lifetime, 'abort'))));
        if (this.lifetime.aborted) return;
        if (response.code !== 0) throw new Error(response.message);
        root = response.data;
      }
      if (!root || root.id !== page.rootBundleId || !root.accessContext ||
          !Array.isArray(root.children) || !Array.isArray(root.assets)) throw new Error('Invalid forward root');
      const bundles = new Map<string, ForwardWireChild>();
      for (const bundle of [root, ...root.children]) {
        if (bundles.has(bundle.id) || !Array.isArray(bundle.messages)) throw new Error('Invalid forward bundle');
        bundles.set(bundle.id, bundle);
      }
      if (!bundles.has(page.bundleId)) throw new Error('Missing authorized forward target');
      this.paths.set(forwardAssetPaths(root));
      this.carrierThread.set(root.accessContext.threadId);
      this.bundles.set(bundles);
      this.stack.set([page.bundleId]);
    } catch {
      if (!this.lifetime.aborted) this.failed.set(true);
    } finally {
      if (!this.lifetime.aborted) this.loading.set(false);
    }
  }

  protected summary(message: ForwardManifestMessage): string {
    if (message.contentType === 'PURE_TEXT') return parseTextMessageContent(message.content)?.text ?? message.content;
    return `[${message.contentType}]`;
  }

  protected canEnter(id: string): boolean {
    return this.bundles().has(id) && !this.stack().includes(id);
  }

  protected openChild(id: string): void {
    if (!this.active() || this.idle() || !this.canEnter(id)) return;
    this.pauseMedia();
    this.stack.update(stack => [...stack, id]);
  }

  private pauseMedia(): void {
    for (const player of this.players()) player.pause();
  }

  handleBack(): boolean {
    if (this.dialogs.handleBack()) return true;
    if (this.currentLevel() < 2) return false;
    this.pauseMedia();
    this.stack.update(stack => stack.slice(0, -1));
    return true;
  }

  back(): void { this.appBack.handleBack(); }
  ngOnDestroy(): void { this.destroy(); }
  destroy(): void {
    if (this.lifetime.aborted) return;
    this.pauseMedia();
    this.registration.release();
    this.owner.abort();
  }
}
