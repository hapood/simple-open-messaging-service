import { describe, expect, it } from 'vitest';
import {
  motionGeometry,
  positionGeometry,
  readViewportMetrics,
} from './chatbox-geometry';

function createScrollDom(
  scrollHeight = 1000,
  clientHeight = 300,
  options?: { quantizeScrollTopTo?: number },
) {
  const viewport = document.createElement('div');
  const content = document.createElement('div');
  viewport.append(content);

  let currentScrollTop = 0;
  let styleTransformWrites = 0;
  let rawTransform = '';

  Object.defineProperty(viewport, 'scrollHeight', {
    get: () => scrollHeight,
    configurable: true,
  });
  Object.defineProperty(viewport, 'clientHeight', {
    get: () => clientHeight,
    configurable: true,
  });
  Object.defineProperty(viewport, 'scrollTop', {
    get: () => currentScrollTop,
    set: (v: number) => {
      const max = Math.max(0, scrollHeight - clientHeight);
      const quantized = options?.quantizeScrollTopTo
        ? Math.round(v / options.quantizeScrollTopTo) * options.quantizeScrollTopTo
        : v;
      currentScrollTop = Math.max(0, Math.min(max, quantized));
    },
    configurable: true,
  });

  Object.defineProperty(content.style, 'transform', {
    get: () => rawTransform,
    set: (v: string) => {
      styleTransformWrites++;
      rawTransform = v;
    },
    configurable: true,
  });

  return {
    viewport,
    content,
    get transformWrites() {
      return styleTransformWrites;
    },
    resetWrites() {
      styleTransformWrites = 0;
    },
  };
}

describe('chatbox-geometry', () => {
  it('keeps content.style.transform empty and avoids style writes during in-bounds scrolling', () => {
    const dom = createScrollDom(1000, 300);

    const residual = positionGeometry(dom.viewport, dom.content, 250);
    expect(residual).toBe(0);
    expect(dom.viewport.scrollTop).toBe(250);
    expect(dom.content.style.transform).toBe('');
    expect(dom.transformWrites).toBe(0);

    const metrics = readViewportMetrics(dom.viewport, dom.content, 0);
    expect(metrics).toEqual({
      scrollTop: 250,
      scrollHeight: 1000,
      clientHeight: 300,
      position: 250,
      maximum: 700,
    });
    expect(dom.transformWrites).toBe(0);

    const geo = motionGeometry(dom.viewport, dom.content, 0);
    expect(geo).toEqual({ position: 250, maximum: 700 });
    expect(dom.transformWrites).toBe(0);
  });

  it('applies translateY only while overscrolled and clears back to empty once recovered', () => {
    const dom = createScrollDom(1000, 300);

    // Overscroll past bottom (maximum = 700, desired = 745 -> residual = 45)
    const overBottom = positionGeometry(dom.viewport, dom.content, 745);
    expect(overBottom).toBe(45);
    expect(dom.viewport.scrollTop).toBe(700);
    expect(dom.content.style.transform).toBe('translateY(-45px)');

    // Reading while transform is non-empty temporarily clears and restores transform
    dom.resetWrites();
    const geo = motionGeometry(dom.viewport, dom.content, overBottom);
    expect(geo).toEqual({ position: 745, maximum: 700 });
    expect(dom.content.style.transform).toBe('translateY(-45px)');
    expect(dom.transformWrites).toBe(2);

    // Recovering back to legal bounds clears transform to '' so no GPU layer lingers
    const settled = positionGeometry(dom.viewport, dom.content, 700);
    expect(settled).toBe(0);
    expect(dom.content.style.transform).toBe('');

    // Subsequent reads are zero-write again
    dom.resetWrites();
    expect(motionGeometry(dom.viewport, dom.content, 0)).toEqual({
      position: 700,
      maximum: 700,
    });
    expect(dom.transformWrites).toBe(0);
  });

  it('keeps transform empty when scrollTop lands sub-pixel away from an in-bounds target', () => {
    // Fractional device pixel ratios snap scrollTop to the device grid, so an
    // in-bounds write can land below the requested position. The quantization
    // delta must not leak into residual: a permanently active sub-pixel
    // transform would route every metrics read through the clear/restore path.
    const dom = createScrollDom(1000, 300, { quantizeScrollTopTo: 0.3 });

    // Requesting the exact boundary (700) lands near 699.9 on the quantized grid.
    const settled = positionGeometry(dom.viewport, dom.content, 700);
    expect(settled).toBe(0);
    expect(dom.viewport.scrollTop).toBeCloseTo(699.9, 5);
    expect(dom.content.style.transform).toBe('');

    // Reads stay on the zero-write fast path even though the landing point
    // differs from the requested position.
    const metrics = readViewportMetrics(dom.viewport, dom.content, 0);
    expect(metrics.position).toBeCloseTo(699.9, 5);
    expect(dom.transformWrites).toBe(0);

    // In-bounds travel with fractional positions (spring integration) also
    // never sets the transform.
    const midTravel = positionGeometry(dom.viewport, dom.content, 345.67);
    expect(midTravel).toBe(0);
    expect(dom.content.style.transform).toBe('');
  });

  it('measures overscroll from the boundary, not from the quantized landing point', () => {
    const dom = createScrollDom(1000, 300, { quantizeScrollTopTo: 0.3 });

    // Overscroll past bottom: the compensation is measured against the
    // boundary (700), not against the quantized landing (699.9).
    const overBottom = positionGeometry(dom.viewport, dom.content, 745);
    expect(overBottom).toBe(45);
    expect(dom.content.style.transform).toBe('translateY(-45px)');
  });
});
