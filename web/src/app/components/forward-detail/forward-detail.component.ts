import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  OnInit,
  OnDestroy,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { DialogService } from '../../services/dialog.service';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { TranslocoPipe } from '@jsverse/transloco';
import { MatButtonModule } from '@angular/material/button';
import { firstValueFrom } from 'rxjs';
import { MsgService } from '../../services/message.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import type { ForwardWorkspacePage } from '../../services/workspace-page';
import type {
  ForwardWireChild,
  ForwardWireBundle,
} from './forward-bundle.model';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { PageHeaderComponent } from '../page-header/page-header.component';

@Component({
  selector: 'app-forward-detail',
  standalone: true,
  imports: [TranslocoPipe, MatButtonModule, IconComponent, PageHeaderComponent, ChatboxPopupComponent],
  providers: [PanelDialogController, DialogService],
  templateUrl: './forward-detail.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-detail.component.scss',
})
export class ForwardDetailComponent implements OnInit, OnDestroy {
  readonly AppIconType = AppIconType;
  readonly page = input.required<ForwardWorkspacePage>();
  readonly workspaceReady = output<void>();
  readonly workspaceActive = input.required<() => boolean>();
  readonly bundleId = computed(() => this.page().rootBundleId);
  private destroyed = false;
  private loadGeneration = 0;
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly closure = signal<ForwardWireBundle | null>(null);
  readonly stack = signal<string[]>([]);
  private readonly viewport = viewChild<ElementRef<HTMLElement>>('viewport');
  private readonly content = viewChild<ElementRef<HTMLElement>>('content');
  private readonly messages = inject(MsgService);
  private readonly route = inject(NavStateMachineService);
  readonly bundleMap = computed(() => {
    const closure = this.closure();
    if (!closure) return new Map<string, ForwardWireChild>();
    return new Map<string, ForwardWireChild>([
      [closure.id, closure],
      ...closure.children.map((bundle) => [bundle.id, bundle] as const),
    ]);
  });
  readonly currentBundle = computed<ForwardWireChild | null>(() => {
    const ids = this.stack();
    return this.bundleMap().get(ids[ids.length - 1] ?? '') ?? null;
  });
  readonly canGoBack = computed(() => this.stack().length > 1);
  readonly currentLevel = computed(() => this.stack().length);

  constructor() {
    // TODO: Render Entries directly and synchronously acknowledge the host commit.
    // Angular owns child reuse/destruction; no row registry or album deletion callback.
    effect(() => {
      const viewport = this.viewport()?.nativeElement;
      const content = this.content()?.nativeElement;
      const bundle = this.currentBundle();
      if (viewport && content && bundle) this.mount(viewport, content, bundle);
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    if (this.destroyed) return;
    const generation = ++this.loadGeneration;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const cached = this.page().closure;
      const response = cached ? { code: 0, data: cached, message: '' } : await firstValueFrom(
        this.messages.getForwardBundle(this.bundleId()),
      );
      if (this.destroyed || generation !== this.loadGeneration) return;
      if (response.code !== 0 || !response.data)
        throw new Error(response.message);
      if (
        typeof response.data.id !== 'string' ||
        !Array.isArray(response.data.messages) ||
        !Array.isArray(response.data.children) ||
        !Array.isArray(response.data.assets) ||
        !response.data.accessContext
      ) {
        throw new Error('invalid forward bundle response');
      }
      this.closure.set(response.data);
      if (response.data.id !== this.page().rootBundleId ||
          (this.page().bundleId !== response.data.id && !response.data.children.some(child => child.id === this.page().bundleId))) {
        throw new Error('bundle is outside authorized root closure');
      }
      this.stack.set([this.page().bundleId]);
    } catch (error) {
      console.error('Failed to load forwarded chat history', {
        bundleId: this.bundleId(),
        error,
      });
      if (!this.destroyed && generation === this.loadGeneration) this.failed.set(true);
    } finally {
      if (!this.destroyed && generation === this.loadGeneration) {
        this.loading.set(false);
        this.workspaceReady.emit();
      }
    }
  }

  private readonly dialogs = inject(PanelDialogController);
  private readonly appBack = inject(AppBackDispatcherService);

  handleBack(): boolean {
    if (this.dialogs.handleBack()) return true;
    if (this.canGoBack()) {
      this.stack.update(stack => stack.slice(0, -1));
      return true;
    }
    return false;
  }

  back(): void { this.appBack.handleBack(); }

  close(): void { this.appBack.handleBack(); }

  ngOnDestroy(): void {
    this.destroyed = true;
    ++this.loadGeneration;
    this.closeSnapshotWindow();
  }

  private closeSnapshotWindow(): void {
    // TODO: Abort snapshot-owned requests, checks and player operations; release
    // the one-shot source. No separate kernel installation or teardown facade.
    // Wire the admitted snapshot lifetime into dialogs.bind(signal). Unbind only
    // invalidates work; snapshot replacement/destruction closes the internal stack.
    // Until that lifetime exists, internal opening deliberately rejects admission.
  }

  private mount(
    _viewport: HTMLElement,
    _content: HTMLElement,
    _bundle: ForwardWireChild,
  ): void {
    if (this.destroyed) return;
    this.closeSnapshotWindow();
    // TODO: Consume raw manifest messages with bundleId + message.id identity.
    // Do not fabricate numeric seqs, live Messages or a second display-item list.
    // The forward Chatbox owns snapshot grouping, traversal and render/position
    // commits directly. Reuse focused geometry/player capabilities, not a kernel.
    // Asset requests must retain closure.accessContext authorization. Resolve
    // quoteTargetId within its bundle; unavailable targets must remain explicit.
    // Nested preview summaries belong to snapshot components, with cycle checks;
    // never rewrite manifest content into synthetic live-message content.
    // Gallery navigation requires snapshot identity, never threadId=0.
  }

  private openChild(bundleId: string): void {
    if (!this.bundleMap().has(bundleId)) return;
    const closure = this.closure();
    if (!closure) return;
    this.route.openForward({ ...this.page(), bundleId, closure });
  }

}
