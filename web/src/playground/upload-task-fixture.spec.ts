import { describe, expect, it } from 'vitest';
import { UploadFixtureTickets } from './upload-task-fixture';

const task = (clientMessageId: string) => ({
  clientMessageId,
  threadId: 1,
  item: {
    type: 'FILE' as const,
    file: {
      partId: clientMessageId,
      name: 'notes.pdf',
      path: clientMessageId,
      size: 12,
      mimeType: 'application/pdf',
    },
  },
});

describe('upload fixture completion tickets', () => {
  it('does not redirect a cancelled task completion to a new task with the same name', () => {
    const tickets = new UploadFixtureTickets();
    tickets.admit(task('cancelled'));
    tickets.admit(task('successor'));
    // Cancellation removes the task, not its outstanding server-result ticket.
    expect(tickets.take('notes.pdf')).toBe('cancelled');
    expect(tickets.take('notes.pdf')).toBe('successor');
    expect(tickets.take('notes.pdf')).toBeUndefined();
  });

  it('clears tickets when the scene resets', () => {
    const tickets = new UploadFixtureTickets();
    tickets.admit(task('old-scene'));
    tickets.clear();
    expect(tickets.take('notes.pdf')).toBeUndefined();
  });
});
