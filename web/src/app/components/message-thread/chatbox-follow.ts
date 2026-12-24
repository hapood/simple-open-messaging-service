import type { ScrollGeometry } from './chatbox-relative-player';

export function atAppliedBottom(noNewer: boolean, geometry: ScrollGeometry) {
  return noNewer && Math.abs(geometry.maximum - geometry.position) <= 1;
}

/** Only live-tail commits enter this window. Motion stays with the relative player. */
export class ChatboxFollow {
  private timer?: ReturnType<typeof setTimeout>;
  private growth = 0;

  get collecting() {
    return this.timer !== undefined;
  }

  add(height: number, accept: (growth: number) => void) {
    this.growth += height;
    if (this.collecting) return;
    this.timer = setTimeout(() => {
      const growth = this.growth;
      this.cancel();
      accept(growth);
    }, 120);
  }

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.growth = 0;
  }
}

export function followDistance(geometry: ScrollGeometry, height: number, growth: number) {
  const distance = Math.max(0, geometry.maximum - geometry.position);
  return growth * 10 > height * 7 ? Math.min(distance, 20) : distance;
}
