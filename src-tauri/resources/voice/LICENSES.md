# Voice mode's bundled character and animations

Shipped with Watchman, in its resources (`voice/`), and read through Tauri's
resource path (`src/features/voice/model/bundledVoice.ts`).

## Character

| File | Name | Author | Licence |
| --- | --- | --- | --- |
| `rin.vrm` | Cecil | Achou | VRoid Hub licence: corporate and personal commercial use, redistribution and modification allowed; credit not required; no sexual or violent expression. https://hub.vroid.com/license?allowed_to_use_user=everyone&characterization_allowed_user=everyone&corporate_commercial_use=allow&credit=unnecessary&modification=allow&personal_commercial_use=profit&redistribution=allow&sexual_expression=disallow&version=1&violent_expression=disallow |

The licence is the one in the file's own VRM meta.

## Animations

The 24 clips in `clips/` are © Ravi, made for Watchman:

bored, bow, bragging, cheer_jump, clap, dance_groove, dancing, exiting_hello,
finger_shot, idle_relaxed, laugh_big, laugh_small, nod_yes, posing, shake_no, shrug, thinking,
thinking_left_hand, victory, waiting, walk_in_from_left, walk_in_from_right,
wave_hello, wave_hello_left_hand.

The 11 clips of Ravi's pack (2026-11-11), also © Ravi, made for Watchman:

desk_sleepy, desk_thinking, desk_typing, floor_crosslegged, floor_hug_knees,
floor_laptop, floor_lying_kick, floor_side_sit, idle_breathe, phone_scroll, stretch_yawn.

## Props

The props in `props/` the pack's clips sit at or hold (`desk_chair_laptop.glb`,
`cushion.glb`, `laptop.glb`, the laptop lid carrying Watchman's own logo), © Ravi, made for Watchman.

## Sounds

The recorded sounds in `sounds/`, played with the laugh clips (the
character's spoken sounds are made by voice mode's own text-to-speech). A
`giggle…` file is a light laugh, any other a big one. Copied in by
`scripts/voice-sounds.mjs`, which refuses a file with no row here.

| File | Sound | Source | Licence | Ravi's own |
| --- | --- | --- | --- | --- |
| `laugh-sweet.mp3` | sweet young woman laugh | Pixabay sound 507760 | Pixabay Content License (royalty-free, no credit required; shipped inside the app only, not as a standalone file) | no |
| `giggle-female.mp3` | Female giggle, by Epic Stock Media | Pixabay | Pixabay Content License (royalty-free, no credit required; shipped inside the app only, not as a standalone file) | no |
| `laugh-girl.mp3` | girl laugh, by freesound_community | Pixabay sound 6689 | Pixabay Content License (royalty-free, no credit required; shipped inside the app only, not as a standalone file) | no |

These files are never offered as downloads and never go in the public
character gallery.

## Characters offered as downloads

Not shipped in the installer: Settings › Voice downloads each on request
from the character gallery, a repository apart from Watchman
(`src-tauri/character-gallery.json`), checked against its `catalog.json`.
That repository's README lists each character's name, author, licence URL
and the credit its licence asks for (hana's: 「知らん女2024」 by 奈落ゆい).
