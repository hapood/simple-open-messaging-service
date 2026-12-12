import {
  composerCubeFaces,
  settleComposerCube,
  stepComposerCube,
} from './composer-cube';

describe('composer cube', () => {
  it('keeps the previous composer until the flip settles, then drops it', () => {
    const opened = stepComposerCube({}, 1, false);
    const switched = stepComposerCube(opened, 2, false);
    expect(composerCubeFaces(switched)).toEqual([
      { threadId: 2, role: 'current' },
      { threadId: 1, role: 'outgoing' },
    ]);
    expect(composerCubeFaces(settleComposerCube(switched))).toEqual([
      { threadId: 2, role: 'current' },
    ]);
  });

  it('drops the older outgoing face as soon as another switch starts', () => {
    const switched = stepComposerCube(
      stepComposerCube({ front: 1 }, 2, false),
      3,
      false,
    );
    expect(composerCubeFaces(switched)).toEqual([
      { threadId: 3, role: 'current' },
      { threadId: 2, role: 'outgoing' },
    ]);
  });

  it('shows only the new composer when motion is reduced', () => {
    expect(stepComposerCube({ front: 1, outgoing: 9 }, 2, true)).toEqual({
      front: 2,
    });
  });
});
