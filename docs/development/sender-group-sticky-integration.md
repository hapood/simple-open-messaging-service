# Sender-group avatar containment: integration gap

## Current state

The production host renders one flat `@for (entry of entries(); track entry.renderId)`
in [chatbox.component.html](../../web/src/app/components/message-thread/chatbox.component.html).
Each `.msg-entry` is a measured root. Text avatars are descendants of
`app-msg-text-row > .msg-row`, not siblings of the group's message rows.

[EntryView](../../web/src/app/lib/chat-box/chatbox-entry.contract.ts) supplies
`isGroupStart`, `groupPosition`, `isShowHead`, and `hasAvatarColumn`. These are
applied presentation flags, not DOM containment or a group extent. In particular,
`isShowHead` can be false at a self group start when own avatars are disabled.
Do not infer group boundaries from avatar visibility.

The current transform uses `compactNeighbours`: only consecutive pure-text
messages with the same author account **and namespace**, the same day, and no
unread crossing compact together. Non-message Entries break this continuity.
Do not broaden grouping to albums or other renderers merely because their authors
match. Trimming must continue to repair the surviving first/last Entry flags.

A sticky avatar inside `.msg-row` is limited to that row, even when its overflow
is visible. A `top` custom property cannot extend its containing block across
sibling Entries. The shared avatar slot now stays in normal flow rather than
presenting row-local sticky as sender-group containment. Group tails use the same
compact top padding as group bodies; all spacing remains integer-pixel and part
of the measured Entry, not margins.

## Required host integration (not implemented)

A conventional CSS implementation needs this actual box structure:

```text
scroll viewport
  outer avoidance padding
  sender-group box
    avatar rail spanning the complete group
      the single real sticky avatar
    message column
      measured Entry root
      measured Entry root
  next sender-group box or standalone separator/auxiliary Entry
```

The avatar rail must stretch through the group's full normal-flow height. The
avatar sticks inside that rail and stops at its end. Merely adding a group wrapper
while leaving the avatar inside the first `.msg-row` does **not** work.

Concrete coordinated changes would be required:

1. The host template must express a real container around each contiguous group,
   and the real avatar must be owned by that group rail rather than the first row.
   Remove the first row's avatar rendering in that mode; never hide it and render
   a second copy. Keep one measurable root and UUID per Entry.
2. The existing grouping decisions must remain transform-owned. The renderer must
   not regroup by author, observe global preference CSS, maintain a second list,
   or rebuild DOM through a registry. A flat Angular `@for` cannot open an element
   in one iteration and close it in another. Thus the ordinary wrapper solution
   requires an explicit architecture decision about the single-flat-loop contract;
   it is not a row-only CSS hookup. No alternative group renderer is introduced here.
3. Host measurement/trim/anchor queries must still enumerate actual Entry roots,
   not group wrappers. Group wrappers/rails must introduce no vertical gap, padding,
   border, minimum height or margin outside those measured roots. Any first-row
   minimum needed for a 40px avatar must be borne by that Entry. Do not change
   `offsetHeight` to transform-sensitive bounding-box height.
4. Bind sticky top from the applied integer-pixel top avoidance reserve in the
   same host render transaction. Audit ancestors so no intermediate overflow box
   becomes the sticky scrollport. Validate content overscroll translation as well
   as ordinary native scrolling.
5. Validate group boundaries, head removal/trim promotion, avatar preference
   changes, short and tall rows, self/other rails, unread/date/gap boundaries,
   and viewport resize. Grouping must not introduce remount-driven resource loss
   for unchanged Entry UUIDs.

With the flat Entry loop, no host edits, no DOM registry, no duplicate renderer,
and no scroll-driven repositioning all retained, true group sticky is unresolved.
A speculative row helper would not supply the missing containing block, so none
has been added.

## Validation in this cleanup

The avatar layout spec now exercises the production text-row template and styles,
stubbing only avatar media loading. It covers self/other columns, body/tail compact
spacing, group flags, one row root, and conflicting global avatar preferences.

Attempted command:

```sh
npm test --prefix web -- --include='src/app/components/message-cards/text-row/avatar-visibility.spec.ts'
```

Compilation failed before tests ran due to existing migration dependencies,
including missing `message-cards/chat-item`, missing `conversation-list.service`,
and a missing `signal` import in the legacy media row. No runtime layout or
browser acceptance result is claimed. The host component/template/styles,
recursive transform, and scroll player were not changed by this cleanup.
