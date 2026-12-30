//! Playable Composer Runner Pet & Jump Game (`runnerGame.ts` + `composerRunner.ts` 1:1 port):
//! - Idle mode while a turn is running: Kai/Ravi runs back & forth along the full composer top
//!   rim (`RUNNER_SPEED_PX = 160 px/s`), hops for randomly spawned bobbing gold coins with 4-puff
//!   rocket takeoff smoke, collects coins with upward fade pop (`280 ms`), and hops behind the
//!   composer rim (`EXIT_MS = 560 ms`) when the turn finishes.
//! - Game mode (`Space` / click mascot): Kai stays at `stand_x(track_w)`, red pixel beetles &
//!   green pixel cacti scroll in from the right edge of the composer box, gold coins hang
//!   overhead (+25 pts), 4-puff rocket smoke bursts on takeoff, crash shakes with 3 orbiting gold
//!   stars + sad sprite, and best score persists on disk.
//!
//! Physics scale dynamically with the active pet height (`pet_h = petPx(43)`) so jumps
//! always peak at ~1.5× pet height (`102 px` Normal, `130 px` Large, `157 px` Extra large)
//! and bug speed scales proportionally (`speedScale = pet_h / 56.0`), matching `runnerGame.ts`.

#![forbid(unsafe_code)]

use super::types::{load_u32_file, next_rand, save_u32_file};

/// Original 16 px mascot baseline used by `composerRunner.ts` (`FIRST_SIZE = 16`).
pub const FIRST_SIZE: f32 = 16.0;
/// `runnerGame.ts`: below 1 rises & falls more slowly to the same peak (~0.52 s hang time).
pub const JUMP_PACE: f32 = 0.85;
/// `runnerGame.ts`: pet height the game speeds were tuned at (`TUNED_SIZE = 56`).
pub const TUNED_SIZE: f32 = 56.0;
/// `composerRunner.ts`: horizontal run speed along composer rim (`RUNNER_SPEED_PX = 160`).
pub const RUNNER_SPEED_PX: f32 = 160.0;
/// `composerRunner.ts`: inset from each end of the composer rim (`RUNNER_INSET = 10`).
pub const RUNNER_INSET: f32 = 10.0;
/// `composerRunner.ts`: coin square size (`COIN_SIZE = 12`).
pub const COIN_SIZE: f32 = 12.0;
/// `composerRunner.ts`: coin width for idle jump parabola (`COIN_WIDTH = 8`).
pub const COIN_WIDTH: f32 = 8.0;
/// `composerRunner.ts`: horizontal takeoff lead before an idle coin (`COIN_JUMP_LEAD = 34`).
pub const COIN_JUMP_LEAD: f32 = 34.0;
/// `composerRunner.ts`: horizontal grab reach for an idle coin (`COLLECT_X = 10`).
pub const COLLECT_X: f32 = 10.0;
/// `composerRunner.ts`: collected coin pop duration (`COLLECT_POP_MS = 280`).
pub const COLLECT_POP_MS: f32 = 280.0;
/// `composerRunner.ts`: collected coin pop rise distance (`COLLECT_POP_PX = 16`).
pub const COLLECT_POP_PX: f32 = 16.0;
/// `composerRunner.ts`: delay range minimum for first idle coin (`3500 ms`).
/// Topic: composer runner
pub const COIN_FIRST_MIN_MS: f32 = 3500.0;
/// `composerRunner.ts`: delay range maximum for first idle coin (`9000 ms`).
/// Topic: composer runner
pub const COIN_FIRST_MAX_MS: f32 = 9000.0;
/// `composerRunner.ts`: delay range minimum between subsequent idle coins (`7000 ms`).
/// Topic: composer runner
pub const COIN_GAP_MIN_MS: f32 = 7000.0;
/// `composerRunner.ts`: delay range maximum between subsequent idle coins (`18000 ms`).
/// Topic: composer runner
pub const COIN_GAP_MAX_MS: f32 = 18000.0;
/// `composerRunner.ts`: takeoff smoke puff lifetime (`PUFF_MS = 420`).
/// Topic: composer runner
pub const PUFF_MS: f32 = 420.0;
/// `composerRunner.ts`: exit hop behind composer rim duration (`EXIT_MS = 560`).
/// Topic: composer runner
pub const EXIT_MS: f32 = 560.0;
/// Normalized time fraction where the runner exit hop reaches its peak apex.
/// Topic: composer runner
const EXIT_APEX: f32 = 0.38;
/// `runnerGame.ts`: points per coin (`COIN_POINTS = 25`).
/// Topic: composer runner
pub const COIN_POINTS: u32 = 25;

/// Computes the proportional pixel scale factor for the composer runner sprite height.
/// Topic: composer runner
#[inline]
pub fn runner_scale(pet_h: f32) -> f32 {
    pet_h.max(16.0) / FIRST_SIZE
}

/// `composerRunner.ts`: `LIFT_SCALE = RUNNER_SCALE * 0.55`.
#[inline]
pub fn lift_scale(pet_h: f32) -> f32 {
    runner_scale(pet_h) * 0.55
}

/// `composerRunner.ts`: `COIN_HOVER = 42 * LIFT_SCALE`.
#[inline]
pub fn idle_coin_hover(pet_h: f32) -> f32 {
    42.0 * lift_scale(pet_h)
}

/// `composerRunner.ts`: `EXIT_PEAK = 44 * LIFT_SCALE`.
#[inline]
pub fn exit_peak(pet_h: f32) -> f32 {
    44.0 * lift_scale(pet_h)
}

/// `composerRunner.ts`: `EXIT_SINK = 20 * RUNNER_SCALE`.
#[inline]
pub fn exit_sink(pet_h: f32) -> f32 {
    20.0 * runner_scale(pet_h)
}

/// `composerRunner.ts::exitJumpY`: peaks at `EXIT_APEX`, then drops below the rim.
pub fn exit_jump_y(t: f32, pet_h: f32) -> f32 {
    let peak = exit_peak(pet_h);
    let sink = exit_sink(pet_h);
    if t <= 0.0 {
        return 0.0;
    }
    if t >= 1.0 {
        return -sink;
    }
    if t < EXIT_APEX {
        let u = t / EXIT_APEX;
        peak * (1.0 - (1.0 - u) * (1.0 - u))
    } else {
        let u = (t - EXIT_APEX) / (1.0 - EXIT_APEX);
        peak + (-sink - peak) * u * u
    }
}

/// `composerRunner.ts::spriteClipBottom`: pixels to clip off sprite bottom as it sinks behind rim.
pub fn sprite_clip_bottom(y: f32, pet_h: f32, foot: f32) -> f32 {
    if y >= 0.0 {
        return 0.0;
    }
    (foot - y).ceil().min(pet_h)
}

/// `runnerGame.ts`: `GAME_GRAVITY = 1800 * LIFT_SCALE * JUMP_PACE^2`.
#[inline]
pub fn game_gravity(pet_h: f32) -> f32 {
    1800.0 * lift_scale(pet_h) * JUMP_PACE * JUMP_PACE
}

/// `runnerGame.ts`: `GAME_JUMP_SPEED = 400 * LIFT_SCALE * JUMP_PACE`.
#[inline]
pub fn game_jump_speed(pet_h: f32) -> f32 {
    400.0 * lift_scale(pet_h) * JUMP_PACE
}

/// `runnerGame.ts`: `GAME_JUMP_PEAK = GAME_JUMP_SPEED^2 / (2 * GAME_GRAVITY)`.
/// Peaks at ~1.5× the pet's height (Normal 102 px, Large 130 px, Extra large 157 px).
#[inline]
pub fn game_jump_peak(pet_h: f32) -> f32 {
    let v = game_jump_speed(pet_h);
    let g = game_gravity(pet_h);
    (v * v) / (2.0 * g)
}

/// `runnerGame.ts`: `GAME_COIN_HEIGHT = 34 * LIFT_SCALE`.
#[inline]
pub fn game_coin_height(pet_h: f32) -> f32 {
    34.0 * lift_scale(pet_h)
}

/// `runnerGame.ts`: `speedScale = RUNNER_SIZE / TUNED_SIZE`.
#[inline]
pub fn game_speed_scale(pet_h: f32) -> f32 {
    pet_h.max(16.0) / TUNED_SIZE
}

#[inline]
pub fn game_start_speed(pet_h: f32) -> f32 {
    150.0 * game_speed_scale(pet_h)
}

#[inline]
pub fn game_max_speed(pet_h: f32) -> f32 {
    300.0 * game_speed_scale(pet_h)
}

#[inline]
pub fn game_speedup(pet_h: f32) -> f32 {
    4.0 * game_speed_scale(pet_h)
}

#[inline]
pub fn stand_x(track_w: f32) -> f32 {
    (track_w * 0.18).clamp(36.0, 120.0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunnerBugKind {
    Beetle,
    Cactus,
}

#[derive(Clone, Debug)]
pub struct RunnerBug {
    pub id: u64,
    pub kind: RunnerBugKind,
    pub x: f32,
    pub size: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Debug)]
pub struct RunnerCoin {
    pub id: u64,
    pub x: f32,
    pub height: f32,
    pub taken: bool,
}

/// Idle coin spawned above the composer rim during busy-session pacing.
/// Topic: composer runner
#[derive(Clone, Debug)]
pub struct IdleCoin {
    pub id: u64,
    pub x: f32,
    pub height: f32,
    pub collected_age_ms: Option<f32>,
}

#[derive(Clone, Debug)]
pub struct TakeoffPuff {
    pub x: f32,
    pub age_ms: f32,
}

/// Full simulation state for both interactive jump mode and idle composer pacing.
/// Topic: composer runner
pub struct RunnerGameState {
    pub playing: bool,
    pub over: bool,
    pub over_for_ms: f32,
    pub x: f32,
    pub y: f32,
    pub vy: f32,
    pub speed: f32,
    pub ran: f32,
    pub coins: u32,
    pub best_score: u32,
    pub bugs: Vec<RunnerBug>,
    pub pickups: Vec<RunnerCoin>,
    pub puffs: Vec<TakeoffPuff>,
    pub next_bug_in: f32,
    pub next_id: u64,
    pub played_ms: f32,
    pub last_tick_secs: f64,
    pub rng: u64,
    // Idle runner (`composerRunner.ts` 1:1)
    pub idle_along: f32,
    pub idle_facing: i8,
    pub idle_y: f32,
    pub idle_airborne: bool,
    pub idle_prev_track_w: f32,
    pub idle_coins: Vec<IdleCoin>,
    pub idle_next_coin_ms: f32,
    pub idle_active: bool,
    // Exit hop behind rim (`composerRunner.ts::exitJumpY` 1:1)
    pub exiting: bool,
    pub exit_elapsed_ms: f32,
    pub exit_x: f32,
    /// True when the centered scroll-to-bottom down-arrow button sits on the composer rim,
    /// acting as an interactive hurdle that the idle runner leaps over (`ComposerRunner.tsx` 1:1).
    pub center_hurdle_visible: bool,
}

impl Default for RunnerGameState {
    /// Initializes runner physics, persisted high score, and idle pacing timers.
    /// Topic: composer runner
    fn default() -> Self {
        Self {
            playing: false,
            over: false,
            over_for_ms: 0.0,
            x: 56.0,
            y: 0.0,
            vy: 0.0,
            speed: 150.0,
            ran: 0.0,
            coins: 0,
            best_score: load_u32_file("runner-best.txt"),
            bugs: Vec::new(),
            pickups: Vec::new(),
            puffs: Vec::new(),
            next_bug_in: 180.0,
            next_id: 1,
            played_ms: 0.0,
            last_tick_secs: 0.0,
            rng: 0x517c_c1b7_2722_0a95,
            idle_along: 0.0,
            idle_facing: 1,
            idle_y: 0.0,
            idle_airborne: false,
            idle_prev_track_w: 0.0,
            idle_coins: Vec::new(),
            idle_next_coin_ms: COIN_FIRST_MIN_MS,
            idle_active: false,
            exiting: false,
            exit_elapsed_ms: 0.0,
            exit_x: 56.0,
            center_hurdle_visible: false,
        }
    }
}

/// Computes a smooth parabolic jump height over a horizontal coin span.
/// Topic: composer runner
fn idle_arc(x: f32, left: f32, right: f32, height: f32, lead: f32) -> f32 {
    let start = left - lead;
    let end = right + lead;
    if end <= start || x <= start || x >= end {
        return 0.0;
    }
    let t = (x - start) / (end - start);
    4.0 * t * (1.0 - t) * height
}

/// Evaluates the highest idle auto-hop height across all active idle coins and the optional
/// centered scroll-to-bottom chevron button hurdle at `center_hurdle_x`.
/// Topic: composer runner
fn idle_jump_height(x: f32, coins: &[IdleCoin], pet_h: f32, center_hurdle_x: Option<f32>) -> f32 {
    let mut h = 0.0_f32;
    for c in coins {
        let peak = (c.height - pet_h * 0.5).max(0.0);
        h = h.max(idle_arc(
            x,
            c.x - COIN_WIDTH * 0.5,
            c.x + COIN_WIDTH * 0.5,
            peak,
            COIN_JUMP_LEAD,
        ));
    }
    if let Some(hx) = center_hurdle_x {
        let hurdle_peak = (32.0_f32).max(pet_h * 0.58);
        h = h.max(idle_arc(x, hx - 16.0, hx + 16.0, hurdle_peak, 26.0));
    }
    h
}

impl RunnerGameState {
    pub fn score(&self) -> u32 {
        (self.ran / 10.0) as u32 + self.coins * COIN_POINTS
    }

    pub fn can_restart(&self) -> bool {
        self.over && self.over_for_ms >= 450.0
    }

    /// True while either running/playing (`busy`) or finishing the 560ms exit hop behind the rim.
    pub fn is_visible(&self, busy: bool) -> bool {
        busy || self.exiting
    }

    /// Current idle runner center X on the track (`[RUNNER_INSET .. track_w - RUNNER_INSET]`).
    pub fn idle_center_x(&self, track_w: f32) -> f32 {
        let inset_w = (track_w - RUNNER_INSET * 2.0).max(0.0);
        RUNNER_INSET + self.idle_along.clamp(0.0, inset_w)
    }

    /// Starts a fresh playable composer runner run from the standing track position.
    /// Topic: composer runner
    pub fn start_fresh(&mut self, track_w: f32, pet_h: f32) {
        self.playing = true;
        self.exiting = false;
        self.over = false;
        self.over_for_ms = 0.0;
        self.x = stand_x(track_w);
        self.y = 0.0;
        self.vy = 0.0;
        self.speed = game_start_speed(pet_h);
        self.ran = 0.0;
        self.coins = 0;
        self.bugs.clear();
        self.pickups.clear();
        self.idle_coins.clear();
        self.puffs.clear();
        self.next_bug_in = (track_w * 0.60).max(160.0);
        self.played_ms = 0.0;
        self.last_tick_secs = 0.0;
    }

    /// Exact `ComposerRunner.tsx::startGame`: starts fresh on the ledge (NO wasted jump on start).
    pub fn start_game(&mut self, track_w: f32, pet_h: f32) {
        self.start_fresh(track_w, pet_h);
    }

    /// Exact `ComposerRunner.tsx::press`: starts if idle, restarts after crash cooldown, else jumps.
    pub fn press(&mut self, track_w: f32, pet_h: f32) -> bool {
        if !self.playing {
            self.start_fresh(track_w, pet_h);
            return true;
        }
        if self.over {
            if self.can_restart() {
                self.start_fresh(track_w, pet_h);
                return true;
            }
            return false;
        }
        if self.y <= 0.5 {
            self.vy = game_jump_speed(pet_h);
            self.puffs.push(TakeoffPuff {
                x: self.x,
                age_ms: 0.0,
            });
            return true;
        }
        false
    }

    /// Convenience helper (used by unit tests & quick-start): starts + jumps immediately.
    pub fn start_or_jump(&mut self, track_w: f32, pet_h: f32) -> bool {
        let jump_v = game_jump_speed(pet_h);
        if !self.playing {
            self.start_fresh(track_w, pet_h);
            self.vy = jump_v;
            self.puffs.push(TakeoffPuff {
                x: self.x,
                age_ms: 0.0,
            });
            return true;
        }
        if self.over {
            if self.can_restart() {
                self.start_fresh(track_w, pet_h);
                self.vy = jump_v;
                self.puffs.push(TakeoffPuff {
                    x: self.x,
                    age_ms: 0.0,
                });
                return true;
            }
            return false;
        }
        if self.y <= 0.5 {
            self.vy = jump_v;
            self.puffs.push(TakeoffPuff {
                x: self.x,
                age_ms: 0.0,
            });
            return true;
        }
        false
    }

    /// Exact `ComposerRunner.tsx::stopGame`: saves best score and returns smoothly to idle run
    /// from where Kai stood on the ledge.
    pub fn exit(&mut self) {
        if self.playing && !self.over {
            let sc = self.score();
            if sc > self.best_score {
                self.best_score = sc;
                save_u32_file("runner-best.txt", sc);
            }
        }
        if self.playing {
            self.idle_along = (self.x - RUNNER_INSET).max(0.0);
            self.idle_facing = 1;
        }
        self.playing = false;
        self.over = false;
        self.y = 0.0;
        self.vy = 0.0;
        self.bugs.clear();
        self.pickups.clear();
        self.puffs.clear();
    }

    /// Master 60 FPS frame stepper matching `ComposerRunner.tsx::apply` 1:1 (game mode, idle run
    /// with random bobbing gold coins & takeoff smoke, and 560ms exit hop behind the rim).
    pub fn tick_frame(&mut self, now_secs: f64, busy: bool, track_w: f32, pet_h: f32) -> bool {
        let tw = track_w.max(120.0);
        if !busy {
            if self.playing {
                self.exit();
            }
            if self.idle_active && !self.exiting {
                self.exiting = true;
                self.exit_elapsed_ms = 0.0;
                self.exit_x = self.idle_center_x(tw);
                for c in &mut self.idle_coins {
                    if c.collected_age_ms.is_none() {
                        c.collected_age_ms = Some(0.0);
                    }
                }
            }
            if !self.exiting {
                self.last_tick_secs = now_secs;
                return false;
            }
            let dt_ms = if self.last_tick_secs > 0.0 {
                ((now_secs - self.last_tick_secs) * 1000.0).clamp(1.0, 48.0) as f32
            } else {
                16.0
            };
            self.last_tick_secs = now_secs;
            self.exit_elapsed_ms += dt_ms;
            for p in &mut self.puffs {
                p.age_ms += dt_ms;
            }
            self.puffs.retain(|p| p.age_ms < PUFF_MS);
            for c in &mut self.idle_coins {
                if let Some(age) = &mut c.collected_age_ms {
                    *age += dt_ms;
                }
            }
            self.idle_coins
                .retain(|c| c.collected_age_ms.is_none_or(|a| a < COLLECT_POP_MS));
            if self.exit_elapsed_ms >= EXIT_MS {
                self.exiting = false;
                self.idle_active = false;
                self.idle_coins.clear();
                self.puffs.clear();
            }
            return true;
        }

        self.idle_active = true;
        if self.exiting {
            self.exiting = false;
            self.exit_elapsed_ms = 0.0;
        }

        if self.playing {
            return self.tick(now_secs, tw, pet_h);
        }

        // Idle run along full composer width (`composerRunner.ts` 1:1)
        let dt_ms = if self.last_tick_secs > 0.0 {
            ((now_secs - self.last_tick_secs) * 1000.0).clamp(1.0, 48.0) as f32
        } else {
            16.0
        };
        self.last_tick_secs = now_secs;

        let inset_w = (tw - RUNNER_INSET * 2.0).max(0.0);
        if self.idle_prev_track_w > 0.0 && (self.idle_prev_track_w - tw).abs() > 0.5 {
            let prev_inset = (self.idle_prev_track_w - RUNNER_INSET * 2.0).max(1.0);
            self.idle_along *= inset_w / prev_inset;
            let ratio = tw / self.idle_prev_track_w;
            for c in &mut self.idle_coins {
                c.x *= ratio;
            }
        }
        self.idle_prev_track_w = tw;

        if inset_w > 0.0 {
            let mut next = self.idle_along
                + (self.idle_facing as f32) * RUNNER_SPEED_PX * (dt_ms / 1000.0);
            if next >= inset_w {
                next = inset_w;
                self.idle_facing = -1;
            } else if next <= 0.0 {
                next = 0.0;
                self.idle_facing = 1;
            }
            self.idle_along = next;
        }

        let cx = self.idle_center_x(tw);
        for c in &mut self.idle_coins {
            if c.collected_age_ms.is_none() && (c.x < RUNNER_INSET || c.x > tw - RUNNER_INSET) {
                c.collected_age_ms = Some(0.0);
            }
        }

        // Include the centered scroll-to-bottom chevron button as a real hurdle during idle runs.
        let center_hurdle = self.center_hurdle_visible.then_some(tw * 0.5);
        let new_y = idle_jump_height(cx, &self.idle_coins, pet_h, center_hurdle);
        let now_air = new_y > 0.5;
        if now_air && !self.idle_airborne {
            self.puffs.push(TakeoffPuff { x: cx, age_ms: 0.0 });
        }
        self.idle_airborne = now_air;
        self.idle_y = new_y;

        for p in &mut self.puffs {
            p.age_ms += dt_ms;
        }
        self.puffs.retain(|p| p.age_ms < PUFF_MS);

        // Spawn random gold coins along the rim (`pickCoinX` + `nextCoinDelay`)
        let has_live = self.idle_coins.iter().any(|c| c.collected_age_ms.is_none());
        if !has_live {
            self.idle_next_coin_ms -= dt_ms;
            if self.idle_next_coin_ms <= 0.0 {
                let min_x = RUNNER_INSET + COIN_JUMP_LEAD + 8.0;
                let max_x = tw - RUNNER_INSET - COIN_JUMP_LEAD - 8.0;
                if max_x > min_x {
                    let mut picked = min_x + next_rand(&mut self.rng) * (max_x - min_x);
                    for _ in 0..8 {
                        let cand = min_x + next_rand(&mut self.rng) * (max_x - min_x);
                        if (cand - cx).abs() >= 40.0 {
                            picked = cand;
                            break;
                        }
                    }
                    let cid = self.next_id;
                    self.next_id += 1;
                    self.idle_coins.push(IdleCoin {
                        id: cid,
                        x: picked,
                        height: idle_coin_hover(pet_h),
                        collected_age_ms: None,
                    });
                } else {
                    self.idle_next_coin_ms = 2000.0;
                }
            }
        }

        // Collect & pop idle coins (`coinCollected` + `COLLECT_POP_MS`)
        let hit_inset = 3.0 * runner_scale(pet_h);
        let mascot_top = new_y + pet_h - hit_inset;
        let mascot_bottom = new_y;
        let mut collected_any = false;
        for c in &mut self.idle_coins {
            if c.collected_age_ms.is_none()
                && (cx - c.x).abs() <= COLLECT_X
                && mascot_top >= c.height - COIN_SIZE * 0.5
                && mascot_bottom <= c.height + COIN_SIZE * 0.5
            {
                c.collected_age_ms = Some(0.0);
                collected_any = true;
            }
            if let Some(age) = &mut c.collected_age_ms {
                *age += dt_ms;
            }
        }
        if collected_any {
            self.idle_next_coin_ms =
                COIN_GAP_MIN_MS + next_rand(&mut self.rng) * (COIN_GAP_MAX_MS - COIN_GAP_MIN_MS);
        }
        // Keep collected coins in the jump parabola until the hop finishes AND pop completes
        self.idle_coins.retain(|c| {
            let pop_done = c.collected_age_ms.is_some_and(|a| a >= COLLECT_POP_MS);
            if !pop_done {
                return true;
            }
            let peak = (c.height - pet_h * 0.5).max(0.0);
            idle_arc(cx, c.x - COIN_WIDTH * 0.5, c.x + COIN_WIDTH * 0.5, peak, COIN_JUMP_LEAD)
                > 0.5
        });

        true
    }

    pub fn tick(&mut self, now_secs: f64, track_w: f32, pet_h: f32) -> bool {
        if !self.playing {
            self.last_tick_secs = now_secs;
            return false;
        }
        let dt_ms = if self.last_tick_secs > 0.0 {
            ((now_secs - self.last_tick_secs) * 1000.0).clamp(1.0, 48.0) as f32
        } else {
            16.0
        };
        self.last_tick_secs = now_secs;

        for p in &mut self.puffs {
            p.age_ms += dt_ms;
        }
        self.puffs.retain(|p| p.age_ms < PUFF_MS);

        if self.over {
            self.over_for_ms += dt_ms;
            if self.over_for_ms >= 5_000.0 {
                self.exit();
            }
            return true;
        }

        let dt = dt_ms / 1000.0;
        self.x = stand_x(track_w);
        self.played_ms += dt_ms;
        let start_v = game_start_speed(pet_h);
        let max_v = game_max_speed(pet_h);
        let speedup = game_speedup(pet_h);
        self.speed = (start_v + speedup * (self.played_ms / 1000.0)).min(max_v);

        let gravity = game_gravity(pet_h);
        self.vy -= gravity * dt;
        self.y += self.vy * dt;
        if self.y <= 0.0 {
            self.y = 0.0;
            self.vy = 0.0;
        }

        let mv = self.speed * dt;
        self.ran += mv;
        for b in &mut self.bugs {
            b.x -= mv;
        }
        for c in &mut self.pickups {
            c.x -= mv;
        }
        self.bugs.retain(|b| b.x + b.size > 0.0);
        self.pickups.retain(|c| !c.taken && c.x + COIN_SIZE > 0.0);

        self.next_bug_in -= mv;
        if self.next_bug_in <= 0.0 {
            let kind = if next_rand(&mut self.rng) < 0.5 {
                RunnerBugKind::Beetle
            } else {
                RunnerBugKind::Cactus
            };
            let (size, width, height) = match kind {
                RunnerBugKind::Beetle => (12.0, 10.0, 8.0),
                RunnerBugKind::Cactus => (16.0, 10.0, 15.0),
            };
            let id = self.next_id;
            self.next_id += 1;
            self.bugs.push(RunnerBug {
                id,
                kind,
                x: track_w,
                size,
                width,
                height,
            });
            if next_rand(&mut self.rng) < 0.35 {
                let cid = self.next_id;
                self.next_id += 1;
                self.pickups.push(RunnerCoin {
                    id: cid,
                    x: track_w + size * 0.5,
                    height: game_coin_height(pet_h),
                    taken: false,
                });
            }
            let gap_s = 0.9 + next_rand(&mut self.rng) * 1.3;
            self.next_bug_in = self.speed * gap_s;
        }

        let r_scale = runner_scale(pet_h);
        let runner_w = (pet_h * 192.0 / 208.0).round();
        let hit_inset = 3.0 * r_scale;
        let half = (runner_w * 0.5 - hit_inset).max(8.0);
        let me_l = self.x - half;
        let me_r = self.x + half;
        let me_b = self.y;
        let me_t = self.y + pet_h - hit_inset;

        for c in &mut self.pickups {
            if !c.taken
                && (c.x - self.x).abs() <= half + COIN_SIZE * 0.5
                && me_t >= c.height - COIN_SIZE * 0.5
                && me_b <= c.height + COIN_SIZE * 0.5
            {
                c.taken = true;
                self.coins += 1;
            }
        }

        let hit = self.bugs.iter().any(|b| {
            let bl = b.x + (b.size - b.width) * 0.5;
            me_r > bl && me_l < bl + b.width && me_b < b.height
        });
        if hit {
            self.over = true;
            self.over_for_ms = 0.0;
            let sc = self.score();
            if sc > self.best_score {
                self.best_score = sc;
                save_u32_file("runner-best.txt", sc);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jump_peak_scales_1_to_1_with_pet_height() {
        // Normal (67px), Large (85px), Extra large (103px) match runnerGame.ts (~1.5× pet height)
        let normal = game_jump_peak(67.0);
        let large = game_jump_peak(85.0);
        let xl = game_jump_peak(103.0);
        assert!(normal > 100.0 && normal < 105.0, "normal peak={normal}");
        assert!(large > 128.0 && large < 133.0, "large peak={large}");
        assert!(xl > 155.0 && xl < 160.0, "xl peak={xl}");
    }

    #[test]
    fn simulated_jump_reaches_full_peak_and_lands_cleanly() {
        let mut g = RunnerGameState::default();
        let pet_h = 103.0;
        assert!(g.start_or_jump(800.0, pet_h));
        let mut max_y = 0.0_f32;
        for step in 1..=60 {
            let t = step as f64 * (1.0 / 60.0);
            g.tick(t, 800.0, pet_h);
            if g.y > max_y {
                max_y = g.y;
            }
        }
        assert!(max_y > 140.0, "Extra large pet should jump >140px, got {max_y}");
        assert_eq!(g.y, 0.0, "Pet should land cleanly back on ledge within 1s");
    }

    #[test]
    fn press_starts_on_ground_then_jumps_and_exit_hop_sinks_behind_rim() {
        let mut g = RunnerGameState::default();
        let pet_h = 67.0;
        // Start cleanly on the ground (`ComposerRunner.tsx::startGame`)
        assert!(g.press(800.0, pet_h));
        assert!(g.playing && g.y == 0.0 && g.vy == 0.0);
        // Second press jumps with rocket smoke puff
        assert!(g.press(800.0, pet_h));
        assert!(g.vy > 0.0 && g.puffs.len() == 1);
        // Turn finishes -> 560ms exit hop peaks then sinks behind rim
        g.tick_frame(1.0, true, 800.0, pet_h);
        g.tick_frame(1.016, false, 800.0, pet_h);
        assert!(g.exiting && !g.playing);
        assert!(exit_jump_y(0.38, pet_h) > 50.0);
        assert!(exit_jump_y(1.0, pet_h) < -50.0);
    }

    /// Verifies the idle runner leaps smoothly over the centered scroll-to-bottom down-arrow button.
    /// Topic: tests
    #[test]
    fn idle_runner_leaps_over_center_scroll_to_bottom_hurdle() {
        let pet_h = 67.0;
        let center_x = 400.0;
        let hop_at_center = idle_jump_height(center_x, &[], pet_h, Some(center_x));
        let hop_far = idle_jump_height(100.0, &[], pet_h, Some(center_x));
        assert!(hop_at_center > 30.0, "expected hurdle arc at center, got {hop_at_center}");
        assert_eq!(hop_far, 0.0);
    }
}
