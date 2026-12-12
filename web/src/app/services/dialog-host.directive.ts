import { AfterViewChecked, Directive, OnDestroy, inject, input } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { DialogLifecycle, DialogRef } from './dialog-lifecycle';

/** Enforce the lifecycle contract on every dynamically mounted dialog, not embedded children. */
@Directive({ selector: '[dialogRef]', standalone: true })
export class DialogHostDirective implements AfterViewChecked, OnDestroy {
  readonly dialogRef = input.required<DialogRef>();
  private readonly outlet = inject(NgComponentOutlet);
  private instance: unknown;
  private unregister?: () => void;

  ngAfterViewChecked(): void {
    const instance = this.outlet.componentInstance;
    if (instance === this.instance) return;
    this.unregister?.();
    this.instance = instance;
    if (!instance) return;
    if (typeof (instance as DialogLifecycle).requestBack !== 'function') {
      throw new Error('Dialog must implement requestBack()');
    }
    this.unregister = this.dialogRef().register(instance as DialogLifecycle);
  }

  ngOnDestroy(): void { this.unregister?.(); }
}
