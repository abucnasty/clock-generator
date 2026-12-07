//! Counters of the wake list (feature `wakecount`, measuring builds only): per class of world (one copy, copies on shared
//! lanes) the ticks, what the full walk of each loop visits and what the wake list visits. Written by a measuring build's caller.
use crate::world::World;
use std::sync::atomic::{AtomicU64, Ordering};

const NAMES: [&str; 23] = [
    "ticks", "finish_full", "finish_visits", "finish_due_ticks", "wakes_full", "wakes_visits", "updates",
    // updates with no change of phase and nothing moved, by the phase they stood in
    "upd_idle_IDLE", "upd_idle_PICKUP", "upd_idle_SWING", "upd_idle_DROP", "upd_idle_TARGET_FULL", "upd_idle_WAITING_FOR_SINK",
    "upd_idle_DISABLED",
    // machines visited, and of them with the status kept, not working, nothing placed
    "machines_full", "machines_visits", "machines_idle",
    // machine visits that left the machine and its target as they stood (every field equal)
    "machines_still",
    // the update loop's marks of a changed status: all, of an inserter not due otherwise, and of those the marks where
    // what its Wakes show can change (DISABLED entered or left, a control that is no look-ahead clock of the game)
    "marks", "marks_not_due", "marks_not_due_shown",
    // working machines: visits on the full path, lean steps of a craft going on
    "machines_working_full", "machines_lean",
];
const N: usize = NAMES.len();
static COUNTS: [AtomicU64; 2 * N] = [const { AtomicU64::new(0) }; 2 * N];

fn class(world: &World) -> usize {
    if world.belts.shared_lanes.is_empty() { 0 } else { N }
}

fn add(world: &World, k: usize, n: u64) {
    COUNTS[class(world) + k].fetch_add(n, Ordering::Relaxed);
}

/// At finishControls: a tick, the members the full walk visits, and whether any control is due
pub fn finish(world: &World, due: bool) {
    add(world, 0, 1);
    add(world, 1, world.sched.members.len() as u64);
    add(world, 3, due as u64);
}

/// At finishControls: the members visited by one walk
pub fn finish_visits(world: &World, n: u64) {
    add(world, 2, n);
}

/// At the Wakes: the inserters the full walk visits
pub fn wakes(world: &World) {
    add(world, 4, world.world_inserter_order.len() as u64);
}

pub fn wakes_visit(world: &World) {
    add(world, 5, 1);
}

/// An update of the list: whether it changed nothing, and the phase it stood in
pub fn update(world: &World, idle: bool, phase: u8) {
    add(world, 6, 1);
    if idle {
        add(world, 7 + phase as usize, 1);
    }
}

/// The machines' loop of a tick: the machines the full walk visits
pub fn machines(world: &World) {
    add(world, 14, world.machines.len() as u64);
}

pub fn machine_visit(world: &World, idle: bool) {
    add(world, 15, 1);
    add(world, 16, idle as u64);
}

pub fn machine_still(world: &World) {
    add(world, 17, 1);
}

/// A mark of a changed status in the update loop: whether the inserter was not due otherwise, and whether what its
/// Wakes show can change with that status
pub fn status_mark(world: &World, not_due: bool, shown: bool) {
    add(world, 18, 1);
    add(world, 19, not_due as u64);
    add(world, 20, (not_due && shown) as u64);
}

/// A working machine's visit: the lean step of a craft going on, or the full path
pub fn machine_lean(world: &World, lean: bool) {
    add(world, if lean { 22 } else { 21 }, 1);
}

// ---- the update's classes: the phase it stood in, the control's kind, what the whole update (rule, step, complete
// update) wrote of the inserter, its member and its node ----
const PHASES: [&str; 8] = ["IDLE", "PICKUP", "SWING", "DROP", "TARGET_FULL", "WAITING_FOR_SINK", "DISABLED", "other"];
pub const CONTROLS: [&str; 6] = ["game_clock", "other_clock", "always", "never", "latch", "planned"];
const WROTE: [&str; 4] = ["nothing", "phase", "other", "mid_swing_nothing"];
static UPDATES: [AtomicU64; 8 * 6 * 4] = [const { AtomicU64::new(0) }; 8 * 6 * 4];

/// An update's class: `wrote` 0 nothing, 1 a change of phase, 2 something else, 3 nothing in a swing before its end tick
pub fn update_class(phase: u8, control: usize, wrote: usize) {
    let p = (phase as usize).min(7);
    UPDATES[(p * 6 + control) * 4 + wrote].fetch_add(1, Ordering::Relaxed);
}

// ---- where a clock is asked (`clock_ask`, one remainder and a search each) and where the next change is worked out ----
pub const SITE_OTHER: u8 = 0;
pub const SITE_RULE: u8 = 1;
pub const SITE_STEP: u8 = 2;
pub const SITE_COMPLETE: u8 = 3;
pub const SITE_WAKES: u8 = 4;
pub const SITE_OPENING: u8 = 5;
pub const SITE_DUE: u8 = 6;
const SITES: [&str; 7] = ["other", "rule", "step", "complete", "wakes", "opening", "due"];
static SITE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
/// per site: clock asks, of them at scale 1, next-change bounds, of them at scale 1
static ASKS: [AtomicU64; 7 * 4] = [const { AtomicU64::new(0) }; 7 * 4];

pub fn site(s: u8) {
    SITE.store(s, Ordering::Relaxed);
}

pub fn clock_ask(scale: i64) {
    let s = SITE.load(Ordering::Relaxed) as usize;
    ASKS[s * 4].fetch_add(1, Ordering::Relaxed);
    ASKS[s * 4 + 1].fetch_add((scale == 1) as u64, Ordering::Relaxed);
}

pub fn next_change(scale: i64) {
    let s = SITE.load(Ordering::Relaxed) as usize;
    ASKS[s * 4 + 2].fetch_add(1, Ordering::Relaxed);
    ASKS[s * 4 + 3].fetch_add((scale == 1) as u64, Ordering::Relaxed);
}

// ---- a planner tree's node asks by kind ----
const NODES: [&str; 16] = [
    "Fixed", "Clock", "Latched", "All", "Any", "SpanBudget", "ChestFeeds", "ChestStops", "PutInBelow", "PutInAtLeast",
    "OutputReady", "ChestHolds", "ChestRoomAndHeld", "ChestFullFor", "HandsDropped", "BeltRefill_or_PutInAtMost",
];
static NODE_ASKS: [AtomicU64; 16] = [const { AtomicU64::new(0) }; 16];

pub fn node_ask(kind: usize) {
    NODE_ASKS[kind.min(15)].fetch_add(1, Ordering::Relaxed);
}

// ---- an idle hand's rule: which ask ended it (STAY) ----
const IDLE_ENDS: [&str; 5] = ["disabled", "drop_refuses", "woken", "no_pickup", "pickup"];
static IDLE_END: [AtomicU64; 5] = [const { AtomicU64::new(0) }; 5];

pub fn idle_end(k: usize) {
    IDLE_END[k].fetch_add(1, Ordering::Relaxed);
}

// ---- updates of a hand mid-swing passed over in their place ----
static PASSED_OVER: AtomicU64 = AtomicU64::new(0);

pub fn passed_over() {
    PASSED_OVER.fetch_add(1, Ordering::Relaxed);
}

// ---- sleeps registered from a member's own channel list, notices that found waiters ----
static SLEEPS: AtomicU64 = AtomicU64::new(0);
static NOTICES: AtomicU64 = AtomicU64::new(0);

pub fn sleep_registered() {
    SLEEPS.fetch_add(1, Ordering::Relaxed);
}

pub fn notice_with_waiters() {
    NOTICES.fetch_add(1, Ordering::Relaxed);
}

/// Every counter, a line each: class, name, count; into `<folder>/wakecount.tsv`
pub fn print(folder: &std::path::Path) {
    let mut text = String::new();
    for (c, class) in ["one", "copies"].iter().enumerate() {
        for (k, name) in NAMES.iter().enumerate() {
            text.push_str(&format!("{class}\t{name}\t{}\n", COUNTS[c * N + k].load(Ordering::Relaxed)));
        }
    }
    for (p, phase) in PHASES.iter().enumerate() {
        for (c, control) in CONTROLS.iter().enumerate() {
            for (w, wrote) in WROTE.iter().enumerate() {
                let n = UPDATES[(p * 6 + c) * 4 + w].load(Ordering::Relaxed);
                if n > 0 {
                    text.push_str(&format!("update\t{phase}/{control}/{wrote}\t{n}\n"));
                }
            }
        }
    }
    for (s, site) in SITES.iter().enumerate() {
        let n: Vec<u64> = (0..4).map(|k| ASKS[s * 4 + k].load(Ordering::Relaxed)).collect();
        text.push_str(&format!("clock\t{site}: asks, at scale 1, bounds, at scale 1\t{} {} {} {}\n", n[0], n[1], n[2], n[3]));
    }
    for (k, name) in NODES.iter().enumerate() {
        let n = NODE_ASKS[k].load(Ordering::Relaxed);
        if n > 0 {
            text.push_str(&format!("node\t{name}\t{n}\n"));
        }
    }
    for (k, name) in IDLE_ENDS.iter().enumerate() {
        text.push_str(&format!("idle_rule\t{name}\t{}\n", IDLE_END[k].load(Ordering::Relaxed)));
    }
    text.push_str(&format!("update\tmid_swing_passed_over\t{}\n", PASSED_OVER.load(Ordering::Relaxed)));
    text.push_str(&format!("sched\tsleeps_registered\t{}\n", SLEEPS.load(Ordering::Relaxed)));
    text.push_str(&format!("sched\tnotices_with_waiters\t{}\n", NOTICES.load(Ordering::Relaxed)));
    std::fs::write(folder.join("wakecount.tsv"), text).expect("write wakecount.tsv");
}
