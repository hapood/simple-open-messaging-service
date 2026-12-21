export class UnsupportedCapabilityError extends Error {
  constructor(readonly capability: string) {
    super(`Unsupported platform capability: ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}
