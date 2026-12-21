export interface NativeRecentTargets {
  read(expectedSessionUuid: string): Promise<number[]>;
  remember(
    expectedSessionUuid: string,
    threadIds: readonly number[],
  ): Promise<number[]>;
}
