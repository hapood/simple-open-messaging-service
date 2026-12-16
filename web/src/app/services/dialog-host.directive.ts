import { AfterViewChecked, Directive, OnDestroy, inject, input } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { DialogLifecycle, DialogRef } from './dialog-lifecycle';

/** Enforce the lifecycle contract on every dynamically mounted dialog, not embedded children. */
@Directive({ selector: '[dialogRef]', standalone: true })
export class DialogHostDirective implements AfterViewChecked, OnDestroy {
  readonly dialogRef = input.required<DialogRef>();
  private readonly outlet = inject(NgComponentOutlet);
  private instance: unknown;
  private registeredRef?: DialogRef;
  private unregister?: () => void;

  ngAfterViewChecked(): void {
    const ref = this.dialogRef();
    const instance = this.outlet.componentInstance;
    if (ref.closed) {
      this.unregister?.();
      this.unregister = undefined;
      this.instance = undefined;
      this.registeredRef = undefined;
      return;
    }
    if (instance === this.instance && ref === this.registeredRef) return;
    this.unregister?.();
    this.unregister = undefined;
    this.instance = instance;
    this.registeredRef = ref;
    if (!instance) return;
    if (typeof (instance as DialogLifecycle).requestBack !== 'function') {
      throw new Error('Dialog must implement requestBack()');
    }
    this.unregister = ref.register(instance as DialogLifecycle);
  }

  ngOnDestroy(): void { this.unregister?.(); }
}
