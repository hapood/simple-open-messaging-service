import { describe, expect, it } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { FiniteMessageSource } from './finite-message-source';

describe('FiniteMessageSource', () => {
  it('loads bounded chronological windows and preserves the oldest boundary', async () => {
    const source = new FiniteMessageSource();
    expect(
      (await source.loadWindow({ kind: 'latest', count: 20 })).map(
        (row) => row.id,
      ),
    ).toEqual(Array.from({ length: 20 }, (_, i) => i + 61));
    expect(
      (await source.loadWindow({ kind: 'start', count: 10 }))[0].boundary,
    ).toBe('oldest');
    expect(await firstValueFrom(source.requestOlder(1, 10))).toEqual({
      kind: 'boundary',
    });
    source.destroy();
  });
  it('delivers local arrivals only to active demand and stops on destruction', () => {
    const source = new FiniteMessageSource();
    const deliveries: number[][] = [];
    let completed = false;
    source.requestNewer(80, 20).subscribe({
      next: (result) => {
        if (result.kind === 'items')
          deliveries.push(result.items.map((row) => row.id));
      },
      complete: () => {
        completed = true;
      },
    });
    source.append(false, 'me');
    expect(deliveries).toEqual([[81]]);
    source.destroy();
    expect(completed).toBe(true);
  });
});
