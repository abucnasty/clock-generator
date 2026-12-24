//! The wake-ups and the inserter counters of a recorded run, counted where the recording is made (the option `wake_count`).
//!
//! The rule is the TypeScript one, which stays the reference and gives the same figures to the last bit: wake-ups.ts
//! `countKeptLists` (which lists an inserter sleeps on, and what wakes it), inserter-counters.ts `countersOfStock` and
//! tighten-wake-ledger.ts `withWakeLedger`. The comments there give the reasons of each step. Here the series stay runs, and
//! what happens in a tick is a bit of a bitmap, so that the count steps from event to event.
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
    /// The window cycle the ledger is folded on; no ledger without it
    pub period: Option<u32>,
}

/// An inserter to count (inserter-counters.ts `CountedInserter`)
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Counted {
    pub inserter_id: String,
    pub source_machine_id: Option<String>,
    pub sink_machine_id: Option<String>,
    /// The machine that places its results into the chest it takes from
    pub source_placer_id: Option<String>,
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
    pub takers: Vec<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phases: Option<Phases>,
}

/// Where in the window cycle (the run's tick modulo the period) an inserter is woken, awake or busy, each as the first
/// tick and the end of every range
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Phases {
    pub wakes: Vec<u32>,
    pub awake: Vec<u32>,
    pub busy: Vec<u32>,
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

    fn fill(&mut self, from: usize, to: usize) {
        if from >= to {
            return;
        }
        let (first, last) = (from / 64, (to - 1) / 64);
        let head = !0u64 << (from % 64);
        let tail = !0u64 >> (63 - (to - 1) % 64);
        if first == last {
            self.0[first] |= head & tail;
        } else {
            self.0[first] |= head;
            self.0[first + 1..last].fill(!0);
            self.0[last] |= tail;
        }
    }

    fn or(&mut self, other: &Bits) {
        self.0.iter_mut().zip(&other.0).for_each(|(a, b)| *a |= b);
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

    /// The 64 bits from `tick` on, past the end none
    fn word_from(&self, tick: usize) -> u64 {
        let (at, shift) = (tick / 64, tick % 64);
        let low = self.0.get(at).copied().unwrap_or(0) >> shift;
        if shift == 0 { low } else { low | self.0.get(at + 1).copied().unwrap_or(0) << (64 - shift) }
    }

    /// The ranges of the bits of the ticks `from` to `to`, exclusive, laid on each other every `period` ticks
    fn folded(&self, from: usize, to: usize, period: usize) -> Vec<u32> {
        let mut phases = Bits::new(period);
        let mut tick = from;
        while tick < to {
            let phase = tick % period;
            let room = (64 - phase % 64).min(period - phase).min(to - tick);
            let mask = if room == 64 { !0 } else { (1u64 << room) - 1 };
            phases.0[phase / 64] |= (self.word_from(tick) & mask) << (phase % 64);
            tick += room;
        }
        let mut ranges = Vec::new();
        let mut at = phases.next(0, period);
        while at < period {
            let mut end = at;
            while end < period && phases.get(end) {
                end += 1;
            }
            ranges.extend([at as u32, end as u32]);
            at = phases.next(end, period);
        }
        ranges
    }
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
    drop_room: Option<Steps<bool>>,
    at_pickup: Steps<bool>,
    grew: Bits,
    fell: Bits,
    /// The ticks in which the hand fell to empty
    emptied: Vec<u32>,
    /// The hand it is full with, by the item's place in the recording's items
    full_at: Vec<f64>,
    /// The machines at its ends, and the others that take from or put into them: places in the lists of the count
    source: Option<usize>,
    sink: Option<usize>,
    placer: Option<usize>,
    sink_takers: Vec<usize>,
    source_takers: Vec<usize>,
    source_feeders: Vec<usize>,
    lines: Vec<(usize, f64, Vec<usize>)>,
    /// The ticks in which another inserter took from the machine it puts into
    taken_by: Bits,
    events: Bits,
}

impl Hand<'_> {
    /// What its hand grew by in a tick it grew in
    fn taken(&self, tick: usize) -> f64 {
        self.held.at(tick) - self.held.at(tick - 1)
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

const JOIN_INSERTERS: i64 = 0;
const JOIN_MACHINES: i64 = 1;
const JOIN_SWITCH_ON: i64 = 2;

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
    alarms: Vec<Alarms>,
    /// The ticks in which each belt line is moving after the belt's part of the tick
    moving: Vec<Bits>,
    /// Per inserter, from a first pass of the rule in which every take comes after: made where one is read
    joins: Vec<OnceCell<Joins>>,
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
    let period = request.period.filter(|&period| period > 0).map(|period| period as usize);
    let first = from_tick.max(1) as usize;
    let inserters = (0..recorded.hands.len()).map(|index| recorded.tally(index, first, period)).collect();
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
            Some(Hand {
                counted, held, grew, fell, emptied, full_at,
                states: &series.factorio_state,
                item: Steps::of(&series.held_item, |item| item),
                shown: Steps::of(&series.factorio_state, shown_of),
                drop_room: series.drop_room.as_ref().map(|room| Steps::of(room, |room| room)),
                at_pickup: Steps::of(&series.at_pickup, |at| at),
                source: machine(&counted.source_machine_id),
                sink: machine(&counted.sink_machine_id),
                placer: machine(&counted.source_placer_id),
                sink_takers: Vec::new(), source_takers: Vec::new(), source_feeders: Vec::new(), lines: Vec::new(),
                taken_by: Bits::new(ticks),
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
        let mut moving: Vec<Bits> = Vec::new();
        let mut line_index: HashMap<&str, usize> = HashMap::new();
        let linked = (0..hands.len()).map(|own| {
            let counted = hands[own].counted;
            let sink_takers = others(own, &counted.sink_machine_id, |it| &it.source_machine_id);
            let source_takers = others(own, &counted.source_machine_id, |it| &it.source_machine_id);
            let source_feeders = others(own, &counted.source_machine_id, |it| &it.sink_machine_id);
            let lines = counted.belt_lines.iter().map(|line| {
                let takers: Vec<usize> = line.takers.iter().filter_map(|id| hand_index.get(id.as_str()).copied()).collect();
                let at = *line_index.entry(&line.line_id).or_insert_with(|| {
                    moving.push(line_moving_of(line, &takers, &hands, to_tick, ticks));
                    moving.len() - 1
                });
                (at, line.stack_size, takers.into_iter().filter(|&taker| taker != own).collect())
            }).collect::<Vec<_>>();
            (sink_takers, source_takers, source_feeders, lines)
        }).collect::<Vec<_>>();
        for (own, (sink_takers, source_takers, source_feeders, lines)) in linked.into_iter().enumerate() {
            let mut taken_by = std::mem::replace(&mut hands[own].taken_by, Bits(Vec::new()));
            for &taker in &sink_takers {
                taken_by.or(&hands[taker].grew);
            }
            let hand = &mut hands[own];
            hand.taken_by = taken_by;
            (hand.sink_takers, hand.source_takers, hand.source_feeders, hand.lines) = (sink_takers, source_takers, source_feeders, lines);
            hand.find_events(&alarms, to_tick);
        }
        let joins = hands.iter().map(|_| OnceCell::new()).collect();
        Recorded { hands, alarms, moving, joins, to_tick, ticks }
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

    fn tally(&self, index: usize, first: usize, period: Option<usize>) -> Tally {
        let hand = &self.hands[index];
        let to = self.to_tick;
        let mut tally = Tally { inserter_id: hand.counted.inserter_id.clone(), ..Tally::default() };
        let source_alarms = hand.source.or(if hand.counted.source_machine_id.is_none() { hand.placer } else { None }).map(|machine| &self.alarms[machine]);
        let fuel_put_in = hand.source.and_then(|machine| self.alarms[machine].fuel_put_in.as_ref());
        let sink_alarms = hand.sink.map(|machine| &self.alarms[machine].input);
        let at_source = |tick: usize| source_alarms.is_some_and(|alarms| alarms.output.get(tick) || fuel_put_in.is_some_and(|put| put.get(tick)));
        let at_sink = |tick: usize| sink_alarms.is_some_and(|input| input.get(tick) || hand.taken_by.get(tick));
        let mut wakes = Bits::new(self.ticks);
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
                if step.woke.is_some() {
                    wakes.set(tick);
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
        if let Some(period) = period {
            tally.phases = Some(phases_of(hand, &wakes, first, to, period));
        }
        tally
    }
}

/// The ledger as `withWakeLedger` makes it from `countersOfStock`, which does not tell it the sleeps: every tick counted is awake
fn phases_of(hand: &Hand, wakes: &Bits, first: usize, to: usize, period: usize) -> Phases {
    let mut awake = Bits::new(to);
    awake.fill(first, to);
    let mut busy = Bits::new(to);
    for (shown, start, end) in hand.shown.runs_within(first, to) {
        if shown == Shown::Active {
            busy.fill(start, end);
        }
    }
    // the tick of a change of the hand, and the one before it where the count reaches the change
    for (tick, ..) in hand.held.changes_within(first, to) {
        busy.set(tick);
        busy.set(tick - 1);
    }
    Phases { wakes: wakes.folded(first, to, period), awake: awake.folded(first, to, period), busy: busy.folded(first, to, period) }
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
        self.grabs = u64::from(held_before > 0.0);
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
/// the first tick no gap is left, and the takes of a tick then add a stack of gap each
fn line_moving_of(line: &BeltLine, takers: &[usize], hands: &[Hand], to_tick: usize, ticks: usize) -> Bits {
    let mut takes: Vec<(usize, f64)> = takers.iter().flat_map(|&taker| hands[taker].held.changes().map(|(tick, before, after)| (tick, ((after - before) / line.stack_size).floor())))
        .filter(|&(tick, stacks)| stacks > 0.0 && tick < to_tick).collect();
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
        for (tick, ..) in self.shown.changes() {
            events.set(tick);
        }
        events.or(&self.grew);
        events.or(&self.fell);
        events.or_next_tick();
        events.or(&self.taken_by);
        if let Some(sink) = self.sink {
            events.or(&alarms[sink].input);
        }
        if let Some(placer) = if self.counted.source_machine_id.is_some() { self.source } else { self.placer } {
            events.or(&alarms[placer].output);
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
            held: Cursor::new(&hand.held), item: Cursor::new(&hand.item), shown: Cursor::new(&hand.shown),
            lists: 0, awake: hand.shown.values.first() != Some(&Shown::Off), last_join: -1, seen: 0,
        }
    }

    fn alarms(&self, machine: Option<usize>) -> Option<&'r Alarms> {
        machine.map(|machine| &self.recorded.alarms[machine])
    }

    /// The machine whose results alarm the list it waits on for items
    fn giver(&self) -> Option<&'r Alarms> {
        self.alarms(if self.from_machine() { self.hand.source } else { self.hand.placer })
    }

    fn from_machine(&self) -> bool {
        self.hand.counted.source_machine_id.is_some()
    }

    fn into_machine(&self) -> bool {
        self.hand.counted.sink_machine_id.is_some()
    }

    fn arm_away(&mut self, tick: usize) -> bool {
        self.seen = self.seen.max(tick);
        self.hand.away(tick, self.seen)
    }

    /// Whether an inserter is updated after this one: of two switched on in one tick the other first, of two woken in one part
    /// of a tick this one
    fn updated_after(&self, other: usize, tick: usize) -> bool {
        let join = self.recorded.joins_of(other).at(tick - 1);
        join < self.last_join || join == self.last_join && self.last_join % 4 != JOIN_SWITCH_ON
    }

    fn taken_after(&self, tick: usize) -> bool {
        self.hand.taken_by.get(tick) && self.hand.sink_takers.iter()
            .any(|&taker| self.recorded.hands[taker].grew.get(tick) && (!self.in_order || self.updated_after(taker, tick)))
    }

    fn fuel_put_in(&self, tick: usize) -> bool {
        self.alarms(self.hand.source).and_then(|alarms| alarms.fuel_put_in.as_ref()).is_some_and(|put| put.get(tick))
    }

    fn fuel_put_in_after(&self, tick: usize) -> bool {
        self.fuel_put_in(tick) && self.hand.source_feeders.iter()
            .any(|&feeder| self.recorded.hands[feeder].fell.get(tick) && (!self.in_order || self.updated_after(feeder, tick)))
    }

    /// What the other takers of its source, updated before it, took in the tick
    fn taken_before(&self, tick: usize) -> f64 {
        if !self.in_order {
            return 0.0;
        }
        self.hand.source_takers.iter().filter(|&&taker| self.recorded.hands[taker].grew.get(tick) && !self.updated_after(taker, tick))
            .fold(0.0, |items, &taker| items + self.recorded.hands[taker].taken(tick))
    }

    fn source_had_items(&self, tick: usize) -> bool {
        self.alarms(self.hand.source).map_or(0.0, |alarms| alarms.outputs.iter().fold(0.0, |sum, (_, series)| sum + series.at(tick - 1))) > self.taken_before(tick)
    }

    fn placed_after(&mut self, tick: usize) -> bool {
        let Some(alarms) = self.alarms(self.hand.source) else { return false };
        match self.item.pair(tick).1 {
            None => alarms.outputs.iter().any(|(_, series)| series.at(tick) > 0.0),
            Some(item) => alarms.outputs.iter().any(|(output, series)| *output == item && series.at(tick) > 0.0),
        }
    }

    /// Whether a belt line it takes from is moving when it is updated in the tick
    fn line_moving(&self, tick: usize) -> bool {
        self.hand.lines.iter().any(|(line, stack_size, takers)| self.recorded.moving[*line].get(tick) || self.in_order && takers.iter().any(|&taker| {
            let other = &self.recorded.hands[taker];
            other.grew.get(tick) && other.taken(tick) >= *stack_size && !self.updated_after(taker, tick)
        }))
    }

    fn waiting_for_items(&self, now: Now) -> u8 {
        let (from_machine, into_machine) = (self.from_machine(), self.into_machine());
        if !self.hand.lines.is_empty() && !from_machine && into_machine && now.held == 0.0 {
            return if self.line_moving(now.tick) { 0 } else { ON_SINK | ON_OTHER };
        }
        let mut lists = if from_machine || self.hand.counted.source_placer_id.as_deref().is_some_and(|id| !id.is_empty()) { ON_SOURCE } else { 0 };
        if into_machine && from_machine && (if now.held == 0.0 { self.source_had_items(now.tick) } else { now.held > now.held_before }) {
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
        match if read_before { now.shown_before } else { now.shown } {
            Shown::WaitsAtSink => if self.into_machine() { ON_SINK } else { 0 },
            Shown::WaitsAtSource => if now.held < now.held_before || now.full { 0 } else { self.waiting_for_items(now) },
            _ => 0,
        }
    }

    /// The lists of a sleep in its own update read off its hand, for an inserter that takes from a machine
    fn taker_sleep(&mut self, now: Now) -> u8 {
        if !self.from_machine() || now.held < now.held_before || now.full
            || self.hand.drop_room.as_ref().is_some_and(|room| !room.at(now.tick)) || self.arm_away(now.tick) {
            return 0;
        }
        self.waiting_for_items(now)
    }

    /// The list alarmed after its own update in the tick, of those it went to sleep on in it, and the part of the tick
    fn alarmed_after(&mut self, slept: u8, tick: usize) -> Option<(End, i64)> {
        if slept & ON_SINK != 0 && self.taken_after(tick) {
            return Some((End::Sink, JOIN_INSERTERS));
        }
        if slept & ON_SOURCE != 0 {
            if self.fuel_put_in_after(tick) {
                return Some((End::Source, JOIN_INSERTERS));
            }
            if self.giver().is_some_and(|alarms| alarms.output.get(tick)) && self.placed_after(tick) {
                return Some((End::Source, JOIN_MACHINES));
            }
        }
        if slept & ON_SINK != 0 && self.alarms(self.hand.sink).is_some_and(|alarms| alarms.input.get(tick)) {
            return Some((End::Sink, JOIN_MACHINES));
        }
        None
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
        if self.lists != 0 {
            // asleep when the tick began: the first alarm on one of its lists wakes it, an inserter's before a machine's
            let (at_sink, at_source) = (self.lists & ON_SINK != 0, self.lists & ON_SOURCE != 0);
            woke = if at_sink && self.hand.taken_by.get(tick) {
                Some((End::Sink, JOIN_INSERTERS))
            } else if at_source && self.fuel_put_in(tick) {
                Some((End::Source, JOIN_INSERTERS))
            } else if at_sink && self.alarms(self.hand.sink).is_some_and(|alarms| alarms.input.get(tick)) {
                Some((End::Sink, JOIN_MACHINES))
            } else if at_source && self.giver().is_some_and(|alarms| alarms.output.get(tick)) {
                Some((End::Source, JOIN_MACHINES))
            } else {
                None
            };
            if woke.is_some() || now.held != now.held_before {
                self.lists = 0;
                self.awake = true;
            }
        } else if self.awake {
            if updated_off {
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
            self.last_join = tick as i64 * 4 + JOIN_SWITCH_ON;
        } else if let Some((_, part)) = woke {
            self.last_join = tick as i64 * 4 + part;
        }
        let to = self.recorded.to_tick;
        let next = if self.lists != 0 || !self.awake || now.shown == Shown::Active { self.hand.events.next(tick + 1, to) } else { tick + 1 };
        Step { next, woke: woke.map(|(end, _)| end), shown_before: now.shown_before, shown: now.shown }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_bits_on_the_period() {
        let mut bits = Bits::new(1000);
        for tick in [3, 64, 65, 66, 127, 128, 700, 999] {
            bits.set(tick);
        }
        for period in [1, 7, 63, 64, 65, 130, 990] {
            for (from, to) in [(0, 1000), (4, 701), (65, 66), (128, 128)] {
                let mut phases = vec![false; period];
                (from..to).filter(|&tick| bits.get(tick)).for_each(|tick| phases[tick % period] = true);
                let ranges = bits.folded(from, to, period);
                let mut made = vec![false; period];
                ranges.chunks(2).for_each(|range| made[range[0] as usize..range[1] as usize].fill(true));
                assert_eq!(made, phases, "period {period} from {from} to {to}");
                assert!(ranges.windows(2).all(|pair| pair[0] < pair[1]));
            }
        }
        assert_eq!(bits.next(129, 1000), 700);
        assert_eq!(bits.next(701, 990), 990);
    }

    #[test]
    fn counts_the_repeat_after_the_proven_one() {
        let repeat = StateRepeat { bin_ticks: 60.0, window_cycles_per_bin: 1.0, from_bin: 4.0, cycle_bins: 2.0, certification: None };
        assert_eq!(interval_of(481, Some(&repeat)), Some((360, 480)));
        assert_eq!(interval_of(480, Some(&repeat)), None);
        assert_eq!(interval_of(100, None), Some((33, 100)));
    }
}
