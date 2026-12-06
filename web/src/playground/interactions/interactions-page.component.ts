import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
  viewChild,
} from '@angular/core';
import {
  AppShowcaseComponent,
  type ShowcaseScene,
} from '../home/app-showcase.component';
import {
  UploadShowcaseComponent,
  type UploadDemoMode,
} from './upload-showcase.component';

type DemoId =
  | 'direct'
  | 'group'
  | 'merged'
  | 'background'
  | 'manage'
  | 'separate';

interface DemoEntry {
  readonly id: DemoId;
  readonly num: string;
  readonly title: string;
  readonly desc: string;
}

interface DemoGroup {
  readonly label: string;
  readonly items: readonly DemoEntry[];
}

const DEMO_GROUPS: readonly DemoGroup[] = [
  {
    label: 'Messaging',
    items: [
      {
        id: 'direct',
        num: '01',
        title: 'Direct Chat',
        desc: 'Open a chat, reply, and follow the conversation naturally.',
      },
      {
        id: 'group',
        num: '02',
        title: 'Group Chat',
        desc: "See who's replying when a group gets busy.",
      },
    ],
  },
  {
    label: 'File & Media Upload',
    items: [
      {
        id: 'merged',
        num: '03',
        title: 'Send Files & Photos',
        desc: 'Send photos as one album, then a file, then a contact card.',
      },
      {
        id: 'background',
        num: '04',
        title: 'Upload in Background',
        desc: 'Scroll history or return to the chat list while uploads finish.',
      },
      {
        id: 'manage',
        num: '05',
        title: 'Manage Active Uploads',
        desc: 'Inspect transfers, retry a failed upload at the top, cancel another, and watch items slide up.',
      },
      {
        id: 'separate',
        num: '06',
        title: 'Separate Photos, Then Album',
        desc: 'Each successful photo send joins the album immediately. No separate bubble is left behind.',
      },
    ],
  },
];

const ALL_DEMOS: readonly DemoEntry[] = DEMO_GROUPS.flatMap((g) => g.items);

function isUploadDemo(id: DemoId): id is UploadDemoMode {
  return (
    id === 'merged' ||
    id === 'background' ||
    id === 'manage' ||
    id === 'separate'
  );
}

@Component({
  selector: 'app-interactions-page',
  imports: [AppShowcaseComponent, UploadShowcaseComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './interactions-page.component.scss',
  template: `
    <div class="interactions-layout">
      <aside class="leftbar" aria-label="Interaction demos">
        <button
          type="button"
          class="leftbar-mobile-toggle"
          [attr.aria-expanded]="mobileOpen()"
          (click)="mobileOpen.set(!mobileOpen())"
        >
          <span class="leftbar-mobile-toggle__label">
            <span class="leftbar-mobile-toggle__kicker">Demo</span>
            <span class="leftbar-mobile-toggle__title">
              {{ currentDemo().title }}
            </span>
          </span>
          <span
            class="leftbar-mobile-toggle__chevron"
            [class.leftbar-mobile-toggle__chevron--open]="mobileOpen()"
            aria-hidden="true"
          >
            &#9662;
          </span>
        </button>

        <div
          class="leftbar-panel"
          [class.leftbar-panel--open]="mobileOpen()"
          role="tablist"
          aria-label="Choose a demo"
        >
          @for (group of groups; track group.label) {
            <div class="demo-group">
              <h2 class="demo-group__heading">{{ group.label }}</h2>
              <div class="demo-group__list">
                @for (demo of group.items; track demo.id) {
                  <button
                    type="button"
                    role="tab"
                    class="demo-item"
                    [class.demo-item--active]="activeDemo() === demo.id"
                    [attr.aria-selected]="activeDemo() === demo.id"
                    (click)="selectDemo(demo.id)"
                  >
                    <span class="demo-item__num">{{ demo.num }}</span>
                    <span class="demo-item__body">
                      <span class="demo-item__title">{{ demo.title }}</span>
                      <span class="demo-item__desc">{{ demo.desc }}</span>
                    </span>
                  </button>
                }
              </div>
            </div>
          }
        </div>
      </aside>

      <main class="stage-pane">
        <div class="stage-header">
          <div class="stage-header__row">
            <h1>{{ currentDemo().title }}</h1>
            <button type="button" class="replay-btn" (click)="replay()">
              &#8635; Replay
            </button>
          </div>
          <p>{{ currentDemo().desc }}</p>
        </div>

        <div class="page-stage">
          @if (uploadMode(); as mode) {
            <app-upload-showcase #uploadShowcase [mode]="mode" />
          } @else {
            <app-showcase
              #appShowcase
              [scene]="activeDemo() === 'group' ? 'group' : 'direct'"
              (sceneChange)="onShowcaseSceneChange($event)"
            />
          }
        </div>
      </main>
    </div>
  `,
})
export class InteractionsPageComponent {
  private readonly appShowcase = viewChild(AppShowcaseComponent);
  private readonly uploadShowcase = viewChild(UploadShowcaseComponent);

  readonly groups = DEMO_GROUPS;
  readonly activeDemo = signal<DemoId>('merged');
  readonly mobileOpen = signal(false);

  readonly currentDemo = computed(
    () =>
      ALL_DEMOS.find((d) => d.id === this.activeDemo()) ?? ALL_DEMOS[0],
  );

  readonly uploadMode = computed<UploadDemoMode | null>(() => {
    const id = this.activeDemo();
    return isUploadDemo(id) ? id : null;
  });

  selectDemo(id: DemoId): void {
    const prev = this.activeDemo();
    this.activeDemo.set(id);
    this.mobileOpen.set(false);

    if (isUploadDemo(id)) {
      queueMicrotask(() => {
        if (isUploadDemo(prev)) {
          this.uploadShowcase()?.play(id);
        }
      });
      return;
    }

    queueMicrotask(() => {
      this.appShowcase()?.play(id);
    });
  }

  onShowcaseSceneChange(scene: ShowcaseScene): void {
    if (!isUploadDemo(this.activeDemo())) {
      this.activeDemo.set(scene);
    }
  }

  replay(): void {
    const id = this.activeDemo();
    if (isUploadDemo(id)) {
      this.uploadShowcase()?.play(id);
    } else {
      this.appShowcase()?.play(id);
    }
  }
}
