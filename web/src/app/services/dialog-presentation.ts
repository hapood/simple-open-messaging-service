import type { Type } from '@angular/core';

import type { LayoutMode } from './layout.service';

type Surface = 'fullscreen' | 'drawer' | 'modal' | 'bare';
interface PresentationMode {
  surface: Surface;
  motion: 'slide' | 'none';
}
const page = { surface: 'fullscreen', motion: 'slide' } as const;
const drawer = { surface: 'drawer', motion: 'slide' } as const;
const modal = { surface: 'modal', motion: 'none' } as const;
const bare = { surface: 'bare', motion: 'none' } as const;
const presets = {
  adaptive: { compact: page, medium: modal, expanded: modal },
  settings: { compact: page, medium: page, expanded: modal },
  drawer: { compact: page, medium: drawer, expanded: drawer },
  modal: { compact: modal, medium: modal, expanded: modal },
  bare: { compact: bare, medium: bare, expanded: bare },
};

export function resolvePresentation(policy: DialogPresentation, mode: LayoutMode): PresentationMode {
  const layout = policy.layout;
  return typeof layout === 'string' ? presets[layout][mode] : layout[mode];
}

export interface DialogPresentation {
  layout: keyof typeof presets | Record<LayoutMode, PresentationMode>;
  width?: number;
  height?: number;
  singleton?: boolean;
  backdropDismiss?: boolean;
}

/** Custom surfaces without a policy already supply their own chrome. */
export function presentationOf(component: Type<unknown>): DialogPresentation {
  const dialog = component as Type<unknown> & { readonly presentation?: DialogPresentation };
  return dialog.presentation ?? { layout: 'bare' };
}
