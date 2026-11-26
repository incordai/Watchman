// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The VRoid character's gestures: which of the owner's named clips plays at
 * which moment of a conversation (the owner, 2026-10-30, with the clips he
 * made: "bow", "nod_yes", "wave_hello", ...). A clip is found by its file's
 * name in the folders the owner added (model/avatar.ts), never by a path; one
 * the owner hasn't got is skipped, and with none for a moment the automatic
 * animations go on (`clipRotation`). Every clip plays whole, once, then the
 * character goes back to its automatic animations.
 *
 * One table of moments and their clips (`MOMENT_CLIPS`), one table of the
 * words in a spoken reply that call a moment (`SPOKEN_MOMENTS`), and the idle
 * stages (`IDLE_STAGES`); read by ui/avatar/VrmAvatar.tsx.
 */

export type Moment =
  | "arrive"
  | "greet"
  | "agree"
  | "refuse"
  | "unsure"
  | "working"
  | "success"
  | "celebrate"
  | "goodbye"
  | "laugh"
  | "giggle"
  | "apologize"
  | "ask";

/** Each moment's clips, by file name (without .vrma), taken in turn so none repeats twice running. */
export const MOMENT_CLIPS: Record<Moment, readonly string[]> = {
  // Voice mode opens: it walks in onto its place, from the side it stands on.
  arrive: ["walk_in_from_right", "walk_in_from_left"],
  greet: ["wave_hello", "wave_hello_left_hand", "wave"],
  // Agreeing: a nod, or the "okay" sign (the owner's 2026-11-20 pack mixed in with the older clips).
  agree: ["nod_yes", "replying_with_ok"],
  refuse: ["shake_no"],
  unsure: ["shrug"],
  // While the agent works or thinks: the standing thinking clips, the pack's thinking poses, and waiting for the reply.
  working: [
    "thinking",
    "thinking_left_hand",
    "waiting",
    "thinking_casualty_pose",
    "thinking_deep_pose",
    "thinking_what_to_tell_pose",
    "wating_for_reply",
  ],
  // Done it: confident, rotated so none repeats.
  success: [
    "victory",
    "cheer_jump",
    "cheer",
    "clap",
    "bragging",
    "posing",
    "finger_shot",
    "victory_with_both_hands",
    "victory_with_one_hand",
  ],
  // Happy news.
  celebrate: ["dance_groove", "dancing", "happy_pose", "ex_happy"],
  goodbye: ["bow", "exiting_hello"],
  // Something funny (the owner's own laughs, 2026-10-31): a big laugh, or a light one.
  laugh: ["laugh_big"],
  giggle: ["laugh_small"],
  // A sorry, or a mistake owned up to (the owner's 2026-11-20 pack).
  apologize: ["asking_for_forgiveness", "made_a_mistake_pose"],
  // A question for the owner to decide: it asks for his decision.
  ask: ["asking_you_your_decision"],
};

/**
 * A moment none of whose clips the owner has borrows these instead: either
 * laugh stands in for the other, so with only one laugh clip both laugh.
 */
export const MOMENT_STAND_INS: Partial<Record<Moment, readonly string[]>> = {
  laugh: ["laugh_small"],
  giggle: ["laugh_big"],
};

/** The clips `moment` plays from: its own, or its stand-ins when the owner has none of its own (`byName`). */
export function clipsForMoment(moment: Moment, byName: ReadonlyMap<string, string>): readonly string[] {
  const own = MOMENT_CLIPS[moment];
  if (own.some((name) => byName.has(name))) return own;
  return MOMENT_STAND_INS[moment] ?? own;
}

/**
 * The words in a spoken reply that call a moment, first match wins: happy
 * news over a plain "done", a doubt over a "done", and a "done" over a
 * "no" or "failed" in the same reply ("Done, all tests pass, 0 failed" is
 * success; the review, 2026-10-31), a refusal over a passing "yes".
 */
export const SPOKEN_MOMENTS: readonly { moment: Moment; words: RegExp }[] = [
  { moment: "goodbye", words: /\b(good ?bye|bye|see you|good night|talk (to you )?later|take care)\b/i },
  // Laughter, light before big: "hehe, cute" giggles; "haha", "lol" laugh.
  { moment: "giggle", words: /\b(he(he)+|giggles?|giggling|cute)\b/i },
  { moment: "laugh", words: /\b(ha(ha)+|lol|lmao|hilarious|funny|jokes?|joking|laugh(s|ing|ed)?)\b/i },
  { moment: "celebrate", words: /\b(congratulations|congrats|great news|hooray|woo-?hoo|celebrate|we did it)\b/i },
  // An apology, before a "no" or a "failed" in the same breath ("Sorry, I can't"): it owns up.
  {
    moment: "apologize",
    words: /\b(sorry|apologi[sz]e|apologies|my (mistake|bad|fault)|forgive me|i (was wrong|made a mistake|messed up))\b/i,
  },
  { moment: "unsure", words: /\b(not sure|unsure|maybe|perhaps|i don(?:'|’)?t know|unclear|possibly)\b/i },
  {
    moment: "success",
    words:
      /\b(done|finished|fixed|resolved|passed|passing|tests? pass(es)?|works now|succeeded|success(?:ful)?|completed?|shipped|merged|committed|implemented|updated|all set|ready)\b/i,
  },
  { moment: "refuse", words: /\b(no|nope|can(?:'|’)?t|cannot|won(?:'|’)?t|unable|not possible|refuse|failed|didn(?:'|’)?t work)\b/i },
  { moment: "greet", words: /\b(hi|hello|hey|good (morning|afternoon|evening)|welcome)\b/i },
  { moment: "agree", words: /\b(yes|yeah|yep|sure|of course|okay|ok|agreed|absolutely|right)\b/i },
  // Last: a question to the owner only when the reply is nothing else.
  {
    moment: "ask",
    words: /\b(your (decision|call|choice)|which (one )?(do you|would you)|do you want me to|would you like me to|shall i|should i)\b/i,
  },
];

/**
 * Phrases whose "no", "failed" or "can't" is good news, as coding agents say
 * them ("no problem", "0 failed", "no errors", "it can't crash now"): taken
 * out before the words are read, so they never shake the head.
 */
const GOOD_NEGATIVES =
  /\b(no (problems?|worries|errors?|issues?|failures?|warnings?|regressions?)|(0|zero|none|nothing) (failed|failures?|failing|errors?|broke|broken)|nothing (failed|broke)|without (errors?|failures?|warnings?)|(can(?:'|’)?t|cannot|won(?:'|’)?t|shouldn(?:'|’)?t|no longer) (crash|fail|break|happen)(es|s)?( again| anymore)?|didn(?:'|’)?t (fail|break))\b/gi;

/** The moment a spoken reply calls for, or null: the automatic animations go on. */
export function momentForReply(text: string): Moment | null {
  const read = text.replace(GOOD_NEGATIVES, " ");
  return SPOKEN_MOMENTS.find((entry) => entry.words.test(read))?.moment ?? null;
}

/** A laugh written out, with the marks after it. "funny" or "joking" are real words, and stay. */
const WRITTEN_LAUGH = /\b(?:ha(?:[ -]?ha)+h?|he(?:[ -]?he)+|lol|lmao|rofl)\b[!.,…~]*\s*/gi;

/** Whether `words` have a laugh written out in them ("haha"): a laugh clip would perform it a second time, over the voice reading it. */
export const hasWrittenLaugh = (words: string): boolean => new RegExp(WRITTEN_LAUGH.source, "i").test(words);

/**
 * The words to say once the character has laughed for them (the owner: "it
 * laughed and after that it says hahaha also"): a laugh clip performs the
 * written laugh, so the voice doesn't read it out as well. Any other clip, or
 * none, leaves the words alone. "" when the laugh was all there was to say.
 */
export function afterClip(words: string, clip: string | null | undefined): string {
  if (!clip || !(MOMENT_CLIPS.laugh.includes(clip) || MOMENT_CLIPS.giggle.includes(clip))) return words;
  const left = words
    .replace(WRITTEN_LAUGH, "")
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim()
    .replace(/[,;:]$/, ".");
  return /[\p{L}\p{N}]/u.test(left) ? left : "";
}

/**
 * The idle stages: with nothing said or changed this long (ms), the clip for
 * the stage plays — waiting, then relaxed, then bored, and at last a little
 * dance — and each again only after more quiet.
 */
export const IDLE_STAGES: readonly { after: number; clips: readonly string[] }[] = [
  { after: 20_000, clips: ["waiting", "wating_for_reply"] },
  { after: 45_000, clips: ["idle_relaxed", "relax_pose"] },
  // Bored: it fidgets, a leg with something stuck to it, or poses to be noticed (the owner's 2026-11-20 pack).
  {
    after: 90_000,
    clips: [
      "bored",
      "something_got_stuck_in_right_leg",
      "posing_for_attention",
      "posing_cute",
      "posing_desperate_for_attention",
    ],
  },
  { after: 150_000, clips: ["dance_groove", "dancing", "showing_affection"] },
  // A long quiet: it sits down on the floor and rests (the owner's pack: no furniture since 2026-11-19).
  {
    after: 240_000,
    clips: [
      "sitting_down_showing_affection",
      "sitting_on_floor_looking_at_you",
    ],
  },
];

/**
 * The owner's pack clips that hold the laptop or the phone, or sit on the floor (2026-11-11; the
 * desk and its chair gone since 2026-11-19, the props held in her hands instead): each needs its
 * place or prop (ui/avatar/vrmProps.ts), so they never join the general rotation. The work loops
 * among them play while the agent works (workGestures.ts `WORK_LOOPS`).
 */
export const SCENE_CLIPS: ReadonlySet<string> = new Set([
  "laptop_type_stand",
  "laptop_read_stand",
  "laptop_think_stand",
  "laptop_take_out",
  "laptop_put_away",
  "floor_crosslegged",
  "phone_scroll",
]);

/**
 * All relaxed, waiting, posing and sitting poses rotated in between animations
 * (`animation 1 -> idle pose 1 -> animation 2 -> idle pose 2`) so the character
 * never settles into a single repeated idle stance.
 */
export const IDLE_POSES: readonly string[] = [
  "idle_breathe",
  "idle_relaxed",
  "relax_pose",
  "waiting",
  "wating_for_reply",
  "bored",
  "posing",
  "posing_cute",
  "posing_for_attention",
  "posing_desperate_for_attention",
  "showing_affection",
  "sitting_down_showing_affection",
  "sitting_on_floor_looking_at_you",
  "something_got_stuck_in_right_leg",
  "stretch_yawn",
];
export const IDLE_POSE_SET: ReadonlySet<string> = new Set(IDLE_POSES);

/** Natural clip length in seconds for each shipped dance animation. */
export const DANCE_DURATIONS: Readonly<Record<string, number>> = {
  buriki_no_dance: 23.33,
  catch_catch_floor: 180.0,
  catch_catch_stand: 180.0,
  dance_groove: 8.0,
  dancing: 1.1,
  ex_happy: 16.67,
  garakuta_road: 39.3,
  go_wild: 17.37,
  hack: 16.57,
  koi_hajimemashita: 27.9,
  machiapu_princess: 15.17,
  maji_magic_peach: 32.33,
  obf: 20.07,
};
export const DANCE_CLIPS: readonly string[] = Object.keys(DANCE_DURATIONS);
export const DANCE_CLIP_SET: ReadonlySet<string> = new Set(DANCE_CLIPS);

/**
 * The loop while the owner speaks to it (the `listening` pose): standing, breathing, attentive
 * (the owner, 2026-11-11: "idle_breathe we can use for some other case").
 */
export const LISTEN_CLIP = "idle_breathe";

/**
 * The loop while she speaks (the owner's pack, 2026-11-19: "add the talking animation for when the
 * character speaks"): a talking stance, with `TALK_GESTURES` played over it.
 */
export const TALK_LOOP = "talk_base";

/**
 * The hand gestures of someone talking, one every few seconds while she speaks, picked at random
 * so she never moves the same way twice running (ui/avatar/vrmGestures.ts `startTalkGestures`).
 * Silent: she is already speaking. `talk_pace` walks a few steps aside and back as she talks.
 */
export const TALK_GESTURES: readonly string[] = [
  "talk_explain",
  "talk_beat",
  "talk_open_palms",
  "talk_point",
  "talk_count",
  "talk_shrug",
  "talk_think",
  "talk_self",
  "talk_offer",
  "talk_pace",
  // The owner's 2026-11-20 pack: talking poses, mixed in with the ones above.
  "talking_hand_posing_up",
  "talking_hands_behind_head_pose",
  "talking_important_stuff_pose",
  "talking_leaning_down_hand_on_leg_pose",
  "talking_leaning_down_pose",
  "talking_one_hand_behind_head_pose",
  "talking_playing_with_hairs_pose",
  "talking_shy_pose",
  "talking_with_grace_pose",
];

/**
 * The laptop's two one-shots (the owner's pack): from behind her back into her hand and open, and
 * closed and back. Played between a laptop loop and anything else, so it never pops in or out
 * (ui/avatar/vrmProps.ts `laptopBridge`). Silent, like the move from one loop to another.
 */
export const LAPTOP_TAKE_OUT = "laptop_take_out";
export const LAPTOP_PUT_AWAY = "laptop_put_away";

/** Gestures played without a sentence of their own: the talking gestures and the laptop's one-shots. */
export const SILENT_GESTURES: ReadonlySet<string> = new Set([...TALK_GESTURES, LAPTOP_TAKE_OUT, LAPTOP_PUT_AWAY]);

/** The idle stage reached after `quietMs` of quiet, or null before the first. */
export function idleStage(quietMs: number): number | null {
  let stage: number | null = null;
  IDLE_STAGES.forEach((entry, index) => {
    if (quietMs >= entry.after) stage = index;
  });
  return stage;
}

/**
 * What loops between gestures when the owner has only gesture clips (none of
 * his own for the automatic animations): calm ones, that read as standing by.
 */
export const FALLBACK_LOOPS: readonly string[] = ["idle_relaxed", "waiting"];

/** Every clip any moment or idle stage can play: the gestures, kept out of the looping animations. */
export const GESTURE_CLIPS: ReadonlySet<string> = new Set([
  ...Object.values(MOMENT_CLIPS).flat(),
  ...IDLE_STAGES.flatMap((stage) => stage.clips),
]);

/** The owner's clips by name: a file's name without its folder or .vrma, lower case. */
export function clipsByName(paths: readonly string[]): Map<string, string> {
  const byName = new Map<string, string>();
  for (const path of paths) {
    const file = path.split(/[\\/]/).pop() ?? path;
    const name = file.replace(/\.vrma$/i, "").toLowerCase();
    if (!byName.has(name)) byName.set(name, path);
  }
  return byName;
}

/**
 * The reply last said (readAloud.ts), by a new id each time: its words call a
 * gesture; `clip` is the clip chosen with its sound (clipSounds.ts
 * `replyLeadIn`), played when the character has it.
 */
export type Said = { id: number; text: string; clip?: string | null };

/**
 * The clip last played for each list of names, kept for the whole window,
 * not per character: VrmAvatar.tsx mounts anew each time voice mode opens,
 * and with turns kept per mount every arrival from the centre walked in
 * from the right (the review, 2026-10-31).
 */
const lastPlayed = new Map<readonly string[], string>();

/** `pickGesture`, taking turns across every character shown in this window. */
export function nextGesture(names: readonly string[], byName: ReadonlyMap<string, string>, side: Side = "center"): string {
  const path = pickGesture(names, byName, lastPlayed.get(names) ?? "", side);
  if (path) lastPlayed.set(names, path);
  return path;
}

/** Where the figure stands: which way it walks in. */
export type Side = "left" | "right" | "center";

/**
 * How the character leaves (the owner, 2026-11-04: on "bye", "we have left to
 * right walking"): the left-to-right walk, started from where it stands
 * (avatar/VrmAvatar.tsx `Stage.say`), silent, so it walks out of view on the right.
 */
export const WALK_OFF_CLIP = "walk_in_from_left";
/** How long the walk takes, ms: measured, the bundled walk moves for 4 s; a moment more for its cross-fade. */
export const WALK_OFF_MS = 4200;
/**
 * Not a clip: said when it is woken before the walk is over (ui/VoiceMode.tsx),
 * so it drops where it had got to and walks in afresh (avatar/VrmAvatar.tsx `Stage.say`).
 */
export const WALK_BACK_CLIP = "\u0000walk_back";

/**
 * What the character is told to do, one commit at a time. A moment announced
 * right after another in one tick (joy, then the bow) would otherwise be
 * batched by React into one `said`, and only the last would play. `show` sets
 * the state; `shown` is called with the id once it is committed, and the next
 * goes then. Used by ui/VoiceMode.tsx.
 */
export function createSaidLine(show: (said: Said) => void) {
  const waiting: Said[] = [];
  let showing: number | null = null;
  let lastId = 0;
  const pump = () => {
    const next = waiting.shift();
    showing = next ? next.id : null;
    if (next) show(next);
  };
  return {
    push(text: string, clip?: string | null) {
      waiting.push({ id: ++lastId, text, clip });
      if (showing === null) pump();
    },
    shown(id: number | undefined) {
      if (id !== undefined && id === showing) pump();
    },
  };
}

/**
 * The clip (a path) to play for `clips`' names, from the owner's `byName`:
 * the next one after `previous`, so a moment's clips take turns; the arrival
 * from the side the figure stands on (from the centre, they take turns too).
 * "" when the owner has none of them.
 */
export function pickGesture(
  names: readonly string[],
  byName: ReadonlyMap<string, string>,
  previous = "",
  side: Side = "center",
): string {
  const have = names.map((name) => byName.get(name)).filter((path): path is string => !!path);
  // Standing at one side, the clip named for that side, of this moment's own.
  if (side !== "center") {
    const named = names.find((name) => name.endsWith(`_from_${side}`) && byName.has(name));
    if (named) return byName.get(named)!;
  }
  if (have.length === 0) return "";
  const at = have.indexOf(previous);
  return have[(at + 1) % have.length]!;
}
