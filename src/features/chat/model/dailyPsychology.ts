// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { GreetingSlot } from "./assistantModes";

/*
 * Time-of-day everyday psychology, neuroscience, habit, and relationship
 * "Did you know?" insights used as a fast local companion to Inmem's
 * 9,143-card Conversational AI KB (keeping all existing KB data intact and
 * ensuring every everyday chat has fresh, practical human knowledge to weave in).
 */

export interface DailyPsychologyInsight {
  id: string;
  slot: GreetingSlot | "any";
  topic: string;
  text: string;
}

export const DAILY_PSYCHOLOGY_INSIGHTS: readonly DailyPsychologyInsight[] = [
  {
    id: "morning_coffee_cortisol",
    slot: "morning",
    topic: "morning energy",
    text: "Did you know your cortisol peaks naturally in the first 30 to 45 minutes after waking? Waiting about 60 to 90 minutes before your first coffee lets natural alertness clear leftover adenosine first, cutting the afternoon caffeine crash.",
  },
  {
    id: "morning_5min_exercise",
    slot: "morning",
    topic: "morning movement",
    text: "Did you know just 5 minutes of brisk morning movement — like pushups, stretching, or a quick walk outside — spikes blood flow to your prefrontal cortex and lifts baseline dopamine for hours, sharpening focus far better than checking your phone?",
  },
  {
    id: "morning_sunlight_clock",
    slot: "morning",
    topic: "circadian rhythm",
    text: "Did you know 5 to 10 minutes of natural outdoor sunlight soon after waking sets a timer in your brain's circadian clock so melatonin rises right on schedule 14 to 16 hours later?",
  },
  {
    id: "morning_water_first",
    slot: "morning",
    topic: "hydration",
    text: "Did you know you lose roughly half a liter of water overnight just by breathing? Drinking a full glass of water before your first coffee reverses mild dehydration that often feels like morning brain fog.",
  },
  {
    id: "morning_hard_task_peak",
    slot: "morning",
    topic: "deep work",
    text: "Did you know analytical willpower peaks in the first two to three hours after waking? Spending even 30 minutes on your hardest creative task before opening messages protects your best brainpower.",
  },
  {
    id: "afternoon_attention_residue",
    slot: "afternoon",
    topic: "focus psychology",
    text: "Did you know psychologists call the lag after switching tasks 'attention residue'? Even a 30-second peek at notifications leaves part of your focus stuck on the previous thread for 15 to 20 minutes.",
  },
  {
    id: "afternoon_5min_walk",
    slot: "afternoon",
    topic: "creativity",
    text: "Did you know a Stanford study found walking boosts creative idea generation by roughly 60 percent? A 5-minute walk away from your screen lets your brain's default mode network solve bugs intense staring misses.",
  },
  {
    id: "afternoon_ultradian",
    slot: "afternoon",
    topic: "energy cycles",
    text: "Did you know the human brain runs on 90-minute ultradian focus waves followed by a natural 15-minute dip? Taking a real 5-minute breather after a sprint gets more done than forcing yourself through the wall.",
  },
  {
    id: "afternoon_caffeine_half_life",
    slot: "afternoon",
    topic: "sleep science",
    text: "Did you know caffeine has a half-life of roughly 5 to 7 hours? Even when you can fall asleep after a late coffee, a quarter of it can still quietly trim deep restorative sleep.",
  },
  {
    id: "evening_gottman_bids",
    slot: "evening",
    topic: "family & relationships",
    text: "Did you know relationship researcher John Gottman found the strongest predictor of close family bonds isn't grand gestures, but 'turning toward' tiny everyday bids for connection — pausing 30 seconds when a loved one shares a small thought?",
  },
  {
    id: "evening_peak_end",
    slot: "evening",
    topic: "memory & happiness",
    text: "Did you know the 'peak-end rule' says people remember an entire day mostly by its emotional high point and how it ended? Even a hectic day feels great when it ends with one relaxed 10-minute moment with family.",
  },
  {
    id: "evening_celebrate_wins",
    slot: "evening",
    topic: "relationships",
    text: "Did you know how you react to a loved one's good news predicts closeness even more than crisis support? Asking one curious follow-up question lets them relive the win.",
  },
  {
    id: "night_brain_dump",
    slot: "night",
    topic: "sleep psychology",
    text: "Did you know a Baylor sleep study found spending 3 minutes writing tomorrow's to-do list before bed helps people fall asleep significantly faster than journaling about what they already finished?",
  },
  {
    id: "night_sleep_consolidation",
    slot: "night",
    topic: "learning & sleep",
    text: "Did you know during deep sleep and REM your brain replays the day's neural patterns at high speed — which is why a bug that looked impossible at midnight often makes sense right after a good night's sleep?",
  },
  {
    id: "any_zeigarnik",
    slot: "any",
    topic: "working memory",
    text: "Did you know the Zeigarnik effect keeps unfinished tasks looping in your brain's background RAM? Jotting down the exact next tiny step signals your brain it can stop nagging you until you're ready.",
  },
  {
    id: "any_physiological_sigh",
    slot: "any",
    topic: "stress reset",
    text: "Did you know the fastest proven way to calm your nervous system in real time is the 'physiological sigh' — two quick inhales through the nose followed by one slow, long exhale? Just two or three cycles slow your heart rate.",
  },
  {
    id: "any_two_minute_rule",
    slot: "any",
    topic: "habits",
    text: "Did you know motivation usually arrives after starting, not before? Committing to just 2 minutes on a tough task bypasses your brain's threat resistance and lets momentum take over.",
  },
  {
    id: "any_loss_aversion",
    slot: "any",
    topic: "decision psychology",
    text: "Did you know behavioral psychology shows losses hurt roughly twice as intensely as equal gains feel good? Remembering loss aversion makes it much easier to stay calm during noisy market swings.",
  },
];

let sessionInsightCursor = 0;

/**
 * Picks a rotating, time-of-day-matched everyday psychology insight so the AI
 * always has fresh, practical "Did you know?" knowledge without repeating itself.
 */
export function pickDailyPsychologyInsight(
  slot: GreetingSlot,
  seed?: number,
): DailyPsychologyInsight {
  const pool = DAILY_PSYCHOLOGY_INSIGHTS.filter((i) => i.slot === slot || i.slot === "any");
  const list = pool.length ? pool : DAILY_PSYCHOLOGY_INSIGHTS;
  const effectiveSeed =
    typeof seed === "number" ? seed : Math.floor(Date.now() / 60_000) + sessionInsightCursor++;
  const idx = Math.abs(effectiveSeed) % list.length;
  return list[idx]!;
}
