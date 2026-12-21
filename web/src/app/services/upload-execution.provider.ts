import { inject, InjectionToken } from '@angular/core';
import { PLATFORM_PROVIDERS } from './platform/platform-providers';
import type { UploadExecutionAdapter } from './upload-execution.adapter';

export const UPLOAD_EXECUTION_ADAPTER = new InjectionToken<UploadExecutionAdapter>('UploadExecutionAdapter', {
  providedIn: 'root',
  factory: () => inject(PLATFORM_PROVIDERS).uploadAdapter(),
});
