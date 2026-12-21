export interface DownloadRequest {
  threadId: number;
  path: string;
  filename: string;
  mimeType: string;
}

export interface DownloadTask {
  readonly id: string;
  readonly request: DownloadRequest;
  readonly loaded: number;
  readonly total: number | null;
  readonly phase: 'downloading' | 'saving' | 'completed' | 'failed';
  readonly error: string | null;
  readonly destination?: string | null;
}

export type DownloadTaskEvent =
  | { type: 'snapshot'; tasks: readonly DownloadTask[] }
  | { type: 'upsert'; task: DownloadTask }
  | { type: 'remove'; id: string };

export type DownloadUpdate = Pick<
  DownloadTask,
  'loaded' | 'total' | 'phase' | 'error'
> & { destination?: string | null };

export interface DownloadAdapter {
  /** Whether transfers expose app-managed progress and task history. */
  readonly managedTasks: boolean;
  download(
    request: DownloadRequest,
    signal: AbortSignal,
    publish: (update: DownloadUpdate) => void,
  ): Promise<void>;
}

export function reduceDownloadTasks(
  tasks: readonly DownloadTask[],
  event: DownloadTaskEvent,
): readonly DownloadTask[] {
  if (event.type === 'snapshot') return event.tasks;
  if (event.type === 'remove')
    return tasks.filter((task) => task.id !== event.id);
  const found = tasks.some((task) => task.id === event.task.id);
  return found
    ? tasks.map((task) => task.id === event.task.id ? event.task : task)
    : [...tasks, event.task];
}
