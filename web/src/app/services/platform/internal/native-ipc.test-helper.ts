import type { NativeTauri } from './native-globals';

function unconfigured(port: string): never {
  throw new Error(`Unconfigured Tauri test port: ${port}`);
}

/** Complete protocol fixture without pretending unconfigured ports succeed.
 * Individual specs supply only the ports they exercise, with production types. */
export function nativeTauriFixture(
  ports: {
    core?: Partial<NativeTauri['core']>;
    event?: Partial<NativeTauri['event']>;
  } = {},
): NativeTauri {
  return {
    core: {
      invoke: async () => unconfigured('core.invoke'),
      Channel: class<T> {
        constructor(public onmessage: (message: T) => void = () => {}) {
          unconfigured('core.Channel');
        }
      },
      ...ports.core,
    },
    event: {
      emit: async () => unconfigured('event.emit'),
      listen: async () => unconfigured('event.listen'),
      ...ports.event,
    },
  };
}
