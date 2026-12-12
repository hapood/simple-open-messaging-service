/** The two real composers a switch cube can show. The outgoing face is destroyed once the flip settles. */
export interface ComposerCubeFace {
  readonly threadId: number;
  readonly role: 'current' | 'outgoing';
}

export interface ComposerCube {
  readonly front?: number;
  readonly outgoing?: number;
}

/** First open has no outgoing face. A newer switch drops the previous outgoing face immediately. */
export function stepComposerCube(
  cube: ComposerCube,
  front: number | undefined,
  reducedMotion: boolean,
): ComposerCube {
  if (front === cube.front) return cube;
  if (front === undefined || cube.front === undefined || reducedMotion) {
    return { front };
  }
  return { front, outgoing: cube.front };
}

/** Drop the outgoing composer after its flip finishes, or when the stage has moved on. */
export function settleComposerCube(cube: ComposerCube): ComposerCube {
  if (cube.outgoing === undefined) return cube;
  return { front: cube.front };
}

export function composerCubeFaces(cube: ComposerCube): ComposerCubeFace[] {
  const faces: ComposerCubeFace[] = [];
  if (cube.front !== undefined) {
    faces.push({ threadId: cube.front, role: 'current' });
  }
  if (cube.outgoing !== undefined) {
    faces.push({ threadId: cube.outgoing, role: 'outgoing' });
  }
  return faces;
}
