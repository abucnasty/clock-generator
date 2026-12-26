//! Belts and their lanes: flat arrays of the World, each part catching up to a tick
//! only when asked, at the call sites where the TypeScript asks (`advance_to`). Positions are in 1/256 tile, whole numbers
//! held in doubles; speeds 8, 16, 24 or 32 a tick. Every double operation is in the TypeScript's order.
//! TypeScript: state/lane-traffic.ts, backpressure-pickup-lane.ts, belt-pickup-lane.ts, belt-line-motion.ts,
//! belt-pickup-arm.ts; simulation/components/belt-lane.ts; simulation/archetypes/transport-belt.ts.
#![forbid(unsafe_code)]

pub(crate) mod output_belt;
pub(crate) mod output_belt_hands;
pub(crate) mod shared_lane;
mod pickup_geometry;
mod turning_arm;
#[cfg(test)]
pub(crate) mod recorded_landings;
pub use pickup_geometry::{PickupRadius, RadiusTable};
pub use turning_arm::{TurningArm, ADDED_TURN, PART_HAND_WAIT};

use crate::keys::word;
use crate::world::repeat_key::{inventory_words_with, json_word};
use crate::output_belt::OutputBelt;
use crate::shared_lane::SharedLane;
use crate::world::{Inventory, Item};

/// The room one stack takes on a lane, and how far behind its spot a stack lands at most (lane-traffic.ts)
pub(crate) const STACK_SPACING: f64 = 64.0;
pub(crate) const DROP_REACH: f64 = 64.0;
pub(crate) const OPEN_LANE_TAIL: f64 = 128.0;

/// A belt: its constant inventory, its supply gate (by item: withheld, refused) and its lanes (indices into `lanes`)
#[derive(Debug, Clone)]
pub struct Belt {
    pub inventory: Inventory,
    pub withheld: Vec<bool>,
    pub refused: Vec<bool>,
    pub lanes: Vec<usize>,
}

/// One lane: what it carries (none on an empty lane), its shared traffic (an index into `traffics`) and whether it moves
#[derive(Debug, Clone)]
pub struct Lane {
    pub item: Option<Item>,
    pub stack_size: f64,
    pub shared: usize,
    pub motion: Motion,
}

/// Stacks put down on a lane (LaneTraffic): positions in the order kept, the tick they stand at
#[derive(Debug, Clone)]
pub struct Traffic {
    pub positions: Vec<f64>,
    pub tick: i64,
    pub last_spot_units: f64,
    pub speed: f64,
    /// The downstream limit in 1/256 tile for a lane with a configured straight end
    pub end_units: Option<f64>,
    /// An OutputBeltDrop (output-belt-run.ts 186-228): its number on the output belt, where its stacks go instead; its
    /// own fields above stay as built
    pub output_drop: Option<i64>,
}

/// The most stacks that drops can leave on `span` units of a lane, for the raw record's room. A stack can land any distance
/// ahead of the one behind it, but closer than a step only where it stands a spacing behind the next one, and no stack fits
/// between those two. Together the two gaps hold more than two steps, so only the front stack can add one to the count of a
/// stack each step.
pub(crate) fn most_stacks(span: f64, speed: f64) -> usize {
    ((span / speed.min(STACK_SPACING)).ceil() as usize).saturating_add(2)
}

fn sort_descending(values: &mut [f64]) {
    // the TypeScript's (a, b) => b - a, a stable sort as V8's
    values.sort_by(|a, b| b.partial_cmp(a).expect("a lane position is NaN"));
}

impl Traffic {
    pub fn new(speed: f64) -> Self {
        Self { positions: vec![], tick: 0, last_spot_units: f64::NEG_INFINITY, speed, end_units: None, output_drop: None }
    }

    pub(crate) fn spot_units(&self, spot_ticks: f64) -> f64 {
        (spot_ticks * self.speed).round()
    }

    pub fn register_spot(&mut self, spot_ticks: f64) {
        self.last_spot_units = libm::fmaximum(self.last_spot_units, self.spot_units(spot_ticks));
    }

    /// Puts one stack down at the spot in this tick if there is room for it
    pub fn try_place(&mut self, tick: i64, spot_ticks: f64) -> bool {
        match self.landing_at(tick, spot_ticks) {
            None => false,
            Some(landing) => {
                self.positions.push(landing);
                true
            }
        }
    }

    pub fn has_room(&mut self, tick: i64, spot_ticks: f64) -> bool {
        self.landing_at(tick, spot_ticks).is_some()
    }

    /// The game's rule for one transport line, after the lane moved in this tick: a stack lands a step past the spot, or a
    /// spacing behind the next stack at or past the spot. It does not land where a stack stands from that place up to the
    /// spot, both included. How near a stack further behind stands does not count.
    fn landing_at(&mut self, tick: i64, spot_ticks: f64) -> Option<f64> {
        let spot = self.spot_units(spot_ticks);
        self.last_spot_units = libm::fmaximum(self.last_spot_units, spot);
        self.advance_to(tick);
        // the two neighbors of the spot, whatever the order of the stacks put down in this tick
        let (mut ahead, mut behind) = (f64::INFINITY, f64::NEG_INFINITY);
        for &p in &self.positions {
            if p >= spot { ahead = ahead.min(p) } else { behind = behind.max(p) }
        }
        let end = self.end_units.unwrap_or(f64::INFINITY);
        let landing = libm::fminimum(libm::fminimum(spot + self.speed, end), ahead - STACK_SPACING);
        let in_the_way = ahead == spot || behind >= landing;
        let leaves_last_tile = self.end_units.is_some_and(|end| spot >= end - 256.0 && landing < end - 256.0);
        if in_the_way || leaves_last_tile {
            None
        } else {
            Some(landing)
        }
    }

    pub fn advance_to(&mut self, tick: i64) {
        assert!(tick >= self.tick, "Output lane traffic cannot move backwards in time");
        let travel = (tick - self.tick) as f64 * self.speed;
        if travel == 0.0 {
            return;
        }
        if self.positions.is_empty() {
            self.tick = tick;
            return;
        }
        let mut limit = self.end_units.unwrap_or(f64::INFINITY);
        if !self.positions.windows(2).all(|pair| pair[0] >= pair[1]) {
            sort_descending(&mut self.positions);
        }
        for p in self.positions.iter_mut() {
            let full = *p + travel;
            let moved = full.min(limit).max(*p);
            // Preserve IEEE maximum/minimum for signed zero and exceptional inputs.
            let moved = if moved == 0.0 || full.is_nan() || limit.is_nan() {
                libm::fmaximum(*p, libm::fminimum(full, limit))
            } else {
                moved
            };
            limit = moved - STACK_SPACING;
            *p = moved;
        }
        if self.end_units.is_none() {
            let last = self.last_spot_units + OPEN_LANE_TAIL;
            self.positions.retain(|&p| p <= last);
        }
        self.tick = tick;
    }
}

/// A hand's reach on one lane (the BeltPickupStock interface): a dead end under backpressure, or a moving stream
#[derive(Debug, Clone)]
pub enum Stock {
    /// BackpressurePickupLane: (position, count) stacks, a fixed number of them
    Backpressure { stock: Vec<(f64, f64)>, speed: f64, length: f64, stack_size: f64, head_offset: f64, tick: i64, last_take_tick: f64 },
    /// BeltPickupLane: the counts of the stacks taken from, by stack id, in the order first written
    Moving { remaining: Vec<(f64, f64)>, speed: f64, length: f64, stack_size: f64, phase: f64, last_take_tick: f64 },
    /// SharedLaneReach: a stretch of a shared lane (an index into `shared_lanes`) from `edge - length` to `edge`
    Reach { lane: usize, edge: f64, length: f64, last_take_tick: f64 },
    /// A lane that holds only the stacks it was given and fed (a replay of a game recording, or the other lane of a belt
    /// whose producer lane is shared, which the build makes empty):
    /// (position, count) stacks in ascending position, counted down to 0 at the lane's end. Each tick a stack moves
    /// `speed` towards the end, never closer than a stack's spacing to the one ahead; a dead end stops the first at 0,
    /// an open end lets a stack that passes 0 leave. The hand reaches the stacks before `length`
    Fed { stacks: Vec<(f64, f64)>, speed: f64, length: f64, dead_end: bool, tick: i64, seeded_at: i64, last_take_tick: f64 },
}

/// The standing stacks of a backpressure or a fed stock, (position, count) in ascending position, and what sets the two
/// apart: a backpressure stock puts a full stack at its tail for each one emptied and keys its head offset first
struct Standing<'a> {
    stacks: &'a mut Vec<(f64, f64)>,
    length: f64,
    last_take_tick: &'a mut f64,
    refill: Option<f64>,
}

/// The next stack a hand reaches: its place in the stock (an index, or the bits of a moving stock's stack id), its position and count
#[derive(Clone, Copy)]
pub struct Reached {
    at: u64,
    pub position: f64,
    count: f64,
}

impl Stock {
    pub fn has_taken_at(&self, tick: i64) -> bool {
        match self {
            Stock::Backpressure { last_take_tick, .. } | Stock::Moving { last_take_tick, .. } | Stock::Reach { last_take_tick, .. }
            | Stock::Fed { last_take_tick, .. } => {
                *last_take_tick == tick as f64
            }
        }
    }

    /// The next reachable stack with its place, for `take_reached` in the same tick; the stock moves to the tick
    pub fn reached(&mut self, tick: i64, shared: &mut [SharedLane]) -> Option<Reached> {
        match self {
            Stock::Reach { lane, edge, length, .. } => {
                let lane = &mut shared[*lane];
                lane.advance_to(tick);
                lane.reachable(*edge, *length).map(|index| Reached { at: index as u64, position: *edge - lane.stacks[index].0, count: lane.stacks[index].1 })
            }
            Stock::Moving { .. } => self.candidate(tick).map(|(id, position, count)| Reached { at: id.to_bits(), position, count }),
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
                let standing = self.standing_mut();
                let index = standing.stacks.iter().rposition(|s| s.0 < standing.length)?;
                let (position, count) = standing.stacks[index];
                Some(Reached { at: index as u64, position, count })
            }
        }
    }

    /// Takes up to `capacity` from the stack `reached` gave in this tick, in which nothing was taken yet
    fn take_reached(&mut self, tick: i64, stack: Reached, capacity: f64, shared: &mut [SharedLane]) -> f64 {
        debug_assert!(!self.has_taken_at(tick), "one stack a tick");
        if capacity <= 0.0 {
            return 0.0;
        }
        match self {
            Stock::Reach { lane, last_take_tick, .. } => {
                *last_take_tick = tick as f64;
                shared[*lane].take_at(stack.at as usize, capacity)
            }
            Stock::Moving { .. } => self.take_moving(tick, f64::from_bits(stack.at), stack.count, capacity),
            Stock::Backpressure { .. } | Stock::Fed { .. } => self.take_standing(tick, stack.at as usize, capacity),
        }
    }

    /// Every stack in reach that holds items, (position, count), from the lane's end upstream, into `out`
    pub fn stacks_with(&mut self, tick: i64, shared: &mut [SharedLane], out: &mut Vec<(f64, f64)>) {
        out.clear();
        match self {
            Stock::Reach { lane, edge, length, .. } => {
                let lane = &mut shared[*lane];
                lane.advance_to(tick);
                let low = *edge - *length;
                out.extend(lane.stacks.iter().filter(|s| s.0 > low && s.0 <= *edge).map(|s| (*edge - s.0, s.1)));
            }
            Stock::Moving { .. } => out.extend(self.moving_snapshot(tick)),
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
                let standing = self.standing_mut();
                out.extend(standing.stacks.iter().filter(|s| s.0 < standing.length).copied());
            }
        }
    }

    /// The stack in reach that stood at `before` in the last update, as (position, count): a stack moves at most half a
    /// stack's spacing an update
    pub fn moved_from(&mut self, tick: i64, before: f64, shared: &mut [SharedLane]) -> Option<(f64, f64)> {
        let mut reach = Vec::new();
        self.stacks_with(tick, shared, &mut reach);
        reach.into_iter().find(|s| s.0 <= before + 1e-6 && s.0 >= before - 32.5)
    }

    /// Takes up to `capacity` from the stack in reach at `position` (one `stacks_with` gave at this tick); nothing where
    /// the stock was taken from in this tick or no stack stands there. The checks come before the stock moves to the tick
    pub fn take_from_with(&mut self, tick: i64, position: f64, capacity: f64, shared: &mut [SharedLane]) -> f64 {
        if self.has_taken_at(tick) || capacity <= 0.0 {
            return 0.0;
        }
        match self {
            Stock::Reach { lane, edge, length, last_take_tick } => {
                let lane = &mut shared[*lane];
                lane.advance_to(tick);
                let low = *edge - *length;
                let Some(index) = lane.stacks.iter().position(|s| s.0 > low && s.0 <= *edge && *edge - s.0 == position) else { return 0.0 };
                *last_take_tick = tick as f64;
                lane.take_at(index, capacity)
            }
            Stock::Moving { speed, phase, .. } => {
                let id = ((position + tick as f64 * *speed - *phase) / 64.0).round();
                let count = self.moving_count(id);
                self.take_moving(tick, id, count, capacity)
            }
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
                let standing = self.standing_mut();
                let Some(index) = standing.stacks.iter().position(|s| s.0 < standing.length && s.0 == position) else { return 0.0 };
                self.take_standing(tick, index, capacity)
            }
        }
    }

    /// The next reachable stack of a stock that stands alone (not a reach)
    pub fn peek(&mut self, tick: i64) -> Option<(f64, f64)> {
        match self {
            Stock::Reach { .. } => panic!("a reach is asked through reached"),
            Stock::Moving { .. } => self.candidate(tick).map(|(_, position, count)| (position, count)),
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
                let standing = self.standing_mut();
                standing.stacks.iter().rev().find(|s| s.0 < standing.length).copied()
            }
        }
    }

    /// Takes up to `capacity` from the stack furthest upstream in reach; the stock moves to the tick before the checks
    pub fn take(&mut self, tick: i64, capacity: f64) -> f64 {
        match self {
            Stock::Reach { .. } => panic!("a reach is taken from through take_reached"),
            Stock::Moving { .. } => {
                if self.has_taken_at(tick) || capacity <= 0.0 {
                    return 0.0;
                }
                let Some((id, _, count)) = self.candidate(tick) else { return 0.0 };
                self.take_moving(tick, id, count, capacity)
            }
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
                let standing = self.standing_mut();
                if *standing.last_take_tick == tick as f64 || capacity <= 0.0 {
                    return 0.0;
                }
                let Some(index) = standing.stacks.iter().rposition(|s| s.0 < standing.length) else { return 0.0 };
                self.take_standing(tick, index, capacity)
            }
        }
    }

    fn advance_with(&mut self, tick: i64, shared: &mut [SharedLane]) {
        let now = tick as f64;
        match self {
            Stock::Moving { remaining, speed, phase, .. } => {
                let first = ((now * *speed - *phase) / 64.0).ceil();
                remaining.retain(|e| e.0 >= first);
            }
            // SharedLaneReach.stateKey: the lane brought up to the tick; its words are keyed once by `lanes_key_into`
            Stock::Reach { lane, .. } => {
                shared[*lane].advance_to(tick);
            }
            Stock::Backpressure { .. } | Stock::Fed { .. } => {
                self.advance_to(tick);
            }
        }
    }

    /// `stateKey(tick)` (backpressure-pickup-lane.ts 58-61, belt-pickup-lane.ts 78-83): a backpressure stock brought up
    /// to the tick, a moving one rid of the stacks that have passed (`forgetPassed`), then their words
    #[cfg(test)]
    fn key_into(&mut self, tick: i64, shared: &mut [SharedLane], out: &mut Vec<u64>, word: fn(f64) -> u64) -> Result<(), String> {
        self.advance_with(tick, shared);
        self.key_into_advanced(tick, out, word)
    }

    fn key_into_advanced(&self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64) -> Result<(), String> {
        let now = tick as f64;
        match self {
            Stock::Moving { remaining, speed, phase, last_take_tick, .. } => {
                let first = ((now * *speed - *phase) / 64.0).ceil();
                let mut holes: Vec<_> = remaining.iter().copied().filter(|e| e.0 >= first).collect();
                holes.sort_by(|a, b| a.0.partial_cmp(&b.0).expect("a stack id is NaN"));
                out.extend([word(((now * *speed - *phase) % 64.0 + 64.0) % 64.0), (*last_take_tick == now) as u64, holes.len() as u64]);
                out.extend(holes.iter().flat_map(|h| [word(h.0 - first), word(h.1)]));
            }
            Stock::Reach { last_take_tick, .. } => {
                out.push((*last_take_tick == now) as u64);
            }
            Stock::Backpressure { stock, head_offset, last_take_tick, .. } => {
                out.push(word(*head_offset));
                out.extend([(*last_take_tick == now) as u64, stock.len() as u64]);
                out.extend(stock.iter().flat_map(|s| [word(s.0), word(s.1)]));
            }
            Stock::Fed { stacks, last_take_tick, .. } => {
                out.extend([(*last_take_tick == now) as u64, stacks.len() as u64]);
                out.extend(stacks.iter().flat_map(|s| [word(s.0), word(s.1)]));
            }
        }
        Ok(())
    }

    /// The standing stacks of a backpressure or a fed stock, as they stand (no move to a tick)
    fn standing_mut(&mut self) -> Standing<'_> {
        match self {
            Stock::Backpressure { stock, length, stack_size, last_take_tick, .. } => {
                Standing { stacks: stock, length: *length, last_take_tick, refill: Some(*stack_size) }
            }
            Stock::Fed { stacks, length, last_take_tick, .. } => Standing { stacks, length: *length, last_take_tick, refill: None },
            Stock::Moving { .. } | Stock::Reach { .. } => unreachable!("only a backpressure or a fed stock has standing stacks"),
        }
    }

    /// Takes up to `capacity` from the standing stack at `index`: an emptied stack leaves, and a backpressure stock puts a
    /// full one at its tail
    fn take_standing(&mut self, tick: i64, index: usize, capacity: f64) -> f64 {
        let Standing { stacks, last_take_tick, refill, .. } = self.standing_mut();
        let taken = libm::fminimum(stacks[index].1, capacity);
        stacks[index].1 -= taken;
        *last_take_tick = tick as f64;
        if stacks[index].1 == 0.0 {
            stacks.remove(index);
            if let Some(stack_size) = refill {
                let tail = stacks[stacks.len() - 1].0 + 64.0;
                stacks.push((tail, stack_size));
            }
        }
        taken
    }

    /// BackpressurePickupLane.advanceTo: the head clamps at its offset, each follower 64 behind its place
    fn advance_to(&mut self, tick: i64) {
        if let Stock::Fed { stacks, speed, dead_end, tick: at, .. } = self {
            assert!(tick >= *at, "A fed lane cannot move backwards in time");
            for _ in *at..tick {
                let mut ahead = if *dead_end { -STACK_SPACING } else { f64::NEG_INFINITY };
                for s in stacks.iter_mut() {
                    s.0 = libm::fminimum(s.0, libm::fmaximum(s.0 - *speed, ahead + STACK_SPACING));
                    ahead = s.0;
                }
                stacks.retain(|s| s.0 >= 0.0);
            }
            *at = tick;
            return;
        }
        let Stock::Backpressure { stock, speed, head_offset, tick: at, .. } = self else { return };
        assert!(tick >= *at, "Backpressure pickup stock cannot move backwards in time");
        let travel = (tick - *at) as f64 * *speed;
        if travel == 0.0 {
            return;
        }
        for (index, s) in stock.iter_mut().enumerate() {
            s.0 = libm::fmaximum(s.0 - travel, *head_offset + index as f64 * 64.0);
        }
        *at = tick;
    }

    /// Puts one stack on a fed lane at a position, at the lane's own tick; false, and nothing put, where another stack
    /// stands closer than a stack's spacing
    pub fn feed(&mut self, position: f64, count: f64) -> Result<bool, String> {
        let Stock::Fed { stacks, .. } = self else { return Err("a feed of a lane that is not fed".into()) };
        if stacks.iter().any(|s| (s.0 - position).abs() < STACK_SPACING) {
            return Ok(false);
        }
        let at = stacks.iter().position(|s| s.0 > position).unwrap_or(stacks.len());
        stacks.insert(at, (position, count));
        Ok(true)
    }

    /// Every stack of a fed lane at the tick, (position, count), from the lane's end upstream
    pub fn fed_line(&mut self, tick: i64) -> Result<Vec<(f64, f64)>, String> {
        if !matches!(self, Stock::Fed { .. }) {
            return Err("the line of a lane that is not fed".into());
        }
        self.advance_to(tick);
        let Stock::Fed { stacks, .. } = self else { unreachable!() };
        Ok(stacks.clone())
    }

    /// BeltPickupLane.snapshot (belt-pickup-lane.ts 39-47) of a moving stock: the stacks that have passed forgotten, then
    /// each stack from the first to the last the reach holds at the tick that holds items, (position, count), first to last
    pub fn moving_snapshot(&mut self, tick: i64) -> Vec<(f64, f64)> {
        let (first, last, position) = self.moving_window(tick);
        let mut stacks = Vec::new();
        let mut id = first;
        while id <= last {
            let count = self.moving_count(id);
            if count > 0.0 {
                stacks.push((position(id), count));
            }
            id += 1.0;
        }
        stacks
    }

    /// BeltPickupLane.candidate: (id, position, count) of the stack nearest the end of the reach that holds items
    fn candidate(&mut self, tick: i64) -> Option<(f64, f64, f64)> {
        let (first, last, position) = self.moving_window(tick);
        let mut id = last;
        while id >= first {
            let count = self.moving_count(id);
            if count > 0.0 {
                return Some((id, position(id), count));
            }
            id -= 1.0;
        }
        None
    }

    /// A moving stock at the tick: the stacks that have passed forgotten (`forgetPassed`), then the first and the last
    /// stack id the reach holds, and the position of a stack id
    fn moving_window(&mut self, tick: i64) -> (f64, f64, impl Fn(f64) -> f64 + use<>) {
        let Stock::Moving { remaining, speed, length, phase, .. } = self else { panic!("a moving stock's stacks asked of another") };
        let travelled = tick as f64 * *speed;
        let first = ((travelled - *phase) / 64.0).ceil();
        remaining.retain(|e| e.0 >= first);
        let last = ((travelled - *phase + *length) / 64.0).ceil() - 1.0;
        let phase = *phase;
        (first, last, move |id: f64| phase + id * 64.0 - travelled)
    }

    /// The count left in a moving stock's stack `id`: what a take left of it, else a full stack
    fn moving_count(&self, id: f64) -> f64 {
        let Stock::Moving { remaining, stack_size, .. } = self else { unreachable!() };
        remaining.iter().find(|e| e.0 == id).map_or(*stack_size, |e| e.1)
    }

    /// Takes up to `capacity` of the `count` in a moving stock's stack `id`, the rest kept by its id; nothing taken marks
    /// no take
    fn take_moving(&mut self, tick: i64, id: f64, count: f64, capacity: f64) -> f64 {
        let Stock::Moving { remaining, last_take_tick, .. } = self else { unreachable!() };
        let taken = libm::fminimum(count, capacity);
        if taken <= 0.0 {
            return 0.0;
        }
        match remaining.iter_mut().find(|e| e.0 == id) {
            Some(entry) => entry.1 = count - taken,
            None => remaining.push((id, count - taken)),
        }
        *last_take_tick = tick as f64;
        taken
    }
}

/// Whether a belt line is moving (BeltLineMotion): kept only once a hand tracks it
#[derive(Debug, Clone)]
pub struct Motion {
    pub tracked: bool,
    pub speed: f64,
    pub gap: f64,
    pub moving: bool,
    pub at: i64,
}

impl Motion {
    pub fn taken(&mut self, tick: i64, stacks: f64) {
        if !self.tracked || stacks <= 0.0 {
            return;
        }
        self.advance_to(tick);
        self.gap += stacks * STACK_SPACING;
        self.moving = true;
    }

    pub fn moving_at(&mut self, tick: i64) -> bool {
        self.advance_to(tick);
        self.moving
    }

    fn advance_to(&mut self, tick: i64) {
        assert!(tick >= self.at, "A belt line cannot move backwards in time");
        let ticks = (tick - self.at) as f64;
        self.at = tick;
        if ticks == 0.0 || !self.moving {
            return;
        }
        self.moving = ticks <= (self.gap / self.speed).ceil();
        self.gap = libm::fmaximum(0.0, self.gap - ticks * self.speed);
    }
}

#[cfg(test)]
#[test]
fn tracked_express_belt_gaps_that_round_to_the_same_tick_stay_distinct() {
    let key = |gap| {
        let mut belts = Belts::default();
        belts.lanes.push(Lane {
            item: Some(0), stack_size: 1.0, shared: 0,
            motion: Motion { tracked: true, speed: 24.0, gap, moving: true, at: 0 },
        });
        let mut words = Vec::new();
        belts.key_into(1, &mut words).unwrap();
        words
    };
    assert_ne!(key(64.0), key(56.0)); // At tick 1 the gaps are 40 and 32 units.
}

impl Lane {
    /// BeltLane.take of the stack in reach: a take that empties it sets a tracked line moving
    pub fn take(&mut self, stock: &mut Stock, shared: &mut [SharedLane], tick: i64, stack: Reached, limit: f64) -> f64 {
        let taken = stock.take_reached(tick, stack, limit, shared);
        if self.motion.tracked && taken > 0.0 && taken == stack.count {
            self.motion.taken(tick, 1.0);
        }
        taken
    }

    /// `take` from the stack at `position` and of `count` items (a turning arm's stack)
    pub fn take_from(&mut self, stock: &mut Stock, shared: &mut [SharedLane], tick: i64, position: f64, count: f64, limit: f64) -> f64 {
        let taken = stock.take_from_with(tick, position, limit, shared);
        if self.motion.tracked && taken > 0.0 && taken == count {
            self.motion.taken(tick, 1.0);
        }
        taken
    }

    /// BeltLane.movingAt: false where the motion is not kept
    pub fn moving_at(&mut self, tick: i64) -> bool {
        self.motion.tracked && self.motion.moving_at(tick)
    }
}

/// The pickup arm of a calibrated inserter (BeltPickupArm): its reach moves by `extension` a tick towards its target
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Arm {
    pub extension: f64,
    pub radius: Option<f64>,
    pub last_move_tick: f64,
    /// The stack a hand is still on its way to: (lane index, its position at `last_move_tick`). Every move ends it
    /// (`try_collect`), and who moved the arm sets it again; `went_for` reads it.
    pub lock: Option<(usize, f64)>,
}

impl Arm {
    /// The stack the arm went for at `tick`. In an update in which it does not move, as when the belt's supply is
    /// withheld, it gives its stack up.
    pub fn went_for(&self, tick: i64) -> Option<(usize, f64)> {
        self.lock.filter(|_| self.last_move_tick == tick as f64)
    }

    pub fn try_collect(&mut self, tick: i64, target: f64, new_hand: bool) -> bool {
        self.lock = None;
        let now = tick as f64;
        let Some(mut radius) = self.radius.filter(|_| !new_hand) else {
            self.radius = Some(target);
            self.last_move_tick = now;
            return true;
        };
        assert!(now >= self.last_move_tick, "Pickup arm cannot move backwards in time");
        if self.last_move_tick != now {
            let travel = self.extension;
            radius += libm::fmaximum(-travel, libm::fminimum(travel, target - radius));
            self.radius = Some(radius);
            self.last_move_tick = now;
        }
        if (target - radius).abs() > self.extension + 1e-9 {
            return false;
        }
        self.radius = Some(target);
        true
    }
}

/// The belt parts of a world, in the exporter's flat order
#[derive(Debug, Clone, Default)]
pub struct Belts {
    pub belts: Vec<Belt>,
    pub lanes: Vec<Lane>,
    pub traffics: Vec<Traffic>,
    pub stocks: Vec<Stock>,
    /// The lanes the copies share (a copies world only), which the reaches among `stocks` take from
    pub shared_lanes: Vec<SharedLane>,
    /// Record slots the exporter fixed for what varies in length: a traffic's positions, each stock's entries, each
    /// shared lane's stacks, line list, takes and puts of a tick
    pub traffic_cap: usize,
    pub stock_caps: Vec<usize>,
    pub shared_caps: Vec<SharedCaps>,
    /// The output belt run the OutputBeltDrops put on (world/belts/output_belt.rs), if the build has one
    pub output_belt: Option<OutputBelt>,
    /// The pickup arms' waits for their travel (the trace's `arm_travel` waits of BeltHandPickup.takeFromBelt), (inserter,
    /// tick) in the order made: kept only where a part request asks for them (part.rs `watch_arm`), never in a run
    pub arm_waits: Option<Vec<(usize, i64)>>,
    /// The stacks the inserters put down on belts, in the order made: kept only where a part request asks for them
    /// (part.rs `watch_drops`), never in a run
    pub drop_log: Option<Vec<DropPut>>,
}

/// One stack an inserter put down on a belt
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DropPut {
    pub inserter: usize,
    pub tick: i64,
    /// The lane of the belt, from 1 in the config's order
    pub lane: usize,
    /// Where the stack landed on a lane's own traffic, in 1/256 tile along it; none on an output belt run
    pub landing: Option<f64>,
    pub count: f64,
}

impl Belts {
    /// The belts' part of a state key (`TransportBelt.stateKey(tick)` of every belt, as the keys are
    /// ported"): each belt's inventory and gate, every traffic, every stock, every lane's motion. Taking it changes what
    /// the TypeScript's does: every traffic and backpressure stock brought up to the tick, every moving stock's passed
    /// stacks forgotten, every tracked motion brought up to the tick. Each part changes only itself, so the order is free;
    /// the structure is fixed for a run, so this order splits states as the text's does.
    pub fn key_into(&mut self, tick: i64, out: &mut Vec<u64>) -> Result<(), String> {
        self.key_into_with(tick, out, word, json_word)
    }

    pub(crate) fn advance_to(&mut self, tick: i64) {
        for t in &mut self.traffics {
            if t.output_drop.is_some() {
                self.output_belt.as_mut().expect("an output belt drop without its run").advance_to(tick);
                break;
            }
        }
        for t in &mut self.traffics {
            if t.output_drop.is_none() {
                t.advance_to(tick);
            }
        }
        for s in &mut self.stocks {
            s.advance_with(tick, &mut self.shared_lanes);
        }
        for l in &mut self.lanes {
            if l.motion.tracked {
                l.motion.advance_to(tick);
            }
        }
    }

    pub(crate) fn advance_lanes_to(&mut self, tick: i64) {
        for lane in &mut self.shared_lanes {
            lane.advance_to(tick);
        }
    }

    pub(crate) fn is_advanced_to(&self, tick: i64, lanes_too: bool) -> bool {
        let now = tick as f64;
        let traffics_ok = self.traffics.iter().all(|t| match t.output_drop {
            Some(_) => self.output_belt.as_ref().is_some_and(|b| b.done == tick),
            None => t.tick == tick,
        });
        let stocks_ok = self.stocks.iter().all(|s| match s {
            Stock::Backpressure { tick: at, .. } | Stock::Fed { tick: at, .. } => *at == tick,
            Stock::Reach { lane, .. } => self.shared_lanes[*lane].tick == tick,
            Stock::Moving { remaining, speed, phase, .. } => {
                let first = ((now * *speed - *phase) / 64.0).ceil();
                remaining.iter().all(|e| e.0 >= first)
            }
        });
        let motion_ok = self.lanes.iter().all(|l| !l.motion.tracked || l.motion.at == tick);
        let lanes_ok = !lanes_too || self.shared_lanes.iter().all(|l| l.tick == tick);
        traffics_ok && stocks_ok && motion_ok && lanes_ok
    }

    pub(crate) fn key_into_with(&mut self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64, inventory_word: fn(f64) -> u64) -> Result<(), String> {
        self.advance_to(tick);
        self.key_into_advanced(tick, out, word, inventory_word)
    }

    /// Caller must have already called `Belts::advance_to(tick)` so every belt part and reach lane stands at `tick`.
    pub(crate) fn key_into_advanced(&self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64, inventory_word: fn(f64) -> u64) -> Result<(), String> {
        debug_assert!(self.is_advanced_to(tick, false), "Belts::key_into_advanced called before advancing belts to tick {tick}");
        for b in &self.belts {
            inventory_words_with(&b.inventory, out, inventory_word);
            out.extend(b.withheld.iter().chain(&b.refused).map(|&x| x as u64));
        }
        // an OutputBeltDrop's key is the run's on one drop and "" on the others: the run's
        // words once, at the first drop traffic, and no words of the drop traffics' own
        let mut run_keyed = false;
        for t in &self.traffics {
            if t.output_drop.is_some() {
                if !run_keyed {
                    run_keyed = true;
                    self.output_belt.as_ref().expect("an output belt drop without its run").key_into_advanced(out);
                }
                continue;
            }
            // LaneTraffic.stateKey: 1 - position / speed, ascending
            let mut values: Vec<f64> = t.positions.iter().map(|p| 1.0 - p / t.speed).collect();
            values.sort_by(|a, b| a.partial_cmp(b).expect("a lane position is NaN"));
            out.push(values.len() as u64);
            out.extend(values.into_iter().map(word));
        }
        for s in &self.stocks {
            s.key_into_advanced(tick, out, word)?;
        }
        for l in &self.lanes {
            // The next pickup adds to the gap in belt units, before rounding it to ticks.
            if l.motion.tracked {
                out.extend([word(l.motion.gap), u64::from(l.motion.moving)]);
            }
        }
        Ok(())
    }

    /// The ordinary lane and reach timestamps describe positions already advanced to the old boundary.
    pub(crate) fn skip_warmup_ticks(&mut self, ticks: i64) {
        for traffic in &mut self.traffics {
            traffic.tick += ticks;
        }
        for lane in &mut self.shared_lanes {
            lane.tick += ticks;
        }
        for lane in &mut self.lanes {
            lane.motion.at += ticks;
        }
        for stock in &mut self.stocks {
            match stock {
                Stock::Reach { last_take_tick, .. } => *last_take_tick += ticks as f64,
                Stock::Backpressure { tick, last_take_tick, .. } | Stock::Fed { tick, last_take_tick, .. } => {
                    *tick += ticks;
                    *last_take_tick += ticks as f64;
                }
                Stock::Moving { .. } => unreachable!("a moving stock cannot replay a warm-up"),
            }
        }
    }

    /// The lanes' part of `stateKeyWithLanes` (crafting/runner/shared-lanes-key.ts): each shared lane in the rows' order,
    /// brought up to the tick and keyed (`SharedLane.key`); nothing in a world without them
    pub fn lanes_key_into(&mut self, tick: i64, out: &mut Vec<u64>) {
        self.lanes_key_into_with(tick, out, word);
    }

    pub(crate) fn lanes_key_into_with(&mut self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64) {
        self.advance_lanes_to(tick);
        self.lanes_key_into_advanced(tick, out, word);
    }

    /// Caller must have already called `Belts::advance_lanes_to(tick)` so every shared lane stands at `tick`.
    pub(crate) fn lanes_key_into_advanced(&self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64) {
        debug_assert!(self.is_advanced_to(tick, true), "Belts::lanes_key_into_advanced called before advancing shared lanes to tick {tick}");
        out.push(self.shared_lanes.len() as u64);
        for lane in &self.shared_lanes {
            lane.key_into_advanced(out, word);
        }
    }

    pub(crate) fn lanes_key_items(controls: &[u64]) -> Option<Vec<f64>> {
        let count = usize::try_from(*controls.first()?).ok()?;
        if count > controls.len() {
            return None;
        }
        let mut at = 1usize;
        let mut totals = Vec::with_capacity(count);
        for _ in 0..count {
            let (total, read) = SharedLane::key_items(&controls[at..])?;
            totals.push(total);
            at += read;
        }
        Some(totals)
    }

    /// `snapshot(tick).length === 0` of stock `s` (the stop recorder's read, shared-lane-verdict.ts 232): it brings the
    /// stock up to the tick as the snapshot does. A backpressure stock shows a stack before its length, a moving one a
    /// stack between the first and the last it reaches with items left, a reach a stack of its lane in `(edge - length, edge]`
    pub fn stock_shows_nothing(&mut self, s: usize, tick: i64) -> bool {
        match &mut self.stocks[s] {
            Stock::Reach { lane, edge, length, .. } => {
                let lane = &mut self.shared_lanes[*lane];
                lane.advance_to(tick);
                let low = *edge - *length;
                !lane.stacks.iter().any(|x| x.0 > low && x.0 <= *edge)
            }
            stock => stock.peek(tick).is_none(),
        }
    }

    /// LaneTraffic.hasRoom, or OutputBeltDrop's: the output belt's room at its number's drop tile
    pub fn traffic_has_room(&mut self, traffic: usize, tick: i64, spot_ticks: f64) -> bool {
        match self.traffics[traffic].output_drop {
            None => self.traffics[traffic].has_room(tick, spot_ticks),
            Some(at) => self.output_belt.as_mut().expect("an output belt drop without its run").has_room(at, tick),
        }
    }

    /// `LaneTraffic.tryPlace`, or OutputBeltDrop's with the hand's bookkeeping (world/belts/output_belt_hands.rs): `held` the hand's
    /// quantity before the stack leaves it, `stack` the lane's stack size
    pub fn traffic_try_place_held(&mut self, traffic: usize, tick: i64, spot_ticks: f64, held: f64, stack: f64) -> bool {
        let Some(at) = self.traffics[traffic].output_drop else { return self.traffics[traffic].try_place(tick, spot_ticks) };
        self.output_belt.as_mut().expect("an output belt drop without its run").try_place_held(traffic, at, tick, held, stack)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SharedCaps {
    pub stacks: usize,
    pub active: usize,
    pub taken_at: usize,
    pub put_on_at: usize,
}

#[cfg(test)]
mod tests {
    //! Cases mirrored from src/state/lane-traffic.test.ts, backpressure-pickup-lane.test.ts, belt-pickup-lane.test.ts,
    //! belt-line-motion.test.ts and belt-pickup-arm.test.ts. Speeds: a belt's speed / 15 * 8 (turbo 32, express 24,
    //! transport 8).
    use super::*;

    fn traffic() -> Traffic {
        Traffic::new(32.0)
    }

    fn fed(stacks: &[(f64, f64)], dead_end: bool) -> Stock {
        Stock::Fed { stacks: stacks.to_vec(), speed: 32.0, length: 256.0, dead_end, tick: 0, seeded_at: 0, last_take_tick: f64::NEG_INFINITY }
    }

    /// Every stack in reach of a stock at a tick, from the lane's end upstream
    fn in_reach(stock: &mut Stock, tick: i64, shared: &mut [SharedLane]) -> Vec<(f64, f64)> {
        let mut out = vec![(9.0, 9.0)];
        stock.stacks_with(tick, shared, &mut out);
        out
    }

    #[test]
    fn a_backed_up_lane_gives_every_standing_stack_in_reach_and_one_of_them_by_its_place() {
        // as the build makes a dead end's stock: the stacks of the reach and one upstream, 64 apart
        let stock = (0..5).map(|i| (i as f64 * 64.0, 4.0)).collect();
        let mut lane = Stock::Backpressure { stock, speed: 32.0, length: 256.0, stack_size: 4.0, head_offset: 0.0, tick: 0, last_take_tick: f64::NEG_INFINITY };
        assert_eq!(in_reach(&mut lane, 1, &mut []), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 4.0), (192.0, 4.0)]);
        assert_eq!(lane.take_from_with(1, 100.0, 4.0, &mut []), 0.0, "no stack stands there");
        assert!(!lane.has_taken_at(1));
        // a part of the stack at 64: the rest stays where it stands
        assert_eq!(lane.take_from_with(1, 64.0, 3.0, &mut []), 3.0);
        assert_eq!(lane.take_from_with(1, 128.0, 4.0, &mut []), 0.0, "one stack a tick");
        assert_eq!(in_reach(&mut lane, 2, &mut []), vec![(0.0, 4.0), (64.0, 1.0), (128.0, 4.0), (192.0, 4.0)]);
        // the rest of it: the stacks behind close up at the belt's step and a new one stands at the tail
        assert_eq!(lane.take_from_with(2, 64.0, 4.0, &mut []), 1.0);
        assert_eq!(in_reach(&mut lane, 3, &mut []), vec![(0.0, 4.0), (96.0, 4.0), (160.0, 4.0), (224.0, 4.0)]);
        assert_eq!(in_reach(&mut lane, 4, &mut []), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 4.0), (192.0, 4.0)]);
    }

    #[test]
    fn a_moving_lane_gives_every_stack_of_its_stream_in_reach_and_one_of_them_by_its_place() {
        let mut lane = Stock::Moving { remaining: vec![], speed: 32.0, length: 256.0, stack_size: 4.0, phase: 0.0, last_take_tick: f64::NEG_INFINITY };
        assert_eq!(in_reach(&mut lane, 1, &mut []), vec![(32.0, 4.0), (96.0, 4.0), (160.0, 4.0), (224.0, 4.0)]);
        // a part of the stack at 160: it moves on with the rest in it
        assert_eq!(lane.take_from_with(1, 160.0, 3.0, &mut []), 3.0);
        assert!(lane.has_taken_at(1));
        assert_eq!(lane.take_from_with(1, 224.0, 4.0, &mut []), 0.0, "one stack a tick");
        assert_eq!(in_reach(&mut lane, 2, &mut []), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 1.0), (192.0, 4.0)]);
        // the rest of it: an emptied stack is no stack of the reach
        assert_eq!(lane.take_from_with(2, 128.0, 4.0, &mut []), 1.0);
        assert_eq!(in_reach(&mut lane, 3, &mut []), vec![(32.0, 4.0), (160.0, 4.0), (224.0, 4.0)]);
        assert_eq!(lane.take_from_with(3, 96.0, 4.0, &mut []), 0.0, "nothing stands where the emptied stack would be");
    }

    #[test]
    fn a_fed_lane_gives_every_stack_in_reach_and_one_of_them_by_its_place() {
        let mut lane = fed(&[(0.0, 4.0), (64.0, 4.0), (128.0, 2.0), (400.0, 4.0)], true);
        assert_eq!(in_reach(&mut lane, 0, &mut []), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 2.0)]);
        assert_eq!(lane.take_from_with(0, 64.0, 1.0, &mut []), 1.0);
        assert_eq!(lane.take_from_with(0, 0.0, 4.0, &mut []), 0.0, "one stack a tick");
        assert_eq!(lane.take_from_with(1, 64.0, 16.0, &mut []), 3.0);
        assert_eq!(in_reach(&mut lane, 1, &mut []), vec![(0.0, 4.0), (128.0, 2.0)], "nothing takes an emptied stack's place");
    }

    #[test]
    fn a_reach_of_a_shared_lane_gives_its_stacks_counted_from_its_downstream_edge() {
        use crate::shared_lane::{Ratio, SharedLaneArgs};
        // a dead end 4 tiles long, full: stacks 64 apart from its end at 1024
        let supply = Ratio { numerator: 120.0, denominator: 1.0 };
        let mut shared = [SharedLane::new(SharedLaneArgs { speed: 32.0, stack_size: 4.0, supply, infinite_end: None, length_tiles: 4.0, feeders: vec![], cuts_tiles: None })];
        // the tile from 512 to 768
        let mut reach = Stock::Reach { lane: 0, edge: 768.0, length: 256.0, last_take_tick: f64::NEG_INFINITY };
        assert_eq!(in_reach(&mut reach, 1, &mut shared), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 4.0), (192.0, 4.0)]);
        assert_eq!(reach.take_from_with(1, 128.0, 3.0, &mut shared), 3.0);
        assert_eq!(reach.take_from_with(1, 192.0, 4.0, &mut shared), 0.0, "one stack a tick");
        assert_eq!(reach.take_from_with(2, 100.0, 4.0, &mut shared), 0.0, "no stack stands there");
        assert_eq!(in_reach(&mut reach, 2, &mut shared), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 1.0), (192.0, 4.0)]);
        // the lane itself lost the items, for every other reach on it
        assert_eq!(shared[0].stacks.iter().find(|s| s.0 == 640.0), Some(&(640.0, 1.0)));
    }

    #[test]
    fn a_fed_lane_with_an_open_end_moves_every_stack_a_step_a_tick_and_lets_them_leave() {
        let mut lane = fed(&[(16.0, 4.0), (80.0, 4.0), (300.0, 2.0)], false);
        assert_eq!(lane.fed_line(1).unwrap(), vec![(48.0, 4.0), (268.0, 2.0)], "the stack that passes the end is gone");
        assert_eq!(lane.fed_line(3).unwrap(), vec![(204.0, 2.0)]);
        // a stack exactly at the end is still on the lane
        assert_eq!(fed(&[(32.0, 4.0)], false).fed_line(1).unwrap(), vec![(0.0, 4.0)]);
        assert_eq!(fed(&[(32.0, 4.0)], false).fed_line(2).unwrap(), vec![]);
    }

    #[test]
    fn a_fed_lane_with_a_dead_end_stops_its_first_stack_at_the_end_and_the_others_a_spacing_behind() {
        let mut lane = fed(&[(40.0, 4.0), (120.0, 4.0), (400.0, 4.0)], true);
        assert_eq!(lane.fed_line(1).unwrap(), vec![(8.0, 4.0), (88.0, 4.0), (368.0, 4.0)]);
        assert_eq!(lane.fed_line(2).unwrap(), vec![(0.0, 4.0), (64.0, 4.0), (336.0, 4.0)], "the second closes up behind the first");
        assert_eq!(lane.fed_line(20).unwrap(), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 4.0)]);
    }

    #[test]
    fn a_fed_lane_closes_a_gap_at_the_belts_step() {
        // the stack at 64 is taken: the ones behind move up 32 a tick, no further than a spacing behind the one ahead
        let mut lane = fed(&[(0.0, 4.0), (128.0, 4.0), (192.0, 4.0)], true);
        assert_eq!(lane.fed_line(1).unwrap(), vec![(0.0, 4.0), (96.0, 4.0), (160.0, 4.0)]);
        assert_eq!(lane.fed_line(2).unwrap(), vec![(0.0, 4.0), (64.0, 4.0), (128.0, 4.0)]);
    }

    #[test]
    fn a_fed_lane_gives_the_stack_furthest_upstream_in_reach_after_the_stacks_have_moved() {
        // at tick 1 the stack at 272 has moved to 240, inside the reach of 256: the stacks move before the grab
        let mut lane = fed(&[(0.0, 4.0), (64.0, 4.0), (272.0, 3.0)], true);
        assert_eq!(lane.peek(0), Some((64.0, 4.0)));
        assert_eq!(lane.take(1, 16.0), 3.0);
        assert!(lane.has_taken_at(1));
        assert_eq!(lane.take(1, 16.0), 0.0, "one stack a tick");
        assert_eq!(lane.fed_line(1).unwrap(), vec![(0.0, 4.0), (64.0, 4.0)], "an emptied stack is gone and nothing takes its place");
        // a part of a stack: the rest stays where it is
        assert_eq!(lane.take(2, 1.0), 1.0);
        assert_eq!(lane.fed_line(2).unwrap(), vec![(0.0, 4.0), (64.0, 3.0)]);
    }

    #[test]
    fn a_feed_puts_a_stack_in_its_place_and_is_refused_closer_than_a_spacing() {
        let mut lane = fed(&[(0.0, 4.0), (200.0, 4.0)], true);
        assert_eq!(lane.feed(100.0, 2.0), Ok(true));
        assert_eq!(lane.feed(150.0, 2.0), Ok(false));
        assert_eq!(lane.fed_line(0).unwrap(), vec![(0.0, 4.0), (100.0, 2.0), (200.0, 4.0)]);
        assert!(Stock::Moving { remaining: vec![], speed: 32.0, length: 256.0, stack_size: 4.0, phase: 0.0, last_take_tick: f64::NEG_INFINITY }.feed(0.0, 4.0).is_err());
    }

    #[test]
    fn ts_traffic_puts_a_lone_hand_down_at_0_1_2_and_4() {
        let mut lane = traffic();
        lane.register_spot(100.0);
        let ticks: Vec<i64> = (0..5).filter(|&t| lane.try_place(t, 100.0)).collect();
        assert_eq!(ticks, vec![0, 1, 2, 4]);
    }

    #[test]
    fn ts_traffic_makes_a_hand_wait_for_a_train_and_go_in_behind_it() {
        let mut lane = traffic();
        lane.register_spot(140.0);
        for origin in [0, 2, 4, 6] {
            assert!(lane.try_place(origin + 52, 52.0));
        }
        let ticks: Vec<i64> = (0..14).map(|i| 140 + i).filter(|&t| lane.try_place(t, 140.0)).collect();
        assert_eq!(&ticks[..4], &[146, 148, 150, 152]);
    }

    /// "forgets the stacks that have passed the last spot" (the key "-101" is 1 - position / speed: 3264)
    #[test]
    fn ts_traffic_forgets_the_stacks_that_passed_the_last_spot() {
        let mut lane = traffic();
        lane.register_spot(100.0);
        lane.try_place(0, 100.0);
        lane.advance_to(1);
        assert_eq!(lane.positions, vec![3264.0]);
        lane.advance_to(500);
        assert!(lane.positions.is_empty());
    }

    #[test]
    fn ts_traffic_forgets_by_the_last_spot_when_every_position_is_negative() {
        let mut lane = traffic();
        lane.register_spot(-752.0);
        assert!(lane.try_place(0, -752.0));
        lane.advance_to(1);
        assert_eq!(lane.positions, vec![-24000.0]); // key "751"
        lane.advance_to(10);
        assert!(lane.positions.is_empty());
    }

    /// The lane as it moved and landed stacks before it relied on their order: it sorted them each time
    fn sorted_advance(lane: &mut Traffic, tick: i64) {
        let travel = (tick - lane.tick) as f64 * lane.speed;
        if travel == 0.0 {
            return;
        }
        let mut limit = lane.end_units.unwrap_or(f64::INFINITY);
        sort_descending(&mut lane.positions);
        for p in lane.positions.iter_mut() {
            *p = libm::fmaximum(*p, libm::fminimum(*p + travel, limit));
            limit = *p - STACK_SPACING;
        }
        if lane.end_units.is_none() {
            let last = lane.last_spot_units + OPEN_LANE_TAIL;
            lane.positions.retain(|&p| p <= last);
        }
        lane.tick = tick;
    }

    fn sorted_place(lane: &mut Traffic, tick: i64, spot_ticks: f64) -> bool {
        lane.register_spot(spot_ticks);
        sorted_advance(lane, tick);
        let spot = lane.spot_units(spot_ticks);
        let mut landing = libm::fminimum(spot + lane.speed, lane.end_units.unwrap_or(f64::INFINITY));
        let mut sorted = lane.positions.clone();
        sort_descending(&mut sorted);
        if let Some(&next) = sorted.iter().rfind(|&&p| p >= spot) {
            landing = libm::fminimum(landing, next - STACK_SPACING);
        }
        let refused = sorted.iter().any(|&p| p >= landing && p <= spot) || lane.end_units.is_some_and(|end| spot >= end - 256.0 && landing < end - 256.0);
        if !refused {
            lane.positions.push(landing);
        }
        !refused
    }

    #[test]
    fn a_lane_moves_and_lands_stacks_as_one_that_sorts_them_each_time() {
        let mut seed = 0x9e37_79b9_u64;
        let mut below = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        let bits = |lane: &Traffic| (lane.positions.iter().map(|p| p.to_bits()).collect::<Vec<_>>(), lane.tick, lane.last_spot_units.to_bits());
        let (mut placed, mut refused, mut unordered) = (0, 0, 0);
        for case in 0..600 {
            let mut lane = Traffic::new([8.0, 24.0, 32.0, 0.0][case % 4]);
            // a line's end at 0 stops stacks at a zero whose sign the key of a state would show
            lane.end_units = [None, Some(0.0), Some(256.0), Some(1024.0)][case / 4 % 4];
            let mut sorted = lane.clone();
            let mut tick = 0;
            for _ in 0..120 {
                tick += below(4) as i64;
                // several hands on one lane drop at spots of their own, also in the same tick
                let spot = below(40) as f64 - 20.0;
                let landed = lane.try_place(tick, spot);
                assert_eq!(landed, sorted_place(&mut sorted, tick, spot), "case {case}, tick {tick}, spot {spot}");
                assert_eq!(bits(&lane), bits(&sorted), "case {case}, tick {tick}, spot {spot}");
                if landed { placed += 1 } else { refused += 1 }
                unordered += usize::from(lane.positions.windows(2).any(|pair| pair[0] < pair[1]));
            }
        }
        assert!(placed > 1_000 && refused > 1_000 && unordered > 100, "{placed} placed, {refused} refused, {unordered} out of order");
    }

    /// The raw record of a lane reserves room by this count: gaps of a step, and one more stack at the front
    #[test]
    fn a_lane_never_holds_more_stacks_than_its_record_has_room_for() {
        let mut seed = 0x51f1_5e0d_u64;
        let mut below = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        let mut closest = f64::INFINITY;
        for case in 0..4_000 {
            let speed = [8.0, 16.0, 24.0, 32.0][case % 4];
            let mut lane = Traffic::new(speed);
            let spots: Vec<f64> = (0..1 + below(6)).map(|_| below(1024) as f64).collect();
            spots.iter().for_each(|&spot| lane.register_spot(spot / speed));
            let (first, last) = (spots.iter().copied().fold(f64::INFINITY, f64::min), lane.last_spot_units);
            lane.end_units = [None, Some(last + 179.0)][case / 4 % 2];
            let top = lane.end_units.unwrap_or(last + OPEN_LANE_TAIL);
            let most = most_stacks(top - (first - DROP_REACH), speed);
            for tick in 0..300 {
                for &spot in &spots {
                    if below(3) > 0 { lane.try_place(tick, spot / speed); }
                }
                let mut sorted = lane.positions.clone();
                sort_descending(&mut sorted);
                let gaps: Vec<f64> = sorted.windows(2).map(|pair| pair[0] - pair[1]).collect();
                assert!(gaps.windows(2).all(|pair| pair[1] >= speed || pair[0] >= STACK_SPACING), "case {case}, tick {tick}: {sorted:?}");
                assert!(sorted.len() <= most, "case {case}, tick {tick}: {} stacks, room for {most}", sorted.len());
                closest = gaps.into_iter().fold(closest, f64::min);
            }
        }
        assert_eq!(closest, 1.0);
    }

    fn backpressure(speed: f64, length_tiles: f64, stack_size: f64) -> Stock {
        let length = length_tiles * 256.0;
        let n = (length / 64.0).ceil() as usize + 1;
        Stock::Backpressure { stock: (0..n).map(|i| (i as f64 * 64.0, stack_size)).collect(), speed, length, stack_size, head_offset: 0.0, tick: 0,
            last_take_tick: f64::NEG_INFINITY }
    }

    fn visible(s: &mut Stock, tick: i64) -> Vec<(f64, f64)> {
        s.advance_to(tick);
        let Stock::Backpressure { stock, length, .. } = s else { unreachable!() };
        stock.iter().filter(|x| x.0 < *length).copied().collect()
    }

    #[test]
    fn ts_backpressure_refill_after_a_long_pause_equals_advancing_each_tick() {
        let mut skipped = backpressure(8.0, 0.5, 4.0);
        let mut stepped = backpressure(8.0, 0.5, 4.0);
        for lane in [&mut skipped, &mut stepped] {
            let taken: Vec<f64> = (0..4).map(|t| lane.take(t, 4.0)).collect();
            assert_eq!(taken, vec![4.0, 4.0, 4.0, 0.0]);
        }
        for t in 4..=100 {
            stepped.advance_to(t);
        }
        skipped.advance_to(100);
        assert_eq!(format!("{skipped:?}"), format!("{stepped:?}"));
        assert_eq!(visible(&mut skipped, 1_000_000_000), vec![(0.0, 4.0), (64.0, 4.0)]);
    }

    #[test]
    fn ts_backpressure_partial_stacks_remain_and_one_take_a_tick() {
        let mut lane = backpressure(8.0, 0.5, 4.0);
        assert_eq!(lane.take(0, 2.0), 2.0);
        assert_eq!(visible(&mut lane, 0), vec![(0.0, 4.0), (64.0, 2.0)]);
        assert_eq!(lane.take(0, 4.0), 0.0);
        assert_eq!(lane.take(1, 4.0), 2.0);
        assert_eq!(lane.take(2, 4.0), 4.0);
    }

    #[test]
    #[should_panic(expected = "backwards in time")]
    fn ts_backpressure_refuses_to_move_backwards() {
        let mut lane = backpressure(8.0, 0.5, 4.0);
        lane.take(2, 4.0);
        lane.advance_to(1);
    }

    fn moving(speed: f64, length_tiles: f64, stack_size: f64, phase: f64) -> Stock {
        Stock::Moving { remaining: vec![], speed, length: length_tiles * 256.0, stack_size, phase: phase * 8.0, last_take_tick: f64::NEG_INFINITY }
    }

    fn grabs(lane: &mut Stock, count: usize, start: i64) -> Vec<i64> {
        let mut ticks = vec![];
        let mut tick = start;
        while tick < start + 100 && ticks.len() < count {
            if lane.take(tick, 4.0) > 0.0 {
                ticks.push(tick - start);
            }
            tick += 1;
        }
        ticks
    }

    #[test]
    fn ts_moving_reproduces_both_turbo_underground_patterns() {
        assert_eq!(grabs(&mut moving(32.0, 0.5, 4.0, 0.0), 4, 0), vec![0, 1, 3, 5]);
        assert_eq!(grabs(&mut moving(32.0, 0.5, 4.0, 4.0), 4, 0), vec![0, 1, 2, 4]);
    }

    #[test]
    fn ts_moving_takes_four_consecutive_stacks_on_a_straight_turbo_belt() {
        for phase in [0.0, 4.0] {
            assert_eq!(grabs(&mut moving(32.0, 1.0, 4.0, phase), 4, 0), vec![0, 1, 2, 3]);
        }
    }

    #[test]
    fn ts_moving_predicts_an_express_belts_non_integral_interval() {
        assert_eq!(grabs(&mut moving(24.0, 0.5, 4.0, 0.0), 4, 0), vec![0, 1, 3, 6]);
    }

    #[test]
    fn ts_moving_keeps_holes_across_a_closed_window_but_forgets_passed_stacks() {
        let mut lane = moving(32.0, 0.5, 4.0, 0.0);
        assert_eq!(grabs(&mut lane, 2, 0), vec![0, 1]);
        assert_eq!(lane.take(2, 4.0), 0.0);
        assert_eq!(lane.take(3, 4.0), 4.0);
        assert_eq!(grabs(&mut lane, 4, 20), vec![0, 1, 3, 5]);
    }

    #[test]
    fn ts_moving_no_second_grab_in_a_tick_and_keeps_a_partial_stack() {
        let mut lane = moving(8.0, 0.5, 4.0, 0.0);
        assert_eq!(lane.take(0, 2.0), 2.0);
        assert_eq!(lane.take(0, 4.0), 0.0);
        assert_eq!(lane.take(1, 4.0), 4.0);
        assert_eq!(lane.take(2, 4.0), 2.0);
    }

    fn moving_ticks(speed: f64, takes: &[(i64, f64)], to: i64) -> Vec<i64> {
        let mut m = Motion { tracked: true, speed, gap: 0.0, moving: false, at: 0 };
        let mut out = vec![];
        for tick in 0..to {
            m.taken(tick, takes.iter().find(|t| t.0 == tick).map(|t| t.1).unwrap_or(0.0));
            if m.moving_at(tick) {
                out.push(tick);
            }
        }
        out
    }

    #[test]
    fn ts_motion_moves_a_turbo_line_two_ticks_a_stack() {
        assert_eq!(moving_ticks(32.0, &[(10, 1.0)], 20), vec![10, 11, 12]);
        assert_eq!(moving_ticks(32.0, &[(0, 1.0), (1, 1.0), (2, 1.0), (3, 1.0)], 30).len(), 9);
        assert_eq!(moving_ticks(32.0, &[(0, 2.0), (1, 2.0), (2, 2.0), (3, 2.0)], 30).len(), 17);
    }

    #[test]
    fn ts_motion_closes_a_gap_at_the_belts_speed() {
        assert_eq!(moving_ticks(8.0, &[(0, 1.0)], 30).len(), 9);
        assert_eq!(moving_ticks(24.0, &[(0, 1.0)], 30).len(), 4);
    }

    #[test]
    fn ts_motion_untracked_keeps_nothing() {
        let mut m = Motion { tracked: false, speed: 32.0, gap: 0.0, moving: false, at: 0 };
        m.taken(2, 1.0);
        assert!(!m.moving_at(2));
        m.tracked = true;
        m.taken(5, 0.0);
        assert!(!m.moving_at(5));
        m.taken(6, 1.0);
        assert!(m.moving_at(6) && m.moving_at(8) && !m.moving_at(9));
    }

    #[test]
    fn ts_arm_advances_its_extension_once_a_tick() {
        let mut arm = Arm { extension: 64.0, radius: None, last_move_tick: f64::NEG_INFINITY, lock: None };
        assert!(arm.try_collect(0, 196.0, true));
        assert!(!arm.try_collect(100, 334.0, false));
        assert!(!arm.try_collect(100, 334.0, false));
        assert!(arm.try_collect(101, 334.0, false));
        assert_eq!((arm.radius, arm.last_move_tick), (Some(334.0), 101.0));
    }

    /// The arm's step is an IEEE 754-2019 minimum and maximum: with no extension the step towards a target ahead is
    /// +0, which `f64::max` leaves unspecified against -0, so an arm parked at -0 holds +0 after the tick.
    #[test]
    fn arm_step_orders_negative_zero_below_positive_zero() {
        let mut arm = Arm { extension: 0.0, radius: Some(-0.0), last_move_tick: 0.0, lock: None };
        assert!(!arm.try_collect(1, 5.0, false));
        assert!(arm.radius.is_some_and(|r| r == 0.0 && r.is_sign_positive()));
    }

    /// A spot rounds half away from zero (IEEE 754 roundToIntegralTiesToAway): -2.5 units is -3, and the largest
    /// number below a half is 0
    #[test]
    fn spot_units_round_a_half_away_from_zero() {
        let lane = traffic();
        assert_eq!(lane.spot_units(-2.5 / 32.0), -3.0);
        assert_eq!(lane.spot_units(2.5 / 32.0), 3.0);
        assert_eq!(lane.spot_units(0.49999999999999994 / 32.0), 0.0);
    }

    fn stock_tick(stock: &Stock) -> i64 {
        match stock {
            Stock::Backpressure { tick, .. } | Stock::Fed { tick, .. } => *tick,
            _ => unreachable!(),
        }
    }

    fn key(stock: &mut Stock, tick: i64) -> Vec<u64> {
        let mut out = vec![];
        stock.key_into(tick, &mut [], &mut out, word).unwrap();
        out
    }

    /// A take by place checks its capacity before the stock moves to the tick, an ordinary take after; a take of nothing
    /// marks no take. The key of a backed-up lane starts with its head offset
    #[test]
    fn a_backed_up_lane_takes_by_place_before_it_moves_and_in_order_after_it_moves() {
        let stock = (0..5).map(|i| (i as f64 * 64.0, 4.0)).collect();
        let mut lane = Stock::Backpressure { stock, speed: 32.0, length: 256.0, stack_size: 4.0, head_offset: 0.0, tick: 0, last_take_tick: f64::NEG_INFINITY };
        assert_eq!(lane.take_from_with(3, 64.0, 0.0, &mut []), 0.0);
        assert_eq!((stock_tick(&lane), lane.has_taken_at(3)), (0, false), "refused before the move");
        assert_eq!(lane.take(3, 0.0), 0.0);
        assert_eq!((stock_tick(&lane), lane.has_taken_at(3)), (3, false), "moved, then refused");
        assert_eq!(lane.take_from_with(4, 100.0, 4.0, &mut []), 0.0, "no stack stands at 100");
        assert_eq!((stock_tick(&lane), lane.has_taken_at(4)), (4, false));
        // the stack furthest upstream in reach (192): emptied, a new one stands at the tail
        assert_eq!(lane.take(4, 4.0), 4.0);
        let stacks = [(0.0, 4.0), (64.0, 4.0), (128.0, 4.0), (256.0, 4.0), (320.0, 4.0)];
        let words = [word(0.0), 1, 5].into_iter().chain(stacks.iter().flat_map(|s| [word(s.0), word(s.1)]));
        assert_eq!(key(&mut lane, 4), words.collect::<Vec<_>>());
    }

    /// The same order on a fed lane, seen by a stack fed after the refused take: it moves with the lane only where the
    /// lane did not move to the tick before it. The key of a fed lane has no head offset
    #[test]
    fn a_fed_lane_takes_by_place_before_it_moves_and_in_order_after_it_moves() {
        let mut by_place = fed(&[(0.0, 4.0), (128.0, 4.0)], true);
        assert_eq!(by_place.take_from_with(2, 0.0, 0.0, &mut []), 0.0);
        assert_eq!((stock_tick(&by_place), by_place.has_taken_at(2)), (0, false));
        assert_eq!(by_place.feed(320.0, 4.0), Ok(true));
        assert_eq!(by_place.fed_line(2), Ok(vec![(0.0, 4.0), (64.0, 4.0), (256.0, 4.0)]));

        let mut in_order = fed(&[(0.0, 4.0), (128.0, 4.0)], true);
        assert_eq!(in_order.take(2, 0.0), 0.0);
        assert_eq!((stock_tick(&in_order), in_order.has_taken_at(2)), (2, false));
        assert_eq!(in_order.feed(320.0, 4.0), Ok(true));
        assert_eq!(in_order.fed_line(2), Ok(vec![(0.0, 4.0), (64.0, 4.0), (320.0, 4.0)]));
        // 320 is out of reach: the stack at 64, emptied, leaves no stack in its place
        assert_eq!(in_order.take(2, 4.0), 4.0);
        let stacks = [(0.0, 4.0), (320.0, 4.0)];
        let words = [1, 2].into_iter().chain(stacks.iter().flat_map(|s| [word(s.0), word(s.1)]));
        assert_eq!(key(&mut in_order, 2), words.collect::<Vec<_>>());
    }

    /// A moving lane's take of nothing (no capacity, or an emptied stack's place) marks no take; the rest of each stack
    /// taken from is kept by its id, in the order first taken
    #[test]
    fn a_moving_lane_marks_no_take_where_it_takes_nothing() {
        let mut lane = Stock::Moving { remaining: vec![], speed: 32.0, length: 256.0, stack_size: 4.0, phase: 0.0, last_take_tick: f64::NEG_INFINITY };
        assert_eq!(lane.take_from_with(1, 96.0, 0.0, &mut []), 0.0);
        assert!(!lane.has_taken_at(1));
        // tick 1: id 2 stands at 96; tick 2: at 64, emptied
        assert_eq!(lane.take_from_with(1, 96.0, 4.0, &mut []), 4.0);
        assert_eq!(lane.take_from_with(2, 64.0, 4.0, &mut []), 0.0);
        assert!(!lane.has_taken_at(2));
        // the furthest upstream in reach at tick 2: id 4 at 192
        assert_eq!(lane.take(2, 4.0), 4.0);
        let Stock::Moving { remaining, .. } = &lane else { unreachable!() };
        assert_eq!(remaining, &vec![(2.0, 0.0), (4.0, 0.0)]);
    }

    /// A stack found once and then taken (`reached`, `take_reached`) against finding it again for the take, over random
    /// ticks and capacities on every kind of stock
    #[test]
    fn a_stack_found_once_is_the_stack_a_new_search_takes() {
        use crate::shared_lane::{reach_peek, reach_take, Ratio, SharedLane, SharedLaneArgs};
        let mut seed = 0x9e37_79b9u64;
        let mut next = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        let never = f64::NEG_INFINITY;
        let full = |n: usize| (0..n).map(|i| (i as f64 * 64.0, 4.0)).collect::<Vec<_>>();
        for kind in 0..4 {
            let mut taken_in_all = 0.0;
            for _ in 0..50 {
                let mut once = match kind {
                    0 => Stock::Backpressure { stock: full(5), speed: 32.0, length: 256.0, stack_size: 4.0, head_offset: 0.0, tick: 0, last_take_tick: never },
                    1 => Stock::Moving { remaining: vec![], speed: 32.0, length: 256.0, stack_size: 4.0, phase: next(64) as f64, last_take_tick: never },
                    2 => fed(&full(40), false),
                    _ => Stock::Reach { lane: 0, edge: 512.0, length: 256.0, last_take_tick: never },
                };
                let supply = Ratio { numerator: 30.0, denominator: 1.0 };
                let mut lanes = [SharedLane::new(SharedLaneArgs { speed: 32.0, stack_size: 4.0, supply, infinite_end: None, length_tiles: 4.0, feeders: vec![], cuts_tiles: None })];
                let (mut again, mut other_lanes) = (once.clone(), lanes.clone());
                let mut tick = 0;
                for _ in 0..60 {
                    tick += 1 + next(3) as i64;
                    let capacity = next(6) as f64;
                    let found = once.reached(tick, &mut lanes);
                    let (peeked, plain) = match &mut again {
                        Stock::Reach { edge, length, last_take_tick, .. } => {
                            (reach_peek(&mut other_lanes[0], *edge, *length, tick), reach_take(&mut other_lanes[0], *edge, *length, last_take_tick, tick, capacity))
                        }
                        stock => (stock.peek(tick), stock.take(tick, capacity)),
                    };
                    assert_eq!(found.map(|s| (s.position, s.count)), peeked, "kind {kind} tick {tick}");
                    let taken = found.map_or(0.0, |stack| once.take_reached(tick, stack, capacity, &mut lanes));
                    assert_eq!(taken, plain, "kind {kind} tick {tick} capacity {capacity}");
                    assert_eq!(format!("{once:?}"), format!("{again:?}"), "kind {kind} tick {tick}");
                    assert_eq!(format!("{lanes:?}"), format!("{other_lanes:?}"), "kind {kind} tick {tick}");
                    taken_in_all += taken;
                }
            }
            assert!(taken_in_all > 500.0, "kind {kind} took only {taken_in_all}");
        }
    }
}
