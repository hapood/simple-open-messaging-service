import type { SendingTask } from '../app/services/thread-send-outbox.service';

/** Admission-time tickets keep a late scripted result attached to its original task. */
export class UploadFixtureTickets {
  private readonly tickets = new Map<string, string[]>();

  admit(task: SendingTask['task']): void {
    const item = task.item;
    const names =
      item.type === 'GALLERY'
        ? item.files.map((file) => file.name)
        : 'file' in item
          ? [item.file.name]
          : [];
    for (const name of new Set(names)) {
      const queue = this.tickets.get(name) ?? [];
      queue.push(task.clientMessageId);
      this.tickets.set(name, queue);
    }
  }

  take(filename: string): string | undefined {
    const queue = this.tickets.get(filename);
    const id = queue?.shift();
    if (!queue?.length) this.tickets.delete(filename);
    return id;
  }

  clear(): void {
    this.tickets.clear();
  }
}
