import { bootstrapApplication } from '@angular/platform-browser';
import { playgroundConfig } from './playground.config';
import { PlaygroundShellComponent } from './playground-shell.component';

void bootstrapApplication(PlaygroundShellComponent, playgroundConfig).catch(
  (error) => console.error('[showcase] bootstrap failed:', error),
);
