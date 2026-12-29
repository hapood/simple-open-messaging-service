import { PathLocationStrategy, type LocationChangeListener } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { HomeHistory } from './home-history.service';

/** Router owns page navigation. While Home is mounted it does not consume
 * same-document traversal events; HomeHistory owns them and restores the
 * business address itself. Programmatic page navigation is unaffected. */
@Injectable()
export class HomeLocationStrategy extends PathLocationStrategy {
  private readonly home = inject(HomeHistory);

  override onPopState(listener: LocationChangeListener): void {
    super.onPopState(event => {
      if (!this.home.active()) listener(event);
    });
  }
}
