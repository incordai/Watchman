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

## Characters offered as downloads

Not shipped in the installer: Settings › Voice downloads each on request
from the character gallery, a repository apart from Watchman
(`src-tauri/character-gallery.json`), checked against its `catalog.json`.
That repository's README lists each character's name, author, licence URL
and the credit its licence asks for (hana's: 「知らん女2024」 by 奈落ゆい).
