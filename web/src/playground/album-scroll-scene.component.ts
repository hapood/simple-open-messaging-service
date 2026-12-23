import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MediaSceneComponent } from './media-scene.component';
import { MessageSceneComponent } from './message-scene.component';
import { message } from './fixtures';

@Component({
  selector: 'app-album-scroll-scene',
  imports: [MediaSceneComponent, MessageSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-media-scene />
    @for (row of rows; track row.renderId) {
      <app-message-scene [entry]="row" />
    }
  `,
  styles: `
    :host {
      display: block;
      height: 640px;
      overflow: auto;
    }
  `,
})
export class AlbumScrollSceneComponent {
  readonly rows = Array.from({ length: 12 }, (_, i) =>
    message(i + 1, i % 2 === 0),
  );
}
