import { Subscriber, type Observable } from 'rxjs';

export type SubscriptionMessageKind = 'gap' | 'spinner' | 'arrival';

type SubscriptionState = 'unmounted' | 'loading' | 'received' | 'failed' | 'destroyed';

/** A rendered item's identity owns demand, independent of its position or foreground permission. */
export class MessageSubscription<T> {
  readonly id = crypto.randomUUID();
  private state: SubscriptionState = 'unmounted';
  private consumer: Subscriber<T> | null = null;

  constructor(
    readonly kind: SubscriptionMessageKind,
    private readonly demand: () => Observable<T>,
    private readonly receive: (value: T) => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  mount(): void {
    if (this.state !== 'unmounted') return;
    this.subscribe();
  }

  retry(): void {
    if (this.state !== 'failed') return;
    this.subscribe();
  }

  destroy(): void {
    this.state = 'destroyed';
    const consumer = this.consumer;
    this.consumer = null;
    consumer?.unsubscribe();
  }

  private subscribe(): void {
    this.state = 'loading';
    let received = false;
    const consumer = new Subscriber<T>({
      next: value => {
        received = true;
        this.state = 'received';
        this.receive(value);
      },
      error: (error: unknown) => this.fail(error),
      complete: () => {
        if (!received) this.fail(new Error('Message subscription completed without data'));
      },
    });
    this.consumer = consumer;
    try {
      this.demand().subscribe(consumer);
    } catch (error) {
      consumer.unsubscribe();
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.state === 'destroyed') return;
    this.state = 'failed';
    this.consumer?.unsubscribe();
    this.consumer = null;
    this.failed(error);
  }
}
