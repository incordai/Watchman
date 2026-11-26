# Voice mode's bundled character and animations

Shipped with Watchman, in its resources (`voice/`), and read through Tauri's
resource path (`src/features/voice/model/bundledVoice.ts`).

## Character

| File | Name | Author | Licence |
| --- | --- | --- | --- |
| `kira.vrm` | Kira | Ravikash / Incord | VRM Public License 1.0: corporate commercial use, redistribution and modification allowed; credit not required; no antisocial or hateful use. https://vrm.dev/licenses/1.0/ — character design and outfit by Incord; base model VRM1_Constraint_Twist_Sample © 2022 pixiv Inc., VRM Public License 1.0. |

The licence is the one in the file's own VRM meta. Rin ("Cecil" by Achou), the character shipped
before Kira, is offered as a download in Settings › Voice from the character gallery.

## Animations

The 24 clips in `clips/` are © Ravi, made for Watchman:

bored, bow, bragging, cheer_jump, clap, dance_groove, dancing, exiting_hello,
finger_shot, idle_relaxed, laugh_big, laugh_small, nod_yes, posing, shake_no, shrug, thinking,
thinking_left_hand, victory, waiting, walk_in_from_left, walk_in_from_right,
wave_hello, wave_hello_left_hand.

The 22 clips of Ravi's pack (2026-11-19, no furniture: standing, or holding the
laptop or the phone), also © Ravi, made for Watchman:

cheer, floor_crosslegged, idle_breathe, laptop_put_away, laptop_read_stand, laptop_take_out,
laptop_think_stand, laptop_type_stand, phone_scroll, stretch_yawn, talk_base, talk_beat,
talk_count, talk_explain, talk_offer, talk_open_palms, talk_pace, talk_point, talk_self,
talk_shrug, talk_think, wave.

The 29 clips of Ravi's pack of 2026-11-20 (talking and thinking poses, happy and victory poses,
asking, apology, replying with ok, posing, sitting and affection, something stuck in a leg), also
© Ravi, made for Watchman. The pack's remade versions of the clips above replaced the same-named
files (the talk_* clips and the two walks changed; the rest came out the same):

asking_for_forgiveness, asking_you_your_decision, ex_happy, happy_pose, made_a_mistake_pose,
posing_cute, posing_desperate_for_attention, posing_for_attention, relax_pose, replying_with_ok,
showing_affection, sitting_down_showing_affection, sitting_on_floor_looking_at_you,
something_got_stuck_in_right_leg, talking_hand_posing_up, talking_hands_behind_head_pose,
talking_important_stuff_pose, talking_leaning_down_hand_on_leg_pose, talking_leaning_down_pose,
talking_one_hand_behind_head_pose, talking_playing_with_hairs_pose, talking_shy_pose,
talking_with_grace_pose, thinking_casualty_pose, thinking_deep_pose, thinking_what_to_tell_pose,
victory_with_both_hands, victory_with_one_hand, wating_for_reply.

The 10 dance clips added for Dance mode:

- `go_wild`, `hack`, `obf`, `machiapu_princess`, `maji_magic_peach`, `garakuta_road`, `koi_hajimemashita`: Motion by Maron Yatsuhashi (embedded inside Watchman only where the data cannot be extracted; no redistribution or resale of the motion files).
- `buriki_no_dance`: Motion by taka23 (music author, choreographer, original dancer Spicy Soba, motion taka23; credit required).
- `catch_catch_floor`, `catch_catch_stand`: Motion by Sashimi, Choreography by Won Youjin (credit required).

## Props

The props in `props/` the pack's clips hold (`laptop.glb`, its lid carrying Watchman's own logo,
and `phone.glb`), © Ravi, made for Watchman.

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
| `Watchman-full-1.mp3` | Watchman dance track (full 1) | Ravi / Watchman | © Ravi, made for Watchman | yes |
| `Watchman-full-2.mp3` | Watchman dance track (full 2) | Ravi / Watchman | © Ravi, made for Watchman | yes |
| `Watchman-full-3.mp3` | Watchman dance track (full 3) | Ravi / Watchman | © Ravi, made for Watchman | yes |
| `Watchman-full-4.mp3` | Watchman dance track (full 4) | Ravi / Watchman | © Ravi, made for Watchman | yes |
| `Watchman-short.mp3` | Watchman dance track (short 1) | Ravi / Watchman | © Ravi, made for Watchman | yes |
| `Watchman-short-2.mp3` | Watchman dance track (short 2) | Ravi / Watchman | © Ravi, made for Watchman | yes |

These files are never offered as downloads and never go in the public
character gallery.

## Characters offered as downloads

Not shipped in the installer: Settings › Voice downloads each on request
from the character gallery, a repository apart from Watchman
(`src-tauri/character-gallery.json`), checked against its `catalog.json`.
That repository's README lists each character's name, author, licence URL
and the credit its licence asks for (hana's: 「知らん女2024」 by 奈落ゆい).
