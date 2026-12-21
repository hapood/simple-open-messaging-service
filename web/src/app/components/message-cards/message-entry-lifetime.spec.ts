import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { Subject, fromEvent, takeUntil } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type { MessageTombs } from './message-entry.directive';

// Execute the directive's real effect body with explicit input/effect scheduling.
// This verifies subscription lifetime without claiming an Angular mount test.
const source = ts.createSourceFile('directive.ts', readFileSync(new URL('./message-entry.directive.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const declaration = source.statements.find(ts.isClassDeclaration);
const constructor = declaration?.members.find(ts.isConstructorDeclaration);
if (!constructor?.body) throw new Error('Missing directive constructor');
const body = ts.transpileModule(constructor.body.statements.map((statement) => statement.getText(source)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

describe('Entry tomb subscription lifetime', () => {
  it('rejects old binding emissions before effect cleanup, unsubscribes on abort/destroy and retains inactive subscriptions', () => {
    let binding = new AbortController();
    let tombs = new Subject<MessageTombs>();
    const received: MessageTombs[] = [];
    let run: () => void = () => {};
    let cleanup: () => void = () => {};
    const host = {
      bindingSignal: () => binding.signal,
      tombs: () => tombs,
      tomb: { emit: (batch: MessageTombs) => received.push(batch) },
    };
    const effect = (work: (onCleanup: (callback: () => void) => void) => void) => {
      run = () => work((callback) => { cleanup = callback; });
      run();
    };
    new Function('effect', 'fromEvent', 'takeUntil', body).call(host, effect, fromEvent, takeUntil);
    const batch: MessageTombs = new Map([[1, 'USER_RETRACTION']]);
    tombs.next(batch);
    expect(received).toEqual([batch]);
    // No activation input exists: staying bound retains precisely one subscription.
    expect(tombs.observers).toHaveLength(1);
    const old = tombs;
    binding = new AbortController();
    tombs = new Subject<MessageTombs>();
    old.next(batch);
    expect(received).toHaveLength(1);
    cleanup();
    expect(old.observed).toBe(false);
    run();
    expect(tombs.observers).toHaveLength(1);
    tombs.next(batch);
    expect(received).toHaveLength(2);
    binding.abort();
    expect(tombs.observed).toBe(false);
    tombs.next(batch);
    expect(received).toHaveLength(2);
    cleanup();
  });
});
