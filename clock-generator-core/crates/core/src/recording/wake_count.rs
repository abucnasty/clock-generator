//! The wake-ups and the inserter counters of a recorded run, counted where the recording is made (the option `wake_count`).
//!
//! The rule is the TypeScript one, which stays the reference and gives the same figures to the last bit: wake-ups.ts
//! `countKeptLists` (which lists an inserter sleeps on, and what wakes it) and inserter-counters.ts `countersOfStock`. The
//! comments there give the reasons of each step. Here the series stay runs, and what happens in a tick is a bit of a bitmap,
//! so that the count steps from event to event.
#![forbid(unsafe_code)]

use super::series::{Runs, SameValue};
use super::stock::Stock;
use crate::run::StateRepeat;
use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
use crate::ItemRef;
use serde::{Deserialize, Serialize};
use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap};

/// What the count reads of the build, which the recording does not hold
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub inserters: Vec<Counted>,
}

/// An inserter to count (inserter-counters.ts `CountedInserter`)
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Counted {
    pub inserter_id: String,
    pub source_machine_id: Option<String>,
    pub sink_machine_id: Option<String>,
    /// The machines that place their results into the chest it takes from
    #[serde(default)]
    pub source_placer_ids: Vec<String>,
    /// The machines that place their results into the container it puts into: read where each drop there wakes all
    #[serde(default)]
    pub sink_placer_ids: Vec<String>,
    /// The containers it takes from and puts into, where they can run empty or full
    #[serde(default)]
    pub source_container_id: Option<String>,
    #[serde(default)]
    pub sink_container_id: Option<String>,
    /// Whether each take and each drop there wakes all that wait, as at a car and a tank
    #[serde(default)]
    pub source_container_wakes_all: bool,
    #[serde(default)]
    pub sink_container_wakes_all: bool,
    /// The ticks its arm is away after a drop that empties its hand
    pub return_ticks: f64,
    /// The largest hand of the items it carries
    pub hand_size: f64,
    /// The most its hand holds of an item: `hand_sizes` where the item is named there, else this
    pub stack_size: f64,
    #[serde(default)]
    pub hand_sizes: Vec<(ItemRef, f64)>,
    #[serde(default)]
    pub belt_lines: Vec<BeltLine>,
}

/// A belt line an inserter takes from, and the inserters whose takes move it
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct BeltLine {
    pub line_id: String,
    pub speed: f64,
    pub stack_size: f64,
    /// The item on the line: a take of another item is one from the other line of the belt
    pub item: Option<ItemRef>,
    pub takers: Vec<String>,
    /// Whether it flows on without a stop: it is taken as moving in every tick
    pub flows: bool,
}

/// The counts over the ticks `from_tick` to `to_tick`, exclusive
#[derive(Serialize, Debug, PartialEq)]
pub struct WakeCount {
    pub from_tick: u64,
    pub to_tick: u64,
    /// The ticks of the recording counted
    pub ticks: u64,
    pub inserters: Vec<Tally>,
}

/// The counts of one inserter
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Tally {
    pub inserter_id: String,
    pub woken_at_sink: u64,
    pub woken_at_source: u64,
    pub away: u64,
    pub alarms: u64,
    pub enabled: u64,
    pub waiting: u64,
    pub working: u64,
    pub waiting_for_items: u64,
    pub waiting_for_space: u64,
    pub disabled: u64,
    pub grabs: u64,
    pub swings: u64,
    pub part_hand_swings: u64,
    pub extra_grabs: u64,
    pub switch_ons: u64,
    pub switch_offs: u64,
    pub ons_at_rest: u64,
    pub merged: u64,
}

/// One bit a tick
#[derive(Clone)]
struct Bits(Vec<u64>);

impl Bits {
    fn new(ticks: usize) -> Bits {
        Bits(vec![0; ticks / 64 + 1])
    }

    fn set(&mut self, tick: usize) {
        self.0[tick / 64] |= 1 << (tick % 64);
    }

    fn get(&self, tick: usize) -> bool {
        self.0[tick / 64] >> (tick % 64) & 1 == 1
    }

    fn or(&mut self, other: &Bits) {
        self.0.iter_mut().zip(&other.0).for_each(|(a, b)| *a |= b);
    }

    /// The bits whose tick before is not set, tick 0 left out
    fn starts(&self) -> Bits {
        let mut before = 1;
        Bits(self.0.iter().map(|&word| {
            let started = word & !(word << 1 | before);
            before = word >> 63;
            started
        }).collect())
    }

    /// Every bit also in the tick after it
    fn or_next_tick(&mut self) {
        let mut carry = 0;
        for word in &mut self.0 {
            let next = *word >> 63;
            *word |= *word << 1 | carry;
            carry = next;
        }
    }

    /// Clears tick 0 and the ticks from `to`
    fn within_run(&mut self, to: usize) {
        self.0[0] &= !1;
        if to / 64 < self.0.len() {
            self.0[to / 64] &= !(!0u64 << (to % 64));
            let from = to / 64 + 1;
            if from < self.0.len() {
                self.0[from..].fill(0);
            }
        }
    }

    /// The first bit at or after `tick`, before `to`; `to` where there is none
    fn next(&self, tick: usize, to: usize) -> usize {
        let mut at = tick / 64;
        let mut word = self.0[at] & (!0u64 << (tick % 64));
        loop {
            if word != 0 {
                return (at * 64 + word.trailing_zeros() as usize).min(to);
            }
            at += 1;
            if at * 64 >= to || at >= self.0.len() {
                return to;
            }
            word = self.0[at];
        }
    }
}

/// The ticks set in any of some bitmaps, none where there is no bitmap
fn any_of<'b>(all: impl Iterator<Item = &'b Bits>, ticks: usize) -> Option<Bits> {
    let mut any = None;
    for bits in all {
        any.get_or_insert_with(|| Bits::new(ticks)).or(bits);
    }
    any
}

/// Whether a tick is set in a bitmap that may be absent
fn within(bits: &Option<Bits>, tick: usize) -> bool {
    bits.as_ref().is_some_and(|bits| bits.get(tick))
}

/// A series as the first tick of each run and its value
struct Steps<T> {
    starts: Vec<u32>,
    values: Vec<T>,
}

impl<T: Copy + PartialEq> Steps<T> {
    fn of<S: SameValue>(runs: &Runs<S>, value: impl Fn(S) -> T) -> Steps<T> {
        let mut steps = Steps { starts: Vec::new(), values: Vec::new() };
        let mut tick = 0u32;
        for (raw, count) in runs.iter() {
            let made = value(raw);
            // equal as numbers: 0 and -0 are one run here
            if steps.values.last() != Some(&made) {
                steps.starts.push(tick);
                steps.values.push(made);
            }
            tick += count;
        }
        steps
    }

    fn index(&self, tick: usize) -> usize {
        self.starts.partition_point(|&start| start as usize <= tick) - 1
    }

    fn at(&self, tick: usize) -> T {
        self.values[self.index(tick)]
    }

    /// Each change after tick 0: its tick, the value before and after
    fn changes(&self) -> impl Iterator<Item = (usize, T, T)> + '_ {
        (1..self.starts.len()).map(|k| (self.starts[k] as usize, self.values[k - 1], self.values[k]))
    }

    /// The changes in the ticks `from` to `to`, exclusive
    fn changes_within(&self, from: usize, to: usize) -> impl Iterator<Item = (usize, T, T)> + '_ {
        let first = self.starts.partition_point(|&start| (start as usize) < from).max(1);
        (first..self.starts.len()).map(|k| (self.starts[k] as usize, self.values[k - 1], self.values[k])).take_while(move |&(tick, ..)| tick < to)
    }

    /// Each run's ticks within `from` to `to`, exclusive
    fn runs_within(&self, from: usize, to: usize) -> impl Iterator<Item = (T, usize, usize)> + '_ {
        let first = self.starts.partition_point(|&start| start as usize <= from).saturating_sub(1);
        (first..self.starts.len()).map(move |k| {
            let end = self.starts.get(k + 1).map_or(to, |&end| (end as usize).min(to));
            (self.values[k], (self.starts[k] as usize).max(from), end)
        }).take_while(|&(_, start, end)| start < end)
    }
}

/// The values of a series in the tick before and the tick asked, for ticks asked in rising order
struct Cursor<'a, T> {
    steps: &'a Steps<T>,
    at: usize,
}

impl<'a, T: Copy + PartialEq> Cursor<'a, T> {
    fn new(steps: &'a Steps<T>) -> Self {
        Cursor { steps, at: 0 }
    }

    fn pair(&mut self, tick: usize) -> (T, T) {
        let starts = &self.steps.starts;
        while starts.get(self.at + 1).is_some_and(|&start| start as usize <= tick) {
            self.at += 1;
        }
        let now = self.steps.values[self.at];
        (if starts[self.at] as usize == tick { self.steps.values[self.at - 1] } else { now }, now)
    }
}

/// What a state means to the rule
#[derive(Clone, Copy, PartialEq, Debug)]
enum Shown {
    /// Working, or a state that is on no list
    Active,
    WaitsAtSource,
    WaitsAtSink,
    Off,
}

fn shown_of(state: u8) -> Shown {
    match state {
        GAME_WAITING_FOR_SOURCE_ITEMS | GAME_WAITING_FOR_MORE_ITEMS => Shown::WaitsAtSource,
        GAME_WAITING_FOR_SPACE => Shown::WaitsAtSink,
        GAME_DISABLED => Shown::Off,
        _ => Shown::Active,
    }
}

impl Shown {
    fn waits(self) -> bool {
        matches!(self, Shown::WaitsAtSource | Shown::WaitsAtSink)
    }
}

/// The ticks a running total rose in, tick 0 left out
fn rises(totals: &Runs<f64>, length: usize) -> Bits {
    let mut rose = Bits::new(length);
    for (tick, before, after) in Steps::of(totals, |total| total).changes() {
        if after > before {
            rose.set(tick);
        }
    }
    rose
}

/// What a machine's lists are alarmed by
struct Alarms {
    /// A craft start, a fuel item taken
    input: Bits,
    /// A result placed
    output: Bits,
    fuel_put_in: Option<Bits>,
    /// Crafts finished and payouts, also in the ticks after the count
    finished: Bits,
    outputs: Vec<(usize, Steps<f64>)>,
}

/// The hand and the states of an inserter
struct Hand<'a> {
    counted: &'a Counted,
    held: Steps<f64>,
    states: &'a Runs<u8>,
    item: Steps<Option<usize>>,
    shown: Steps<Shown>,
    /// What the rule reads in place of `shown` where that hides a wait: an empty hand that the container it puts into has no
    /// room for waits there for room, also while it is shown working on its way back or waiting for source items
    waits: Option<Steps<Shown>>,
    drop_room: Option<Steps<bool>>,
    at_pickup: Steps<bool>,
    grew: Bits,
    fell: Bits,
    /// The ticks in which the hand fell to empty
    emptied: Vec<u32>,
    /// The hand it is full with, by the item's place in the recording's items
    full_at: Vec<f64>,
    /// The place of its decider in the order the deciders were built (`InserterSeries`)
    decider_build_order: Option<f64>,
    /// Its place among the members of the update list, for one that a clock switches on (`InserterSeries`)
    scheduler_place: Option<f64>,
    /// The machines at its ends, and the others that take from or put into them: places in the lists of the count
    source: Option<usize>,
    sink: Option<usize>,
    sink_takers: Vec<usize>,
    source_takers: Vec<usize>,
    source_feeders: Vec<usize>,
    /// The other takers of the belt lines it takes from, each with its place in `Recorded::emptied`
    line_takers: Vec<(usize, usize)>,
    /// The ticks in which a belt line it takes from is moving after the belt's part of the tick, and those in which the belt starts
    /// to: none where it takes from no belt that is known
    belt_moving: Option<Bits>,
    belt_started: Option<Bits>,
    /// The ticks in which another inserter took from the machine it puts into
    taken_by: Bits,
    /// The others that take from the container it puts into, and that put into the one it takes from
    room_makers: Vec<usize>,
    item_bringers: Vec<usize>,
    /// Where each take and each drop there wakes all: the others that put into the one it puts into, and that take from the one it takes from
    fellow_feeders: Vec<usize>,
    fellow_takers: Vec<usize>,
    /// The ticks in which one of those took, or put in, and in which a drill put into the container it takes from
    sink_changed: Option<Bits>,
    source_changed: Option<Bits>,
    drill_dropped: Option<Bits>,
    /// The ticks in which a machine placed a result into the container it takes from
    placed_at_source: Option<Bits>,
    /// Where each drop at the container it puts into wakes all: the drops of a drill there, and the results machines place there
    sink_drill_dropped: Option<Bits>,
    placed_at_sink: Option<Bits>,
    events: Bits,
}

impl Hand<'_> {
    /// The ticks with a result that alarms the list it waits on for items: of its machine, or of the machines that place into its container
    fn results<'h>(&'h self, alarms: &'h [Alarms]) -> Option<&'h Bits> {
        self.source.map(|machine| &alarms[machine].output).or(self.placed_at_source.as_ref())
    }

    /// What its hand grew by in a tick it grew in
    fn taken(&self, tick: usize) -> f64 {
        self.held.at(tick) - self.held.at(tick - 1)
    }

    /// The stacks of a belt line that it emptied, by tick. A take of less than a stack leaves the rest standing, and the take of that
    /// rest empties the stack. A take that leaves room in the hand emptied its stack too, also a rest from before the recording.
    /// Which stack another take is from the hand does not say: it is taken to be the rest of just that size which this inserter left,
    /// else the last one it left that has more, else a whole stack. A take of another item is one from the other line
    fn stacks_emptied(&self, line: &BeltLine, items: &[ItemRef], to_tick: usize) -> Vec<(usize, f64)> {
        let mut rests: Vec<f64> = Vec::new();
        self.held.changes().filter_map(|(tick, before, after)| {
            let taken = after - before;
            let other_item = matches!((&line.item, self.item.at(tick)), (Some(item), Some(own)) if items[own] != *item);
            if tick >= to_tick || taken <= 0.0 || other_item {
                return None;
            }
            let mut stacks = (taken / line.stack_size).floor();
            let part = taken % line.stack_size;
            if part > 0.0 {
                let known = rests.iter().rposition(|&rest| rest == part);
                let room_left = self.item.at(tick).is_some_and(|own| after < self.full_at[own]);
                match known.or_else(|| rests.iter().rposition(|&rest| rest > part)) {
                    // a rest not known here, so the ones known are not to be trusted
                    _ if known.is_none() && room_left => {
                        rests.clear();
                        stacks += 1.0;
                    }
                    None => rests.push(line.stack_size - part),
                    Some(at) => {
                        rests[at] -= part;
                        if rests[at] == 0.0 {
                            rests.remove(at);
                            stacks += 1.0;
                        }
                    }
                }
            }
            (stacks > 0.0).then_some((tick, stacks))
        }).collect()
    }

    /// Whether its arm is away after a tick, by the emptyings up to the tick `seen`
    fn away(&self, tick: usize, seen: usize) -> bool {
        if self.counted.return_ticks <= 0.0 {
            return false;
        }
        match self.emptied.partition_point(|&emptied| emptied as usize <= seen) {
            0 => false,
            k => tick as f64 - f64::from(self.emptied[k - 1]) < self.counted.return_ticks,
        }
    }
}

const ON_SOURCE: u8 = 1;
const ON_SINK: u8 = 2;
/// A list nothing here alarms
const ON_OTHER: u8 = 4;
/// The lists of the lines of the belt it takes from
const ON_BELT: u8 = 32;
const ON_SOURCE_CONTAINER: u8 = 8;
const ON_SINK_CONTAINER: u8 = 16;

const JOIN_BELT: i64 = 0;
const JOIN_INSERTERS: i64 = 1;
const JOIN_MACHINE_INPUTS: i64 = 2;
const JOIN_MACHINE_OUTPUTS: i64 = 3;
const JOIN_DRILLS: i64 = 4;
const JOIN_SWITCH_ON: i64 = 5;
const JOIN_PARTS: i64 = 6;

#[derive(Clone, Copy, PartialEq)]
enum End {
    Source,
    Sink,
}

/// When an inserter joined the update list last, after each tick: the tick each value holds from (none before the first)
#[derive(Default)]
struct Joins(Vec<(u32, i64)>);

impl Joins {
    fn at(&self, tick: usize) -> i64 {
        match self.0.partition_point(|&(from, _)| from as usize <= tick) {
            0 => -1,
            k => self.0[k - 1].1,
        }
    }
}

struct Recorded<'a> {
    hands: Vec<Hand<'a>>,
    /// The ticks in which a taker of a belt line emptied a stack of it
    emptied: Vec<Bits>,
    alarms: Vec<Alarms>,
    /// Per inserter, from a first pass of the rule in which every take comes after: made where one is read
    joins: Vec<OnceCell<Joins>>,
    /// The ticks in which an inserter is switched on whose decider's place is not known: the World sorts none of that tick's
    /// by their deciders
    unsorted: Bits,
    to_tick: usize,
    ticks: usize,
}

/// The counted ticks of a recording (trial-long-run.ts `rateObservationOf`): the repeat after the one that proved it, else
/// what follows the first third. None where the recording ends before that repeat does.
fn interval_of(ticks: u64, repeat: Option<&StateRepeat>) -> Option<(u64, u64)> {
    match repeat {
        None => Some((ticks / 3, ticks)),
        Some(repeat) => {
            let from = (repeat.from_bin + repeat.cycle_bins) * repeat.bin_ticks;
            let to = from + repeat.cycle_bins * repeat.bin_ticks;
            (from.fract() == 0.0 && to.fract() == 0.0 && to + 1.0 <= ticks as f64).then_some((from as u64, to as u64))
        }
    }
}

/// The counts of a recording that holds what they read, over the ticks `interval_of` gives
pub fn count(request: &Request, stock: &Stock, repeat: Option<&StateRepeat>) -> Option<WakeCount> {
    if !matches!(stock.detail, "full" | "loop-windows" | "wake-ups") || stock.ticks < 2 {
        return None;
    }
    let (from_tick, to_tick) = interval_of(stock.ticks, repeat)?;
    let recorded = Recorded::of(request, stock, to_tick as usize);
    let first = from_tick.max(1) as usize;
    let inserters = (0..recorded.hands.len()).map(|index| recorded.tally(index, first)).collect();
    Some(WakeCount { from_tick, to_tick, ticks: stock.ticks, inserters })
}

impl<'a> Recorded<'a> {
    fn of(request: &'a Request, stock: &'a Stock, to_tick: usize) -> Recorded<'a> {
        let ticks = stock.ticks as usize;
        let machine_index: HashMap<&str, usize> = stock.machine_names.iter().enumerate().map(|(k, (id, _))| (id.as_str(), k)).collect();
        let series_index: HashMap<&str, usize> = stock.inserter_ids.iter().enumerate().map(|(k, id)| (id.as_str(), k)).collect();
        let item_index: HashMap<&ItemRef, usize> = stock.items.iter().enumerate().map(|(k, item)| (item, k)).collect();
        let alarms = stock.machines.iter().map(|machine| {
            let mut input = rises(&machine.crafts_started, ticks);
            if let Some((taken, _)) = &machine.fuel {
                input.or(&rises(taken, ticks));
            }
            let finished = rises(&machine.products_finished, ticks);
            let output = machine.results_placed.as_ref().map_or_else(|| finished.clone(), |placed| rises(placed, ticks));
            // as the recording is written: an item once, by the last series of it, in the items' order
            let outputs: BTreeMap<&ItemRef, (usize, &Runs<f64>)> = machine.outputs.iter().map(|(item, series)| (&stock.items[*item], (*item, series))).collect();
            Alarms {
                input, output, finished,
                fuel_put_in: machine.fuel.as_ref().map(|(_, put_in)| rises(put_in, ticks)),
                outputs: outputs.into_values().map(|(item, series)| (item, Steps::of(series, |quantity| quantity))).collect(),
            }
        }).collect::<Vec<Alarms>>();
        let mut hands: Vec<Hand> = request.inserters.iter().filter_map(|counted| {
            let series = &stock.inserters[*series_index.get(counted.inserter_id.as_str())?];
            let held = Steps::of(&series.held, |quantity| quantity);
            let (mut grew, mut fell, mut emptied) = (Bits::new(ticks), Bits::new(ticks), Vec::new());
            for (tick, before, after) in held.changes() {
                if after > before { grew.set(tick) } else { fell.set(tick) }
                if after == 0.0 && before > 0.0 {
                    emptied.push(tick as u32);
                }
            }
            let mut full_at = vec![counted.stack_size; stock.items.len()];
            for (item, size) in &counted.hand_sizes {
                if let Some(&item) = item_index.get(item) {
                    full_at[item] = *size;
                }
            }
            let machine = |id: &Option<String>| id.as_deref().and_then(|id| machine_index.get(id).copied());
            let placed_by = |ids: &[String]| any_of(ids.iter().filter_map(|id| machine_index.get(id.as_str())).map(|&machine| &alarms[machine].output), ticks);
            let wakes_all_at_sink = counted.sink_container_wakes_all && counted.sink_container_id.is_some();
            Some(Hand {
                counted, held, grew, fell, emptied, full_at, decider_build_order: series.decider_build_order, scheduler_place: series.scheduler_place,
                states: &series.factorio_state,
                item: Steps::of(&series.held_item, |item| item),
                shown: Steps::of(&series.factorio_state, shown_of),
                waits: series.waits_for_room.as_ref().map(|room| Steps::of(&series.factorio_state.ticks().zip(room.ticks())
                    .map(|(state, waits)| if waits && state != GAME_DISABLED { GAME_WAITING_FOR_SPACE } else { state }).collect::<Runs<u8>>(), shown_of)),
                drop_room: series.drop_room.as_ref().map(|room| Steps::of(room, |room| room)),
                at_pickup: Steps::of(&series.at_pickup, |at| at),
                source: machine(&counted.source_machine_id),
                sink: machine(&counted.sink_machine_id),
                sink_takers: Vec::new(), source_takers: Vec::new(), source_feeders: Vec::new(), line_takers: Vec::new(), belt_moving: None, belt_started: None,
                taken_by: Bits::new(ticks),
                room_makers: Vec::new(), item_bringers: Vec::new(), fellow_feeders: Vec::new(), fellow_takers: Vec::new(),
                sink_changed: None, source_changed: None,
                drill_dropped: series.drill_drops.as_ref().filter(|_| counted.source_container_id.is_some()).map(|(_, totals)| rises(totals, ticks)),
                placed_at_source: if counted.source_machine_id.is_none() { placed_by(&counted.source_placer_ids) } else { None },
                sink_drill_dropped: series.sink_drill_drops.as_ref().filter(|_| wakes_all_at_sink).map(|(_, totals)| rises(totals, ticks)),
                placed_at_sink: if wakes_all_at_sink { placed_by(&counted.sink_placer_ids) } else { None },
                events: Bits::new(ticks + 1),
            })
        }).collect();
        let hand_index: HashMap<&str, usize> = hands.iter().enumerate().map(|(k, hand)| (hand.counted.inserter_id.as_str(), k)).collect();
        let others = |own: usize, machine: &Option<String>, end: fn(&Counted) -> &Option<String>| -> Vec<usize> {
            if machine.is_none() {
                return Vec::new();
            }
            (0..hands.len()).filter(|&other| other != own && end(hands[other].counted) == machine).collect()
        };
        let mut emptied: Vec<Bits> = Vec::new();
        // each belt line once: when it is moving, and its takers
        let mut line_runs: Vec<(Bits, Vec<(usize, usize)>)> = Vec::new();
        let mut line_index: HashMap<&str, usize> = HashMap::new();
        let linked = (0..hands.len()).map(|own| {
            let counted = hands[own].counted;
            let sink_takers = others(own, &counted.sink_machine_id, |it| &it.source_machine_id);
            let source_takers = others(own, &counted.source_machine_id, |it| &it.source_machine_id);
            let source_feeders = others(own, &counted.source_machine_id, |it| &it.sink_machine_id);
            let mut line_takers = Vec::new();
            let lines = counted.belt_lines.iter().map(|line| {
                let index = *line_index.entry(&line.line_id).or_insert_with(|| {
                    let mut takes = Vec::new();
                    let takers = line.takers.iter().filter_map(|id| hand_index.get(id.as_str()).copied()).map(|taker| {
                        let own_takes = hands[taker].stacks_emptied(line, &stock.items, to_tick);
                        let mut in_ticks = Bits::new(ticks);
                        for &(tick, _) in &own_takes {
                            in_ticks.set(tick);
                        }
                        takes.extend(own_takes);
                        emptied.push(in_ticks);
                        (emptied.len() - 1, taker)
                    }).collect();
                    line_runs.push((line_moving_of(line, takes, to_tick, ticks), takers));
                    line_runs.len() - 1
                });
                line_takers.extend(line_runs[index].1.iter().filter(|&&(_, taker)| taker != own));
                index
            }).collect::<Vec<_>>();
            let belt_moving = any_of(lines.into_iter().map(|line| &line_runs[line].0), ticks);
            let room_makers = others(own, &counted.sink_container_id, |it| &it.source_container_id);
            let item_bringers = others(own, &counted.source_container_id, |it| &it.sink_container_id);
            let fellow_feeders = if counted.sink_container_wakes_all { others(own, &counted.sink_container_id, |it| &it.sink_container_id) } else { Vec::new() };
            let fellow_takers = if counted.source_container_wakes_all { others(own, &counted.source_container_id, |it| &it.source_container_id) } else { Vec::new() };
            (sink_takers, source_takers, source_feeders, (line_takers, belt_moving), [room_makers, item_bringers, fellow_feeders, fellow_takers])
        }).collect::<Vec<_>>();
        for (own, (sink_takers, source_takers, source_feeders, (line_takers, belt_moving), [room_makers, item_bringers, fellow_feeders, fellow_takers])) in linked.into_iter().enumerate() {
            let mut taken_by = std::mem::replace(&mut hands[own].taken_by, Bits(Vec::new()));
            for &taker in &sink_takers {
                taken_by.or(&hands[taker].grew);
            }
            let took = |others: &[usize]| others.iter().map(|&other| &hands[other].grew).collect::<Vec<_>>();
            let put_in = |others: &[usize]| others.iter().map(|&other| &hands[other].fell).collect::<Vec<_>>();
            let sink_changed = any_of(took(&room_makers).into_iter().chain(put_in(&fellow_feeders)), ticks);
            let source_changed = any_of(put_in(&item_bringers).into_iter().chain(took(&fellow_takers)), ticks);
            let hand = &mut hands[own];
            hand.taken_by = taken_by;
            (hand.room_makers, hand.item_bringers, hand.sink_changed, hand.source_changed) = (room_makers, item_bringers, sink_changed, source_changed);
            (hand.fellow_feeders, hand.fellow_takers) = (fellow_feeders, fellow_takers);
            (hand.sink_takers, hand.source_takers, hand.source_feeders, hand.line_takers) = (sink_takers, source_takers, source_feeders, line_takers);
            hand.belt_started = belt_moving.as_ref().map(Bits::starts);
            hand.belt_moving = belt_moving;
            hand.find_events(&alarms, to_tick);
        }
        let joins = hands.iter().map(|_| OnceCell::new()).collect();
        // needs the full list of inserters, also those without a known place of their decider: one left out leaves its ticks sorted
        let mut unsorted = Bits::new(ticks);
        for hand in hands.iter().filter(|hand| hand.decider_build_order.is_none() && hand.scheduler_place.is_some()) {
            for (tick, before, after) in hand.shown.changes() {
                if before == Shown::Off && after != Shown::Off { unsorted.set(tick) }
            }
        }
        Recorded { hands, emptied, alarms, joins, unsorted, to_tick, ticks }
    }

    /// The first pass of an inserter: every take, and all fuel put in, comes after its update
    fn joins_of(&self, index: usize) -> &Joins {
        self.joins[index].get_or_init(|| {
            let mut pass = Pass::new(self, index, false);
            let mut joins = Joins::default();
            let mut last = -1;
            let mut tick = 1;
            while tick < self.to_tick {
                let step = pass.step(tick);
                if pass.last_join != last {
                    last = pass.last_join;
                    joins.0.push((tick as u32, last));
                }
                tick = step.next;
            }
            joins
        })
    }

    fn tally(&self, index: usize, first: usize) -> Tally {
        let hand = &self.hands[index];
        let to = self.to_tick;
        let mut tally = Tally { inserter_id: hand.counted.inserter_id.clone(), ..Tally::default() };
        let results = hand.results(&self.alarms);
        let fuel_put_in = hand.source.and_then(|machine| self.alarms[machine].fuel_put_in.as_ref());
        let sink_alarms = hand.sink.map(|machine| &self.alarms[machine].input);
        let at_source = |tick: usize| results.is_some_and(|results| results.get(tick)) || fuel_put_in.is_some_and(|put| put.get(tick))
            || within(&hand.source_changed, tick) || within(&hand.drill_dropped, tick) || within(&hand.belt_started, tick);
        let at_sink = |tick: usize| sink_alarms.is_some_and(|input| input.get(tick) || hand.taken_by.get(tick)) || within(&hand.sink_changed, tick)
            || within(&hand.sink_drill_dropped, tick) || within(&hand.placed_at_sink, tick);
        let mut pass = Pass::new(self, index, true);
        let mut tick = 1;
        while tick < to {
            let step = pass.step(tick);
            if tick >= first {
                let alarmed = match step.shown_before {
                    Shown::WaitsAtSink => at_sink(tick),
                    Shown::WaitsAtSource => at_source(tick),
                    _ => false,
                };
                if step.shown_before.waits() && pass.arm_away(tick - 1) && alarmed {
                    tally.away += 1;
                }
                match step.woke {
                    Some(End::Sink) => tally.woken_at_sink += 1,
                    Some(End::Source) => {
                        tally.woken_at_source += 1;
                        // the craft of the next tick joins the grab it makes in this one
                        tally.merged += u64::from(step.shown == Shown::Active && tick + 1 < self.ticks
                            && hand.source.is_some_and(|machine| self.alarms[machine].finished.get(tick + 1)) && hand.at_pickup.at(tick));
                    }
                    None => {}
                }
                tally.alarms += u64::from(at_source(tick)) + u64::from(at_sink(tick));
            }
            tick = step.next;
        }
        for (shown, start, end) in hand.shown.runs_within(first, to) {
            let ticks = (end - start) as u64;
            *match shown {
                Shown::Off => &mut tally.disabled,
                Shown::WaitsAtSource => &mut tally.waiting_for_items,
                Shown::WaitsAtSink => &mut tally.waiting_for_space,
                Shown::Active => &mut tally.enabled,
            } += ticks;
        }
        tally.waiting = tally.waiting_for_items + tally.waiting_for_space;
        tally.enabled += tally.waiting;
        let mut start = 0;
        for (state, ticks) in hand.states.iter() {
            let end = start + ticks as usize;
            if state == GAME_WORKING {
                tally.working += end.min(to).saturating_sub(start.max(first)) as u64;
            }
            start = end;
        }
        tally.count_hand(hand, first, to);
        tally
    }
}

impl Tally {
    /// What the hand and the clock of the inserter do (inserter-counters.ts `countersOfStock`)
    fn count_hand(&mut self, hand: &Hand, first: usize, to: usize) {
        for (tick, before, after) in hand.shown.changes_within(first, to) {
            if after == Shown::Off {
                self.switch_offs += 1;
            } else if before == Shown::Off {
                self.switch_ons += 1;
                self.ons_at_rest += u64::from(hand.held.at(tick - 1) == 0.0 && !hand.away(tick - 1, tick - 1));
            }
        }
        let held_before = hand.held.at(first - 1);
        // a hand held where the ticks begin is one more grab only where they end with an empty hand: over a repeat its own
        // grab, at the end, stands for it
        self.grabs = u64::from(held_before > 0.0 && hand.held.at(to - 1) == 0.0);
        let mut peak = held_before;
        let mut swing_grabs = u64::from(peak > 0.0);
        for (_, before, after) in hand.held.changes_within(first, to) {
            if after > before {
                self.grabs += 1;
                swing_grabs += 1;
                peak = peak.max(after);
            } else if after == 0.0 && before > 0.0 {
                self.swings += 1;
                self.part_hand_swings += u64::from(peak < hand.counted.hand_size);
                self.extra_grabs += swing_grabs.saturating_sub(1);
                peak = 0.0;
                swing_grabs = 0;
            }
        }
    }
}

/// The ticks in which a line is moving after the belt's part of the tick: a moving line closes its gap by its speed and stops in
/// the first tick no gap is left, and the stacks emptied in a tick (`takes`) then add a stack of gap each, so the first step comes in
/// the tick after a stack is emptied. A line that flows moves in every tick
fn line_moving_of(line: &BeltLine, mut takes: Vec<(usize, f64)>, to_tick: usize, ticks: usize) -> Bits {
    if line.flows {
        return Bits(vec![!0; ticks / 64 + 1]);
    }
    takes.sort_by_key(|&(tick, _)| tick);
    let mut moving = Bits::new(ticks);
    let mut gap = 0.0;
    let mut takes = takes.into_iter().peekable();
    while let Some((tick, stacks)) = takes.next() {
        gap += 64.0 * stacks;
        let mut at = tick + 1;
        while takes.peek().map_or(at < to_tick, |&(next, _)| at <= next) && gap > 0.0 {
            gap = libm::fmaximum(0.0, gap - line.speed);
            moving.set(at);
            at += 1;
        }
    }
    moving
}

impl Hand<'_> {
    /// The ticks in which something the rule reads of it changes: its state or its hand, an alarm of a list at its ends, its arm
    /// coming home. Between two of them an inserter that is asleep, off or working stays as it is.
    fn find_events(&mut self, alarms: &[Alarms], to_tick: usize) {
        let events = &mut self.events;
        for (tick, ..) in self.shown.changes().chain(self.waits.iter().flat_map(Steps::changes)) {
            events.set(tick);
        }
        events.or(&self.grew);
        events.or(&self.fell);
        events.or_next_tick();
        events.or(&self.taken_by);
        for changed in [&self.sink_changed, &self.source_changed, &self.drill_dropped, &self.sink_drill_dropped, &self.placed_at_source, &self.placed_at_sink, &self.belt_started].into_iter().flatten() {
            events.or(changed);
        }
        if let Some(sink) = self.sink {
            events.or(&alarms[sink].input);
        }
        if let Some(source) = self.source {
            events.or(&alarms[source].output);
        }
        if let Some(put_in) = self.source.and_then(|source| alarms[source].fuel_put_in.as_ref()) {
            events.or(put_in);
        }
        if self.counted.return_ticks > 0.0 {
            for &tick in &self.emptied {
                let back = (f64::from(tick) + self.counted.return_ticks).ceil() as usize;
                for at in [back - 1, back, back + 1] {
                    if at < to_tick {
                        events.set(at);
                    }
                }
            }
        }
        events.within_run(to_tick);
    }
}

/// What a step of the rule gives of a tick, which holds up to `next`, exclusive
struct Step {
    next: usize,
    woke: Option<End>,
    shown_before: Shown,
    shown: Shown,
}

/// The rule "kept-lists" for one inserter, from the first tick of the run
struct Pass<'r, 'a> {
    recorded: &'r Recorded<'a>,
    hand: &'r Hand<'a>,
    /// Whether the order in which the inserters are updated is read
    in_order: bool,
    held: Cursor<'r, f64>,
    item: Cursor<'r, Option<usize>>,
    shown: Cursor<'r, Shown>,
    lists: u8,
    awake: bool,
    last_join: i64,
    /// Over a full container with the part that its last drop left: it waits there for room, switched off too
    left_part: bool,
    /// The furthest tick whose emptyings the arm was asked with
    seen: usize,
}

/// A tick as the rule reads it: the hand and the state after the tick before and after it
#[derive(Clone, Copy)]
struct Now {
    tick: usize,
    held_before: f64,
    held: f64,
    full: bool,
    shown_before: Shown,
    shown: Shown,
}

impl<'r, 'a> Pass<'r, 'a> {
    fn new(recorded: &'r Recorded<'a>, index: usize, in_order: bool) -> Self {
        let hand = &recorded.hands[index];
        Pass {
            recorded, hand, in_order,
            held: Cursor::new(&hand.held), item: Cursor::new(&hand.item), shown: Cursor::new(hand.waits.as_ref().unwrap_or(&hand.shown)),
            lists: 0, awake: hand.shown.values.first() != Some(&Shown::Off), last_join: -1, left_part: false, seen: 0,
        }
    }

    fn alarms(&self, machine: Option<usize>) -> Option<&'r Alarms> {
        machine.map(|machine| &self.recorded.alarms[machine])
    }

    fn results(&self) -> Option<&'r Bits> {
        self.hand.results(&self.recorded.alarms)
    }

    fn from_machine(&self) -> bool {
        self.hand.counted.source_machine_id.is_some()
    }

    fn from_container(&self) -> bool {
        self.hand.counted.source_container_id.is_some()
    }

    fn into_machine(&self) -> bool {
        self.hand.counted.sink_machine_id.is_some()
    }

    fn arm_away(&mut self, tick: usize) -> bool {
        self.seen = self.seen.max(tick);
        self.hand.away(tick, self.seen)
    }

    /// Whether an inserter is updated after this one, at a container and a belt: of two switched on in one tick the other first
    /// (at a container right for only one of the two: the game goes by the wires), of two woken in one part of a tick this one. A limit: which of two that joined in one part of a tick, or never joined, comes first is not recorded.
    /// Each of them asks for itself and gets the same answer, so a wakeup can be counted that is none, or one can be missed
    fn updated_after(&self, other: usize, tick: usize) -> bool {
        let join = self.recorded.joins_of(other).at(tick - 1);
        join < self.last_join || join == self.last_join && self.last_join % JOIN_PARTS != JOIN_SWITCH_ON
    }

    /// The same of another at the same machine: of two switched on in one tick the one whose decider was built last comes first, as
    /// the World updates them (`finish_controls`), and where the place of any switched on in that tick is not known, the one with the
    /// later place in the update list's members. On one decider, or where neither order is known, the other first
    fn updated_after_at_machine(&self, other: usize, tick: usize) -> bool {
        self.updated_after(other, tick) || self.recorded.joins_of(other).at(tick - 1) == self.last_join
            && self.switched_on_first(&self.recorded.hands[other], self.recorded.unsorted.get((self.last_join / JOIN_PARTS) as usize))
    }

    fn switched_on_first(&self, other: &Hand, unsorted: bool) -> bool {
        let deciders = self.hand.decider_build_order.zip(other.decider_build_order);
        if deciders.is_some_and(|(own, others)| own == others) {
            return false;
        }
        let places = if unsorted { self.hand.scheduler_place.zip(other.scheduler_place) } else { deciders };
        places.is_some_and(|(own, others)| own > others)
    }

    fn taken_after(&self, tick: usize) -> bool {
        self.hand.taken_by.get(tick) && self.hand.sink_takers.iter()
            .any(|&taker| self.recorded.hands[taker].grew.get(tick) && (!self.in_order || self.updated_after_at_machine(taker, tick)))
    }

    fn fuel_put_in(&self, tick: usize) -> bool {
        self.alarms(self.hand.source).and_then(|alarms| alarms.fuel_put_in.as_ref()).is_some_and(|put| put.get(tick))
    }

    fn fuel_put_in_after(&self, tick: usize) -> bool {
        self.fuel_put_in(tick) && self.hand.source_feeders.iter()
            .any(|&feeder| self.recorded.hands[feeder].fell.get(tick) && (!self.in_order || self.updated_after_at_machine(feeder, tick)))
    }

    /// A take of the tick by one of some inserters, updated after it
    fn took_after(&self, others: &[usize], tick: usize) -> bool {
        others.iter().any(|&other| self.recorded.hands[other].grew.get(tick) && self.may_come_after(other, tick))
    }

    /// A drop of the tick by one of some inserters, updated after it
    fn put_in_after(&self, others: &[usize], tick: usize) -> bool {
        others.iter().any(|&other| self.recorded.hands[other].fell.get(tick) && self.may_come_after(other, tick))
    }

    fn may_come_after(&self, other: usize, tick: usize) -> bool {
        !self.in_order || self.updated_after(other, tick)
    }

    /// Whether another that moves items the same way moved another item than this hand waits with. One that moved the same item in
    /// the tick this hand goes to sleep was updated before it: coming after, it would have left that item, or that room, to
    /// this hand. An empty hand does not say what it waits for, and is taken to wait for the same item: a wakeup by another
    /// item is missed there
    fn another_item(&self, other: usize, tick: usize, moved_at: usize) -> bool {
        matches!((self.hand.item.at(tick), self.recorded.hands[other].item.at(moved_at)), (Some(own), Some(moved)) if own != moved)
    }

    /// At a container: what alarms its list there, by an inserter updated after it
    fn sink_changed_after(&self, tick: usize) -> bool {
        within(&self.hand.sink_changed, tick) && (self.took_after(&self.hand.room_makers, tick)
            || self.hand.fellow_feeders.iter().any(|&other| self.put_in_after(&[other], tick) && self.another_item(other, tick, tick - 1)))
    }

    fn source_changed_after(&self, tick: usize) -> bool {
        within(&self.hand.source_changed, tick) && (self.put_in_after(&self.hand.item_bringers, tick)
            || self.hand.fellow_takers.iter().any(|&other| self.took_after(&[other], tick) && self.another_item(other, tick, tick)))
    }

    /// A take of the tick, from the machine or the container it puts into, by an inserter updated before it: its own update finds room
    fn room_came_before(&self, tick: usize) -> bool {
        let took = |other: usize| self.recorded.hands[other].grew.get(tick);
        self.in_order && (self.hand.sink_takers.iter().any(|&taker| took(taker) && !self.updated_after_at_machine(taker, tick))
            || self.hand.room_makers.iter().any(|&taker| took(taker) && !self.updated_after(taker, tick)))
    }

    /// What the other takers of its source, updated before it, took in the tick
    fn taken_before(&self, tick: usize) -> f64 {
        if !self.in_order {
            return 0.0;
        }
        self.hand.source_takers.iter().filter(|&&taker| self.recorded.hands[taker].grew.get(tick) && !self.updated_after_at_machine(taker, tick))
            .fold(0.0, |items, &taker| items + self.recorded.hands[taker].taken(tick))
    }

    fn source_had_items(&self, tick: usize) -> bool {
        self.alarms(self.hand.source).map_or(0.0, |alarms| alarms.outputs.iter().fold(0.0, |sum, (_, series)| sum + series.at(tick - 1))) > self.taken_before(tick)
    }

    fn placed_after(&mut self, tick: usize) -> bool {
        // what a machine places into the container it takes from comes after the updates of the tick, and any item wakes it
        if !self.from_machine() {
            return true;
        }
        let Some(alarms) = self.alarms(self.hand.source) else { return false };
        match self.item.pair(tick).1 {
            None => alarms.outputs.iter().any(|(_, series)| series.at(tick) > 0.0),
            Some(item) => alarms.outputs.iter().any(|(output, series)| *output == item && series.at(tick) > 0.0),
        }
    }

    /// Whether a belt line it takes from is moving when it is updated in the tick
    fn line_moving(&self, tick: usize) -> bool {
        within(&self.hand.belt_moving, tick) || self.in_order && self.hand.line_takers.iter().any(|&(emptied, taker)| {
            self.recorded.emptied[emptied].get(tick) && !self.updated_after(taker, tick)
        })
    }

    fn waiting_for_items(&self, now: Now) -> u8 {
        let (from_machine, into_machine) = (self.from_machine(), self.into_machine());
        if self.hand.belt_moving.is_some() {
            return if self.line_moving(now.tick) { 0 } else if into_machine { ON_BELT | ON_SINK } else { ON_BELT };
        }
        let mut lists = if from_machine || !self.hand.counted.source_placer_ids.is_empty() { ON_SOURCE } else { 0 };
        if self.from_container() {
            lists |= ON_SOURCE_CONTAINER;
        }
        let picked = now.held > now.held_before;
        let at_both = if !from_machine { self.from_container() && picked } else if now.held == 0.0 { self.source_had_items(now.tick) } else { picked };
        if into_machine && at_both {
            lists |= ON_SINK;
        }
        if lists == 0 { ON_OTHER } else { lists }
    }

    /// The lists it went to sleep on in its own update in the tick, 0 when it stays on the update list
    fn sleep_of(&mut self, now: Now) -> u8 {
        if self.arm_away(now.tick) {
            return 0;
        }
        let read_before = now.shown == Shown::Off || now.shown_before.waits() && now.held == now.held_before;
        let mut end = if read_before { now.shown_before } else { now.shown };
        // it takes from a container and no longer waits for room. Where another inserter took before its update, or nothing after
        // that made the room, it had room then: it found no items and waits at the container, whatever the machine starts later
        if end == Shown::WaitsAtSink && self.from_container() && now.shown == Shown::WaitsAtSource
            && (self.room_came_before(now.tick)
                || if self.into_machine() { self.alarmed_after(ON_SINK, now.tick).is_none() } else { !self.took_after(&self.hand.room_makers, now.tick) }) {
            end = Shown::WaitsAtSource;
        }
        match end {
            Shown::WaitsAtSink if self.into_machine() => ON_SINK,
            Shown::WaitsAtSink if self.hand.counted.sink_container_id.is_some() => ON_SINK_CONTAINER,
            Shown::WaitsAtSource => if now.held < now.held_before || now.full { 0 } else { self.waiting_for_items(now) },
            _ => 0,
        }
    }

    /// The lists of a sleep in its own update read off its hand, for an inserter that takes from a machine or a container
    fn taker_sleep(&mut self, now: Now) -> u8 {
        if self.results().is_none() && !self.from_container() || now.held < now.held_before || now.full
            || self.hand.drop_room.as_ref().is_some_and(|room| !room.at(now.tick)) || self.arm_away(now.tick) {
            return 0;
        }
        self.waiting_for_items(now)
    }

    /// The part of the machines' alarms that wakes it, of the lists it is on: a result where one alarms any of them. A result of
    /// any item does, also of one its hand does not wait for (`placed_after`)
    fn machine_part(&self, on: u8, tick: usize) -> i64 {
        let by_result = on & ON_SOURCE != 0 && self.results().is_some_and(|results| results.get(tick))
            || on & ON_SINK_CONTAINER != 0 && within(&self.hand.placed_at_sink, tick);
        if by_result { JOIN_MACHINE_OUTPUTS } else { JOIN_MACHINE_INPUTS }
    }

    /// The end that an alarm of the machines at its sink is booked to, and the part of the tick. An inserter on the lists of
    /// two machines, both alarmed in the tick, is woken with the results, so by the machine it takes from
    fn sink_alarm(&self, on: u8, tick: usize) -> (End, i64) {
        let part = self.machine_part(on, tick);
        (if on & ON_SINK != 0 && part == JOIN_MACHINE_OUTPUTS { End::Source } else { End::Sink }, part)
    }

    /// The list alarmed after its own update in the tick, of those it went to sleep on in it, and the part of the tick
    fn alarmed_after(&mut self, slept: u8, tick: usize) -> Option<(End, i64)> {
        if slept & ON_SINK != 0 && self.taken_after(tick) || slept & ON_SINK_CONTAINER != 0 && self.sink_changed_after(tick) {
            return Some((End::Sink, JOIN_INSERTERS));
        }
        if slept & ON_SOURCE != 0 && self.fuel_put_in_after(tick) || slept & ON_SOURCE_CONTAINER != 0 && self.source_changed_after(tick) {
            return Some((End::Source, JOIN_INSERTERS));
        }
        if slept & ON_SOURCE != 0 && self.results().is_some_and(|results| results.get(tick)) && self.placed_after(tick) {
            return Some((End::Source, JOIN_MACHINE_OUTPUTS));
        }
        if slept & ON_SINK != 0 && self.alarms(self.hand.sink).is_some_and(|alarms| alarms.input.get(tick))
            || slept & ON_SINK_CONTAINER != 0 && within(&self.hand.placed_at_sink, tick) {
            return Some(self.sink_alarm(slept, tick));
        }
        self.dropped_by_drill(slept, tick)
    }

    /// The list, of those it is on, that a drill's drop of the tick alarms: the drills drop after the inserters and the machines
    fn dropped_by_drill(&self, on: u8, tick: usize) -> Option<(End, i64)> {
        if on & ON_SOURCE_CONTAINER != 0 && within(&self.hand.drill_dropped, tick) {
            Some((End::Source, JOIN_DRILLS))
        } else if on & ON_SINK_CONTAINER != 0 && within(&self.hand.sink_drill_dropped, tick) {
            Some((End::Sink, JOIN_DRILLS))
        } else {
            None
        }
    }

    fn now(&mut self, tick: usize) -> Now {
        let (held_before, held) = self.held.pair(tick);
        let (shown_before, shown) = self.shown.pair(tick);
        let full = self.item.pair(tick).1.is_some_and(|item| held >= self.hand.full_at[item]);
        Now { tick, held_before, held, full, shown_before, shown }
    }

    fn step(&mut self, tick: usize) -> Step {
        let now = self.now(tick);
        let updated_off = now.shown_before == Shown::Off;
        let off = now.shown == Shown::Off;
        let mut woke = None;
        if now.held != now.held_before {
            self.left_part = self.hand.counted.sink_container_id.is_some() && now.held > 0.0 && now.held < now.held_before;
        }
        if self.lists != 0 && self.from_container() && now.held > now.held_before {
            // it takes in this tick's update, so a drop that is not known here woke it in an earlier tick:
            // an empty hand is shown waiting until then. This update can end in a sleep of its own
            self.lists = 0;
            self.awake = true;
        }
        if self.lists != 0 {
            // asleep when the tick began: the first alarm on one of its lists wakes it, its belt's before an inserter's before a
            // machine's before a drill's
            let (at_sink, at_source) = (self.lists & ON_SINK != 0, self.lists & ON_SOURCE != 0);
            let (room, items) = (self.lists & ON_SINK_CONTAINER != 0, self.lists & ON_SOURCE_CONTAINER != 0);
            woke = if self.lists & ON_BELT != 0 && within(&self.hand.belt_started, tick) {
                Some((End::Source, JOIN_BELT))
            } else if at_sink && self.hand.taken_by.get(tick) || room && within(&self.hand.sink_changed, tick) {
                Some((End::Sink, JOIN_INSERTERS))
            } else if at_source && self.fuel_put_in(tick) || items && within(&self.hand.source_changed, tick) {
                Some((End::Source, JOIN_INSERTERS))
            } else if at_sink && self.alarms(self.hand.sink).is_some_and(|alarms| alarms.input.get(tick)) || room && within(&self.hand.placed_at_sink, tick) {
                Some(self.sink_alarm(self.lists, tick))
            } else if at_source && self.results().is_some_and(|results| results.get(tick)) {
                Some((End::Source, JOIN_MACHINE_OUTPUTS))
            } else {
                self.dropped_by_drill(self.lists, tick)
            };
            // shown working with a part hand: a drop into the container it takes from woke it that is not known here
            let woken_by_drop = self.from_container() && now.held > 0.0 && !off && !now.shown.waits();
            if woke.is_some() || now.held != now.held_before || woken_by_drop {
                self.lists = 0;
                self.awake = true;
            }
        } else if self.awake {
            if self.left_part && (updated_off || off) {
                woke = self.alarmed_after(ON_SINK_CONTAINER, tick);
                if woke.is_none() {
                    self.lists = ON_SINK_CONTAINER;
                    self.awake = false;
                }
            } else if updated_off {
                self.awake = self.arm_away(tick) || now.full;
            } else {
                let waits = now.shown.waits();
                let mut slept = if waits || off { self.sleep_of(now) } else { 0 };
                if slept == 0 && !waits {
                    slept = self.taker_sleep(now);
                }
                if slept != 0 {
                    woke = self.alarmed_after(slept, tick);
                    if woke.is_none() && (waits || off) {
                        self.lists = slept;
                        self.awake = false;
                    }
                }
            }
        }
        if updated_off && !off {
            self.lists = 0;
            self.awake = true;
            self.last_join = tick as i64 * JOIN_PARTS + JOIN_SWITCH_ON;
        } else if let Some((_, part)) = woke {
            self.last_join = tick as i64 * JOIN_PARTS + part;
        }
        let to = self.recorded.to_tick;
        let next = if self.lists != 0 || !self.awake || now.shown == Shown::Active { self.hand.events.next(tick + 1, to) } else { tick + 1 };
        let (shown_before, shown) = if self.hand.waits.is_some() { (self.hand.shown.at(tick - 1), self.hand.shown.at(tick)) } else { (now.shown_before, now.shown) };
        Step { next, woke: woke.map(|(end, _)| end), shown_before, shown }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stock::{InserterSeries, MachineSeries};

    #[test]
    fn bits_cross_their_words() {
        let mut bits = Bits::new(200);
        for tick in [0, 63, 64, 127, 199] {
            bits.set(tick);
        }
        assert_eq!([1, 64, 65, 128].map(|tick| bits.next(tick, 200)), [63, 64, 127, 199]);
        assert_eq!(bits.next(128, 199), 199);
        assert_eq!(bits.next(128, 150), 150);
        bits.or_next_tick();
        let set = |bits: &Bits| (0..200).filter(|&tick| bits.get(tick)).collect::<Vec<_>>();
        assert_eq!(set(&bits), [0, 1, 63, 64, 65, 127, 128, 199]);
        bits.within_run(128);
        assert_eq!(set(&bits), [1, 63, 64, 65, 127]);
    }

    #[test]
    fn counts_the_repeat_after_the_proven_one() {
        let repeat = StateRepeat { bin_ticks: 60.0, window_cycles_per_bin: 1.0, from_bin: 4.0, cycle_bins: 2.0, certification: None };
        assert_eq!(interval_of(481, Some(&repeat)), Some((360, 480)));
        assert_eq!(interval_of(480, Some(&repeat)), None);
        assert_eq!(interval_of(100, None), Some((33, 100)));
    }
    const TICKS: usize = 8;

    /// A recording of inserters and nothing else
    fn stock_of(inserters: Vec<(&str, InserterSeries)>) -> Stock {
        Stock {
            ticks: TICKS as u64, detail: "wake-ups", machines: Vec::new(), machine_names: Vec::new(),
            inserter_ids: inserters.iter().map(|(id, _)| id.to_string()).collect(), room_seen: vec![],
            inserters: inserters.into_iter().map(|(_, series)| series).collect(),
            items: vec![ItemRef::normal("iron-plate"), ItemRef::normal("copper-plate")],
        }
    }

    fn series(states: [u8; TICKS], held: [f64; TICKS]) -> InserterSeries {
        InserterSeries {
            held: held.to_vec().into(), held_item: held.iter().map(|&held| (held > 0.0).then_some(0)).collect(),
            status: Runs::default(), factorio_state: states.to_vec().into(), at_pickup: vec![false; TICKS].into(), drop_room: None, drill_drops: None, sink_drill_drops: None, waits_for_room: None, decider_build_order: None, scheduler_place: None,
        }
    }

    fn at(inserter_id: &str, source: Option<&str>, sink: Option<&str>) -> Counted {
        Counted {
            inserter_id: inserter_id.into(), source_machine_id: None, sink_machine_id: None, source_placer_ids: Vec::new(), sink_placer_ids: Vec::new(),
            source_container_id: source.map(Into::into), sink_container_id: sink.map(Into::into),
            source_container_wakes_all: source.is_some_and(|id| id.starts_with("car")), sink_container_wakes_all: sink.is_some_and(|id| id.starts_with("car")),
            return_ticks: 0.0, hand_size: 16.0, stack_size: 16.0, hand_sizes: Vec::new(), belt_lines: Vec::new(),
        }
    }

    /// The wake-ups of each inserter at its sink and at its source, and the changes there: tick 1 to the end
    fn woken(arms: Vec<(Counted, InserterSeries)>) -> Vec<(u64, u64, u64)> {
        woken_beside(&[], arms)
    }

    /// The same beside "machine:1", which starts a craft in each of `starts`
    fn woken_beside(starts: &[usize], arms: Vec<(Counted, InserterSeries)>) -> Vec<(u64, u64, u64)> {
        let mut stock = stock_of(arms.iter().map(|(counted, series)| (counted.inserter_id.as_str(), series.clone())).collect());
        stock.machine_names = vec![("machine:1".into(), "iron-gear-wheel".into())];
        stock.machines = vec![MachineSeries {
            machine: 0, inputs: Vec::new(), outputs: Vec::new(), fuel_items: None, status: Runs::default(), products_finished: vec![0.0; TICKS].into(),
            crafts_started: (0..TICKS).map(|tick| starts.iter().filter(|&&start| start <= tick).count() as f64).collect::<Vec<_>>().into(),
            fluid_produced: None, results_placed: None, fuel: None, crafting_progress: Runs::default(), bonus_progress: Runs::default(),
        }];
        let request = Request { inserters: arms.into_iter().map(|(counted, _)| counted).collect() };
        let recorded = Recorded::of(&request, &stock, TICKS);
        (0..request.inserters.len()).map(|index| recorded.tally(index, 1)).map(|it| (it.woken_at_sink, it.woken_at_source, it.alarms)).collect()
    }

    const WORKING: [u8; TICKS] = [GAME_WORKING; TICKS];
    const FOR_ROOM: [u8; TICKS] = [GAME_WAITING_FOR_SPACE; TICKS];
    const FOR_ITEMS: [u8; TICKS] = [GAME_WAITING_FOR_SOURCE_ITEMS; TICKS];
    const FOR_MORE: [u8; TICKS] = [GAME_WAITING_FOR_MORE_ITEMS; TICKS];
    /// A hand that takes in ticks 3 and 6, and one that puts in then
    const TAKES: [f64; TICKS] = [0.0, 0.0, 0.0, 16.0, 0.0, 0.0, 16.0, 0.0];
    const DROPS: [f64; TICKS] = [16.0, 16.0, 16.0, 0.0, 16.0, 16.0, 0.0, 16.0];

    #[test]
    fn a_take_from_a_container_wakes_every_hand_that_waits_there_for_room() {
        let full = [16.0; TICKS];
        assert_eq!(woken(vec![
            (at("1", Some("chest:1"), None), series(WORKING, TAKES)),
            (at("2", None, Some("chest:1")), series(FOR_ROOM, full)),
            (at("3", None, Some("chest:1")), series(FOR_ROOM, full)),
            (at("4", None, Some("chest:2")), series(FOR_ROOM, full)),
            (at("5", Some("chest:1"), None), series(FOR_ITEMS, [0.0; TICKS])),
        ]), [(0, 0, 0), (2, 0, 2), (2, 0, 2), (0, 0, 0), (0, 0, 0)]);
    }

    /// `woken_beside_takes` of a stack of 4 in each tick of `takes`: the line moves in the two ticks after a take
    fn woken_at_belt(takes: &[usize], starts: &[usize], flows: bool, waits: &[InserterSeries]) -> Vec<(u64, u64, u64)> {
        woken_beside_takes(4.0, std::array::from_fn(|tick| if takes.contains(&tick) { 4.0 } else { 0.0 }), starts, flows, waits)
    }

    /// The wake-ups of each hand but the last, over the two lanes of a belt of stacks of 4 into "machine:1", whose last taker has
    /// the hand `held`, of at most `hand_size`, from the first lane
    fn woken_beside_takes(hand_size: f64, held: [f64; TICKS], starts: &[usize], flows: bool, waits: &[InserterSeries]) -> Vec<(u64, u64, u64)> {
        let line = |lane: usize| BeltLine {
            line_id: format!("belt:1:{lane}"), speed: 32.0, stack_size: 4.0, item: Some(ItemRef::normal(["iron-plate", "copper-plate"][lane])),
            takers: if lane == 0 { vec!["9".into()] } else { Vec::new() }, flows: flows && lane == 0,
        };
        let over = |id: &str, sink: Option<&str>| Counted { sink_machine_id: sink.map(Into::into), belt_lines: vec![line(0), line(1)], ..at(id, None, None) };
        let mut arms: Vec<_> = waits.iter().enumerate().map(|(index, series)| (over(&(index + 1).to_string(), Some("machine:1")), series.clone())).collect();
        arms.push((Counted { stack_size: hand_size, ..over("9", None) }, series(WORKING, held)));
        let mut woken = woken_beside(starts, arms);
        woken.pop();
        woken
    }

    #[test]
    fn the_first_step_of_a_belt_wakes_every_hand_that_waits_there_for_items() {
        let (empty, part) = (series(FOR_ITEMS, [0.0; TICKS]), series(FOR_MORE, [1.0; TICKS]));
        assert_eq!(woken_at_belt(&[2], &[], false, &[empty.clone(), part.clone(), empty.clone()]), [(0, 1, 1); 3]);
        // one wakeup for a run, however many takes make it, and none at a lane that flows on
        assert_eq!(woken_at_belt(&[1, 3], &[], false, &[empty.clone()]), [(0, 1, 1)]);
        assert_eq!(woken_at_belt(&[1, 5], &[], false, &[empty.clone()]), [(0, 2, 2)]);
        assert_eq!(woken_at_belt(&[1, 5], &[4], true, &[empty.clone()]), [(0, 0, 1)]);
        // a craft while the belt runs finds it awake, and one after that asleep again
        for waits in [empty, part] {
            assert_eq!(woken_at_belt(&[1], &[3], false, &[waits.clone()]), [(0, 1, 2)]);
            assert_eq!(woken_at_belt(&[1], &[3, 6], false, &[waits]), [(1, 1, 3)]);
        }
    }

    #[test]
    fn a_belt_starts_only_when_a_stack_on_it_is_emptied() {
        let woken = |hand_size: f64, takes: &[(usize, f64)]| {
            let mut hand = 0.0;
            // its hand has what it took until it takes nothing for a tick
            let held = std::array::from_fn(|tick| {
                hand = takes.iter().find(|take| take.0 == tick).map_or(0.0, |take| hand + take.1);
                hand
            });
            woken_beside_takes(hand_size, held, &[], false, &[series(FOR_ITEMS, [0.0; TICKS])])[0].1
        };
        // a part of a stack leaves the rest standing, and the take of the rest starts the belt
        assert_eq!(woken(3.0, &[(1, 3.0)]), 0);
        assert_eq!(woken(3.0, &[(1, 3.0), (3, 1.0), (4, 2.0)]), 1);
        assert_eq!(woken(1.0, &[(0, 1.0), (2, 1.0), (4, 1.0)]), 0);
        // a whole stack beside a part that still lies there
        assert_eq!(woken(7.0, &[(1, 4.0), (2, 3.0), (6, 1.0)]), 2);
        // a take that leaves room in the hand emptied its stack: a part from before the recording
        assert_eq!(woken(3.0, &[(1, 2.0), (2, 1.0), (5, 3.0)]), 2);
    }

    #[test]
    fn the_belt_ends_the_sleep_of_a_hand_that_is_switched_off() {
        let off = std::array::from_fn(|tick| if tick < 2 { GAME_WAITING_FOR_SOURCE_ITEMS } else { GAME_DISABLED });
        let waits = [series(off, [0.0; TICKS])];
        assert_eq!(woken_at_belt(&[2], &[6], false, &waits), [(0, 1, 2)]);
        assert_eq!(woken_at_belt(&[], &[6], false, &waits), [(1, 0, 1)]);
    }

    #[test]
    fn a_drop_into_a_container_wakes_every_hand_that_waits_there_for_items() {
        assert_eq!(woken(vec![
            (at("1", None, Some("chest:1")), series(WORKING, DROPS)),
            (at("2", Some("chest:1"), None), series(FOR_ITEMS, [0.0; TICKS])),
            (at("3", Some("chest:1"), None), series(FOR_MORE, [5.0; TICKS])),
            (at("4", Some("chest:2"), None), series(FOR_ITEMS, [0.0; TICKS])),
            (at("5", None, Some("chest:1")), series(FOR_ROOM, [16.0; TICKS])),
        ]), [(0, 0, 0), (0, 2, 2), (0, 2, 2), (0, 0, 0), (0, 0, 0)]);
    }

    #[test]
    fn what_a_drill_drops_into_a_container_wakes_the_hands_that_wait_there_for_items() {
        let with_drill = |mut series: InserterSeries| {
            series.drill_drops = Some((vec![0], vec![0.0, 0.0, 1.0, 1.0, 1.0, 3.0, 3.0, 3.0].into()));
            series
        };
        assert_eq!(woken(vec![
            (at("1", Some("chest:1"), None), with_drill(series(FOR_ITEMS, [0.0; TICKS]))),
            (at("2", Some("chest:1"), None), with_drill(series(WORKING, [16.0; TICKS]))),
        ]), [(0, 2, 2), (0, 0, 2)]);
    }

    /// The same cases as in wake-ups.test.ts
    #[test]
    fn a_drill_drops_after_every_hand_of_the_tick() {
        let asleep_from = |tick: usize, waits: u8| std::array::from_fn(|at| if at < tick { GAME_WORKING } else { waits });
        let drops = |from: usize| Some((vec![0], (0..TICKS).map(|tick| if tick < from { 0.0 } else { 1.0 }).collect::<Vec<_>>().into()));
        // its drop finds the hand that fell asleep in the tick
        let comes = InserterSeries { drill_drops: drops(3), ..series(asleep_from(3, GAME_WAITING_FOR_SOURCE_ITEMS), [0.0; TICKS]) };
        assert_eq!(woken(vec![(at("1", Some("chest:1"), None), comes)])[0], (0, 1, 1));
        let into_car = InserterSeries { sink_drill_drops: drops(2), ..series(asleep_from(2, GAME_WAITING_FOR_SPACE), [16.0; TICKS]) };
        assert_eq!(woken(vec![(at("1", None, Some("car:1")), into_car)])[0], (1, 0, 1));
        // in tick 2 a take wakes the second, then a drop the third, whose own take of tick 3 comes before the second sleeps again
        let takes = std::array::from_fn(|tick| if tick == 2 { 16.0 } else { 0.0 });
        let dropped_for = InserterSeries { drill_drops: drops(2), ..series(std::array::from_fn(|tick| if tick < 3 { GAME_WAITING_FOR_SOURCE_ITEMS } else { GAME_WORKING }), std::array::from_fn(|tick| if tick < 3 { 0.0 } else { 16.0 })) };
        assert_eq!(woken(vec![
            (at("1", Some("chest:1"), None), series(WORKING, takes)),
            (at("2", None, Some("chest:1")), series(FOR_ROOM, [16.0; TICKS])),
            (at("3", Some("chest:1"), None), dropped_for),
        ]).into_iter().map(|(at_sink, at_source, _)| (at_sink, at_source)).collect::<Vec<_>>(), [(0, 0), (1, 0), (0, 1)]);
    }

    #[test]
    fn a_hand_asleep_before_the_take_of_the_same_tick_is_woken_in_it() {
        // over the full container from tick 3 on, the tick of the first take; of two, the one switched on last is updated first
        let comes = |on: usize| std::array::from_fn(|tick| match tick {
            _ if tick < on => GAME_DISABLED,
            0..=2 => GAME_WORKING,
            _ => GAME_WAITING_FOR_SPACE,
        });
        let taker = |on: usize| std::array::from_fn(|tick| if tick < on { GAME_DISABLED } else { GAME_WORKING });
        let of = |taker_on: usize, loader_on: usize| woken(vec![
            (at("1", Some("chest:1"), None), series(taker(taker_on), [0.0, 0.0, 0.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
            (at("2", None, Some("chest:1")), series(comes(loader_on), [16.0; TICKS])),
        ])[1].0;
        assert_eq!((of(1, 2), of(2, 1)), (1, 0));
    }

    #[test]
    fn a_hand_whose_sink_made_room_before_its_update_waits_at_the_container_it_takes_from() {
        // both are switched on in tick 1, over a full second container; the other takes from it in tick 2 and is updated first
        let on = |first: u8, then: u8| std::array::from_fn(|tick| match tick { 0 => GAME_DISABLED, 1 => first, _ => then });
        assert_eq!(woken(vec![
            (at("1", Some("chest:1"), Some("chest:2")), series(on(GAME_WAITING_FOR_SPACE, GAME_WAITING_FOR_SOURCE_ITEMS), [0.0; TICKS])),
            (at("2", Some("chest:2"), None), series(on(GAME_WORKING, GAME_WORKING), [0.0, 0.0, 16.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
            (at("3", None, Some("chest:1")), series(WORKING, [16.0, 16.0, 16.0, 16.0, 16.0, 0.0, 0.0, 0.0])),
        ])[0], (0, 1, 2));
        // at a machine too, also where it starts a craft later in that tick or in a later one
        let beside = |starts: &[usize]| woken_beside(starts, vec![
            (Counted { sink_machine_id: Some("machine:1".into()), ..at("1", Some("chest:1"), None) }, series(on(GAME_WAITING_FOR_SPACE, GAME_WAITING_FOR_SOURCE_ITEMS), [0.0; TICKS])),
            (Counted { source_machine_id: Some("machine:1".into()), ..at("2", None, None) }, series(on(GAME_WORKING, GAME_WORKING), [0.0, 0.0, 16.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
            (at("3", None, Some("chest:1")), series(WORKING, [16.0, 16.0, 16.0, 16.0, 16.0, 0.0, 0.0, 0.0])),
        ])[0];
        assert_eq!([beside(&[]), beside(&[2, 4])].map(|(at_sink, at_source, _)| (at_sink, at_source)), [(0, 1); 2]);
    }

    #[test]
    fn a_hand_switched_off_with_a_part_left_by_its_drop_waits_for_room_at_the_container() {
        // its drop of tick 2 leaves 9 in its hand; another inserter puts in what the take of tick 4 makes room for
        let off_from = |from: usize| std::array::from_fn(|tick| if tick < from { GAME_WORKING } else { GAME_DISABLED });
        let takes = (at("1", Some("chest:1"), None), series(WORKING, [0.0, 0.0, 0.0, 0.0, 16.0, 0.0, 16.0, 0.0]));
        let at_sink = |from: usize, held: [f64; TICKS]| woken(vec![takes.clone(), (at("2", None, Some("chest:1")), series(off_from(from), held))])[1].0;
        assert_eq!([1, 2, 3].map(|from| at_sink(from, [16.0, 16.0, 9.0, 9.0, 9.0, 9.0, 9.0, 9.0])), [2; 3]);
        // a part that it took waits over its source
        assert_eq!(at_sink(2, [0.0, 0.0, 9.0, 9.0, 9.0, 9.0, 9.0, 9.0]), 0);
    }

    #[test]
    fn at_a_container_that_wakes_all_a_take_and_a_drop_wake_every_hand_that_waits_there() {
        let at_ends = |container: &str| woken(vec![
            (at("1", Some(container), None), series(WORKING, [0.0, 0.0, 0.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
            (at("2", None, Some(container)), series(WORKING, [16.0, 16.0, 16.0, 16.0, 16.0, 0.0, 0.0, 0.0])),
            (at("3", Some(container), None), series(FOR_ITEMS, [0.0; TICKS])),
            (at("4", None, Some(container)), series(FOR_ROOM, [16.0; TICKS])),
        ]).into_iter().skip(2).collect::<Vec<_>>();
        assert_eq!(at_ends("car:1"), [(0, 2, 2), (2, 0, 2)]);
        assert_eq!(at_ends("chest:1"), [(0, 1, 1), (1, 0, 1)]);
    }

    /// The same four cases as in wake-ups.test.ts
    #[test]
    fn an_empty_hand_that_found_no_room_at_the_container_waits_there_whatever_state_it_shows() {
        let woken_with = |states: [u8; TICKS], held: [f64; TICKS], return_ticks: f64, room: Option<[bool; TICKS]>| {
            let mut waits = series(states, held);
            waits.waits_for_room = room.map(|room| room.to_vec().into());
            let mut between = at("1", Some("chest:2"), Some("chest:1"));
            between.return_ticks = return_ticks;
            let mut drops = [16.0; TICKS];
            drops[5] = 0.0;
            let (at_sink, at_source, _) = woken(vec![(between, waits), (at("2", Some("chest:1"), None), series(WORKING, TAKES)), (at("3", None, Some("chest:2")), series(WORKING, drops))])[0];
            (at_sink, at_source)
        };
        let empty = [0.0; TICKS];
        assert_eq!(woken_with(FOR_ITEMS, empty, 0.0, Some([true; TICKS])), (2, 0));
        assert_eq!(woken_with(FOR_ITEMS, empty, 0.0, None), (0, 1));
        assert_eq!(woken_with(FOR_ITEMS, empty, 0.0, Some(std::array::from_fn(|tick| tick < 4))), (1, 1));
        // switched off in the tick its arm comes back: it was shown working until then
        let off = std::array::from_fn(|tick| if tick < 4 { GAME_WORKING } else { GAME_DISABLED });
        assert_eq!(woken_with(off, [16.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], 3.0, Some(std::array::from_fn(|tick| tick > 0))), (1, 0));
    }

    #[test]
    fn at_a_container_that_wakes_all_a_drill_wakes_the_hands_that_wait_for_room_too() {
        let waits_for_room = |container: &str| {
            // no inserter that takes from it is needed
            let mut waits = series(FOR_ROOM, [16.0; TICKS]);
            waits.sink_drill_drops = Some((vec![0], vec![0.0, 0.0, 1.0, 1.0, 1.0, 3.0, 3.0, 3.0].into()));
            woken(vec![(at("1", None, Some(container)), waits)])[0]
        };
        assert_eq!((waits_for_room("car:1"), waits_for_room("chest:1")), ((2, 0, 2), (0, 0, 0)));
    }

    #[test]
    fn at_a_container_that_wakes_all_what_a_machine_places_wakes_the_hands_that_wait_for_room_too() {
        let waits_for_room = |container: &str| {
            let mut stock = stock_of(vec![("1", series(FOR_ROOM, [16.0; TICKS]))]);
            stock.machine_names = vec![("machine:3".into(), "gear".into())];
            stock.machines = vec![MachineSeries { results_placed: Some(vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0].into()), products_finished: vec![0.0; TICKS].into(), crafts_started: vec![0.0; TICKS].into(), ..crafting(&[], &[]) }];
            let request = Request { inserters: vec![Counted { sink_placer_ids: vec!["machine:3".into()], ..at("1", None, Some(container)) }] };
            let tally = Recorded::of(&request, &stock, TICKS).tally(0, 1);
            (tally.woken_at_sink, tally.alarms)
        };
        assert_eq!((waits_for_room("car:1"), waits_for_room("chest:1")), ((1, 1), (0, 0)));
    }

    #[test]
    fn each_of_two_machines_that_place_into_a_container_wakes_the_hands_that_wait_there() {
        let placing = |tick: usize| MachineSeries {
            results_placed: Some((0..TICKS).map(|at| f64::from(u8::from(at >= tick))).collect::<Vec<_>>().into()), products_finished: vec![0.0; TICKS].into(),
            crafts_started: vec![0.0; TICKS].into(), ..crafting(&[], &[])
        };
        let woken_by = |placers: [&str; 2]| {
            let ids: Vec<String> = placers.map(Into::into).into();
            let mut stock = stock_of(vec![("1", series(FOR_ITEMS, [0.0; TICKS])), ("2", series(FOR_ROOM, [16.0; TICKS]))]);
            stock.machine_names = vec![("machine:3".into(), "gear".into()), ("machine:4".into(), "gear".into())];
            stock.machines = vec![placing(3), placing(5)];
            let request = Request { inserters: vec![
                Counted { source_placer_ids: ids.clone(), ..at("1", Some("car:1"), None) }, Counted { sink_placer_ids: ids, ..at("2", None, Some("car:1")) },
            ] };
            let recorded = Recorded::of(&request, &stock, TICKS);
            [0, 1].map(|index| recorded.tally(index, 1)).map(|it| (it.woken_at_sink, it.woken_at_source, it.alarms))
        };
        assert_eq!(woken_by(["machine:3", "machine:4"]), [(0, 2, 2), (2, 0, 2)]);
        assert_eq!(woken_by(["machine:4", "machine:3"]), [(0, 2, 2), (2, 0, 2)]);
    }

    #[test]
    fn a_drop_at_a_container_that_wakes_all_makes_no_room() {
        // switched on in tick 1 and updated first; in tick 2 it no longer waits for room, and another inserter drops later in that tick
        let passes = |tick| match tick { 0 => GAME_DISABLED, 1 => GAME_WAITING_FOR_SPACE, _ => GAME_WAITING_FOR_SOURCE_ITEMS };
        assert_eq!(woken(vec![
            (at("1", Some("chest:1"), Some("car:2")), series(std::array::from_fn(passes), [0.0; TICKS])),
            (at("2", None, Some("car:2")), series(WORKING, [16.0, 16.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])),
            (at("3", None, Some("chest:1")), series(WORKING, [16.0, 16.0, 16.0, 16.0, 16.0, 0.0, 0.0, 0.0])),
        ])[0], (0, 1, 2));
    }

    #[test]
    fn at_a_container_that_wakes_all_a_move_of_the_same_item_in_the_tick_it_goes_to_sleep_came_before_it() {
        // had the other come after it, the hand would have taken that item, or dropped into that room, itself
        let asleep_from = |tick: usize, waits: u8| std::array::from_fn(|at| if at < tick { GAME_WORKING } else { waits });
        let beside = |item: usize| {
            let of_item = |held: [f64; TICKS]| InserterSeries { held_item: held.iter().map(|&held| (held > 0.0).then_some(item)).collect(), ..series(WORKING, held) };
            let takes = woken(vec![
                (at("1", Some("car:1"), None), of_item([0.0, 0.0, 0.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
                (at("2", Some("car:1"), None), series(asleep_from(3, GAME_WAITING_FOR_MORE_ITEMS), [0.0, 0.0, 0.0, 5.0, 5.0, 5.0, 5.0, 5.0])),
            ])[1];
            let drops = woken(vec![
                (at("1", None, Some("car:1")), of_item([16.0, 16.0, 16.0, 16.0, 16.0, 0.0, 0.0, 0.0])),
                (at("2", None, Some("car:1")), series(asleep_from(5, GAME_WAITING_FOR_SPACE), [16.0, 16.0, 16.0, 16.0, 16.0, 5.0, 5.0, 5.0])),
            ])[1];
            (takes.1, drops.0)
        };
        assert_eq!((beside(0), beside(1)), ((0, 0), (1, 1)));
    }

    /// A machine that starts a craft in each of `starts`, and places a result in each of `placed`
    fn crafting(starts: &[usize], placed: &[usize]) -> MachineSeries {
        let so_far = |at: &[usize]| (0..6).map(|tick| at.iter().filter(|&&it| it <= tick).count() as f64).collect::<Vec<_>>();
        MachineSeries {
            machine: 0, inputs: Vec::new(), outputs: Vec::new(), fuel_items: None, status: Runs::default(), products_finished: vec![0.0; 6].into(),
            crafts_started: so_far(starts).into(), fluid_produced: None, results_placed: Some(so_far(placed).into()), fuel: None,
            crafting_progress: Runs::default(), bonus_progress: Runs::default(),
        }
    }

    #[test]
    fn a_hand_whose_machine_got_room_before_its_update_waits_at_the_container_it_takes_from() {
        // both are switched on in tick 1, where the machine is full; the other takes from it in tick 2 and is updated first
        let on = |first: u8, then: u8| (0..6).map(|tick| match tick { 0 => GAME_DISABLED, 1 => first, _ => then }).collect::<Vec<_>>();
        let named = |id: &str| Counted {
            inserter_id: id.into(), source_machine_id: None, sink_machine_id: None, source_placer_ids: Vec::new(), sink_placer_ids: Vec::new(), source_container_id: None, sink_container_id: None,
            source_container_wakes_all: false, sink_container_wakes_all: false,
            return_ticks: 0.0, hand_size: 16.0, stack_size: 16.0, hand_sizes: Vec::new(), belt_lines: Vec::new(),
        };
        let shown = |states: Vec<u8>, held: Vec<f64>| InserterSeries {
            held_item: held.iter().map(|&held| (held > 0.0).then_some(0)).collect(), held: held.into(),
            status: Runs::default(), factorio_state: states.into(), at_pickup: vec![false; 6].into(), drop_room: None, drill_drops: None, sink_drill_drops: None, waits_for_room: None, decider_build_order: None, scheduler_place: None,
        };
        let woken_by = |starts: &[usize], takes: bool, placer: Option<&str>| {
            let mut inserters = vec![Counted { sink_machine_id: Some("machine:1".into()), source_placer_ids: placer.map(Into::into).into_iter().collect(), source_container_id: Some("chest:1".into()), ..named("1") }];
            if takes {
                inserters.push(Counted { source_machine_id: Some("machine:1".into()), ..named("2") });
            }
            let stock = Stock {
                ticks: 6, detail: "wake-ups", machines: vec![crafting(starts, &[]), crafting(&[], &[4])],
                machine_names: vec![("machine:1".into(), "gear".into()), ("machine:3".into(), "gear".into())],
                inserter_ids: vec!["1".into(), "2".into()], room_seen: vec![], items: vec![ItemRef::normal("iron-plate")],
                inserters: vec![shown(on(GAME_WAITING_FOR_SPACE, GAME_WAITING_FOR_SOURCE_ITEMS), vec![0.0; 6]),
                    shown(on(GAME_WORKING, GAME_WORKING), vec![0.0, 0.0, 16.0, 16.0, 16.0, 16.0])],
            };
            let request = Request { inserters };
            let tally = Recorded::of(&request, &stock, 6).tally(0, 1);
            (tally.woken_at_sink, tally.woken_at_source)
        };
        let woken = |starts: &[usize], takes: bool| woken_by(starts, takes, None);
        // no craft start wakes it: not a later one, and not one later in the tick of the take
        assert_eq!(woken(&[4], true), (0, 0));
        assert_eq!(woken(&[2, 4], true), (0, 0));
        // room that the machine alone makes, by a craft start later in the tick, finds it on the machine's list
        assert_eq!(woken(&[2, 4], false), (1, 0));
        // what a machine places into that container does
        assert_eq!(woken_by(&[], true, Some("machine:3")), (0, 1));
    }

    /// The same cases as in wake-ups.test.ts
    #[test]
    fn of_the_hands_that_machines_wake_in_one_tick_the_results_come_before_the_craft_starts() {
        let so_far = |at: &[usize]| (0..TICKS).map(|tick| at.iter().filter(|&&then| then <= tick).count() as f64).collect::<Vec<_>>();
        let machine = |starts: &[usize], placed: &[usize]| MachineSeries {
            products_finished: vec![0.0; TICKS].into(), crafts_started: so_far(starts).into(), results_placed: Some(so_far(placed).into()), ..crafting(&[], &[])
        };
        // between machines 1 and 2, asleep on the lists of both from its first take on and again from tick 3 on, in which the other takes from machine 2
        let takes_at = std::cell::Cell::new(1);
        let woken_beside = |other: Counted, waits: u8, machines: [MachineSeries; 3]| {
            let mut stock = stock_of(vec![
                ("1", series(std::array::from_fn(|tick| if tick < takes_at.get() { GAME_WORKING } else { GAME_WAITING_FOR_MORE_ITEMS }),
                    std::array::from_fn(|tick| if tick < takes_at.get() { 0.0 } else if tick < 3 { 1.0 } else { 2.0 }))),
                ("2", series(std::array::from_fn(|tick| if tick < 3 { waits } else { GAME_WORKING }), [1.0, 1.0, 1.0, 16.0, 16.0, 16.0, 16.0, 16.0])),
            ]);
            stock.machine_names = ["machine:1", "machine:2", "machine:3"].map(|id| (id.into(), "gear".into())).into();
            stock.machines = machines.into();
            let between = Counted { source_machine_id: Some("machine:1".into()), sink_machine_id: Some("machine:2".into()), ..at("1", None, None) };
            let request = Request { inserters: vec![between, Counted { source_machine_id: Some("machine:2".into()), ..other }] };
            let tally = Recorded::of(&request, &stock, TICKS).tally(0, 1);
            tally.woken_at_sink + tally.woken_at_source
        };
        let idle = || machine(&[], &[]);
        let taker = at("2", None, None);
        assert_eq!(woken_beside(taker.clone(), GAME_WAITING_FOR_MORE_ITEMS, [idle(), machine(&[2], &[2]), idle()]), 1);
        assert_eq!(woken_beside(taker.clone(), GAME_WAITING_FOR_MORE_ITEMS, [machine(&[], &[2]), machine(&[2], &[2]), idle()]), 2);
        assert_eq!(woken_beside(Counted { sink_machine_id: Some("machine:3".into()), ..taker.clone() }, GAME_WAITING_FOR_SPACE, [idle(), machine(&[2], &[]), machine(&[2], &[])]), 2);
        let into_car = Counted { sink_placer_ids: vec!["machine:3".into()], ..at("2", None, Some("car:1")) };
        assert_eq!(woken_beside(into_car, GAME_WAITING_FOR_SPACE, [idle(), machine(&[2], &[]), machine(&[], &[2])]), 1);
        // it goes to sleep in the tick of the alarms, and the result is of an item that its hand does not wait for
        takes_at.set(2);
        let another = MachineSeries { outputs: vec![(1, vec![1.0; TICKS].into())], ..machine(&[], &[2]) };
        assert_eq!(woken_beside(taker.clone(), GAME_WAITING_FOR_MORE_ITEMS, [another, machine(&[2], &[2]), idle()]), 2);
        assert_eq!(woken_beside(taker, GAME_WAITING_FOR_MORE_ITEMS, [idle(), machine(&[2], &[2]), idle()]), 1);
    }

    /// The same case as in wake-ups.test.ts
    #[test]
    fn a_hand_that_a_result_and_a_craft_start_alarm_in_one_tick_is_booked_to_the_machine_it_takes_from() {
        let from_tick_2 = || (0..TICKS).map(|tick| f64::from(u8::from(tick >= 2))).collect::<Vec<_>>();
        let woken_at = |first_take: usize, output: usize| {
            let mut stock = stock_of(vec![("1", series(
                std::array::from_fn(|tick| if tick < first_take { GAME_WORKING } else { GAME_WAITING_FOR_MORE_ITEMS }),
                std::array::from_fn(|tick| f64::from(u8::from(tick >= first_take))),
            ))]);
            let idle = || MachineSeries { products_finished: vec![0.0; TICKS].into(), crafts_started: vec![0.0; TICKS].into(), results_placed: None, ..crafting(&[], &[]) };
            stock.machine_names = ["machine:1", "machine:2"].map(|id| (id.into(), "gear".into())).into();
            stock.machines = vec![
                MachineSeries { results_placed: Some(from_tick_2().into()), outputs: vec![(output, vec![1.0; TICKS].into())], ..idle() },
                MachineSeries { crafts_started: from_tick_2().into(), ..idle() },
            ];
            let between = Counted { source_machine_id: Some("machine:1".into()), sink_machine_id: Some("machine:2".into()), ..at("1", None, None) };
            let tally = Recorded::of(&Request { inserters: vec![between] }, &stock, TICKS).tally(0, 1);
            (tally.woken_at_sink, tally.woken_at_source)
        };
        assert_eq!(woken_at(1, 0), (0, 1));
        // it goes to sleep in the tick of the alarms, and its hand does not wait for the item of the result
        assert_eq!(woken_at(2, 1), (0, 1));
    }
}
