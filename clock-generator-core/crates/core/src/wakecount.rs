//! Counters of the wake list (feature `wakecount`, measuring builds only): per class of world (one copy, copies on shared
//! lanes) the ticks, what the full walk of each loop visits and what the wake list visits. Written by a measuring build's caller.
use crate::world::World;
use std::sync::atomic::{AtomicU64, Ordering};

const NAMES: [&str; 18] = [
    "ticks", "finish_full", "finish_visits", "finish_due_ticks", "wakes_full", "wakes_visits", "updates",
    // updates with no change of phase and nothing moved, by the phase they stood in
    "upd_idle_IDLE", "upd_idle_PICKUP", "upd_idle_SWING", "upd_idle_DROP", "upd_idle_TARGET_FULL", "upd_idle_WAITING_FOR_SINK",
    "upd_idle_DISABLED",
    // machines visited, and of them with the status kept, not working, nothing placed
    "machines_full", "machines_visits", "machines_idle",
    // machine visits that left the machine and its target as they stood (every field equal)
    "machines_still",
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

pub fn finish_visit(world: &World) {
    add(world, 2, 1);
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

/// Every counter, a line each: class, name, count; into `<folder>/wakecount.tsv`
pub fn print(folder: &std::path::Path) {
    let mut text = String::new();
    for (c, class) in ["one", "copies"].iter().enumerate() {
        for (k, name) in NAMES.iter().enumerate() {
            text.push_str(&format!("{class}\t{name}\t{}\n", COUNTS[c * N + k].load(Ordering::Relaxed)));
        }
    }
    std::fs::write(folder.join("wakecount.tsv"), text).expect("write wakecount.tsv");
}
