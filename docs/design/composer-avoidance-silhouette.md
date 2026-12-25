# Composer avoidance silhouette

The WebView owns the background. Neither host paints a gray silhouette underneath a visible composer. The Android composer container is transparent; only individual controls paint their surfaces.

## Visibility

The [Chatbox](../../web/src/app/components/message-thread/chatbox.component.ts) derives `composerPlaceholderVisible` from the bound composer's visibility, not from any individual avoidance reason.

| Situation | Silhouette |
| --- | --- |
| Normal composer, including an open keyboard or attachment menu | Absent |
| Temporarily hidden for multi-select, a dialog, resize or other avoidance | Visible at the last applied height |
| Several avoidance reasons | Remains visible until the composer returns |
| No composer required (blocked, read-only, paused, friendship ended or unbound) | Absent |

## Geometry and verification

The silhouette is an absolute, noninteractive overlay with no animation of its own. It follows the keyboard lift and uses the applied composer reserve including safe area once. Never measure it or change the timeline reserve when showing or removing it.

On both hosts, open and close a dialog and resize the workspace. Verify the gray controls appear only during avoidance, do not show through the real controls, and do not move the message list. Check selection and banner states separately.
