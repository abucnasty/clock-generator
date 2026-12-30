//! The finished warm-ups a session keeps, so that a later run which would warm up alike starts its span from one.
//!
//! A warm-up is found by everything that can change it (`WarmUpKey`): the texts of the config and of the copies' layout,
//! the options, and the members that change what is recorded on the way. An option stays out of the key only where
//! `sort_options!` names it as read after the warm-up, or as held in another form.
#![forbid(unsafe_code)]

use crate::config::Labels;
use crate::contracts::options::RunOptions;
use crate::contracts::request::Members;
use crate::execution::outcome::{BackpressureFill, FillReport};
use crate::serialization::OrderedJsonValue;
use crate::states::States;
use crate::world::clone_bytes::slice_bytes;
use crate::world::World;
use serde_json::Value;
use std::mem::size_of;
use std::sync::Arc;

/// Sorts every run option. The pattern names each field of `RunOptions`, so an option that is not sorted here does not
/// compile.
macro_rules! sort_options {
    (in_the_key: [$($kept:ident),*], held_otherwise: [$($held:ident),*], read_after: [$($after:ident),*] $(,)?) => {
        /// The options that can change a warm-up: the key holds each as it was asked
        #[cfg(test)]
        const IN_THE_KEY: &[&str] = &[$(stringify!($kept)),*];
        /// The options the key leaves out
        const LEFT_OUT: &[&str] = &[$(stringify!($held),)* $(stringify!($after)),*];
        const _: fn(RunOptions) = |RunOptions { $($kept: _,)* $($held: _,)* $($after: _),* }| {};
    };
}

sort_options! {
    in_the_key: [
        cold_start, output_block_trace, phase_crossings, fill_start, output_belt,
        window_cycle_ticks, fractional_swings, equal_output_shares, competing_takers_order, align_fill, orbit_judging,
        counter_runs_through, moving_pickup_phases, build_copies, shared_lanes, exact_window_cycle, go_on_at, pickup_start,
        // these change the controls a planning run warms up on
        fill_late_output_hands, belt_inputs_on_latch, exact_output_hands, one_output_cycle,
        keep_output_buffers, warmup_window_cycles, decider_order, start_stock, start_hands, start_containers,
        output_swing_wait, internal_terminal_swing_count
    ],
    held_otherwise: [
        // its window cycle and its settle time (`WarmUpKey`: `window_cycle`, `warm_up_ticks`), and that a drill's warm-up
        // makes every tick under it (`drills_step_every_tick`)
        timeline_recording,
        // `Observers::game_states`
        factorio_states,
        // `Observers::timetable`: a timetable of the span alone begins after the warm-up
        record_timetable, timetable_span_only
    ],
    read_after: [
        log_timetable, first_cycle_stability, final_hand_drops, simulate_window_cycles, observation_ticks, record_histories,
        machine_stock, stock_detail, fuel_levels, detect_repeat, record_next_repeat, wake_count,
        stop_off_output, observe_repeat_proof, prove_repeat_cycles, cut_wait_jump, disturbance_trial
    ],
}

/// The members, sorted alike: a member that is not named here does not compile
const _: fn(Members) = |Members {
    // in the key
    copies: _, drops: _,
    // `Observers`
    transitions: _, shadow: _, output_lines: _,
    // read after the warm-up
    transfers: _, final_history: _, stock: _, stock_runs: _, timetable_runs: _, stock_periods: _, fuel_levels: _,
    timeline_recording: _, transfer_plan: _, output_cycle_plan: _, plan_marks: _, wake_activations: _,
    line_events: _, flat_copies: _, copies_belt: _, flat_drops: _,
    // a run that asks for them neither takes nor keeps a warm-up (`Session::run`)
    loss_feeds: _,
}| {};

/// What a request says of its warm-up
#[derive(PartialEq, Eq, Debug)]
pub(crate) struct WarmUpInputs {
    config: String,
    /// The options that can change a warm-up, by name
    options: String,
    copies: Option<String>,
    copies_member: bool,
    drops_member: bool,
}

impl WarmUpInputs {
    pub(crate) fn of(config: &str, options: &str, copies: Option<&str>, members: Members) -> Result<Arc<Self>, String> {
        let mut options = OrderedJsonValue::options(options)?;
        if let OrderedJsonValue::Object(options) = &mut options {
            // as `RunOptions::parse` reads it
            if options.remove("on_context").is_some_and(|asked| !asked.is_null()) {
                options.insert("align_fill", OrderedJsonValue::Scalar(Value::Bool(true)));
            }
            options.0.retain(|(name, asked)| !asked.is_null() && !LEFT_OUT.contains(&name.as_str()));
            options.0.sort_by(|a, b| a.0.cmp(&b.0));
        }
        Ok(Arc::new(WarmUpInputs {
            config: config.to_string(),
            options: options.to_string(),
            copies: copies.map(str::to_string),
            copies_member: members.copies,
            drops_member: members.drops,
        }))
    }

    fn bytes(&self) -> usize {
        size_of::<Self>() + self.config.len() + self.options.len() + self.copies.as_ref().map_or(0, String::len)
    }
}

/// What a warm-up is a function of within a session, its recorders apart (`Observers`)
#[derive(PartialEq, Eq, Debug)]
pub(crate) struct WarmUpKey {
    pub inputs: Arc<WarmUpInputs>,
    /// The bits of the run's window cycle and of its warm-up's ticks, as the run works them out
    pub window_cycle: u64,
    pub warm_up_ticks: u64,
    /// A build with drills under a recorder that keeps its warm-up from leaving out repeats
    pub drills_step_every_tick: bool,
}

/// What was recorded on the way. A recorder only reads, so a warm-up with more recorders than a run asks for serves it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Observers {
    pub game_states: bool,
    pub shadow: bool,
    pub output_lines: bool,
    pub timetable: bool,
}

impl Observers {
    fn serve(self, asked: Self) -> bool {
        (self.game_states || !asked.game_states) && (self.shadow || !asked.shadow)
            && (self.output_lines || !asked.output_lines) && (self.timetable || !asked.timetable)
    }
}

/// A run where its warm-up has ended and its span begins
#[derive(Clone)]
pub(crate) struct FinishedWarmUp {
    pub observers: Observers,
    pub world: World,
    pub labels: Labels,
    pub lines_statuses: Option<Vec<crate::output_belt_config::DropStatus>>,
    pub fill_report: Option<FillReport>,
    pub fill_ticks: Option<u64>,
    pub relative_start: i64,
    pub late_output_hands: Vec<String>,
    pub latencies: Vec<i64>,
    pub settled: Option<crate::fluid::pacing::Observed>,
    pub warm_up_ran: u64,
    pub drill_warmup_skipped: u64,
    pub full: i64,
    pub repeat_ticks: Option<i64>,
    /// The repeat the drops of late output hands are counted over: `repeat_ticks`, else that of all but the stock of the
    /// containers that only fill
    pub late_repeat_ticks: Option<i64>,
    pub shadow: Option<crate::shadow::Shadow>,
    pub at_cycle_starts: Vec<f64>,
    pub outputs: Vec<usize>,
    pub fluid_outputs: Vec<usize>,
}

fn texts_bytes(texts: &[String]) -> usize {
    slice_bytes(texts) + texts.iter().map(String::len).sum::<usize>()
}

fn labels_bytes(labels: &Labels) -> usize {
    slice_bytes(&labels.containers)
        + labels.containers.iter().map(|(id, items)| id.len() + slice_bytes(items)).sum::<usize>()
        + slice_bytes(&labels.inserters)
        + labels.inserters.iter().map(|(id, _)| id.len()).sum::<usize>()
        + [&labels.machines, &labels.recipes, &labels.belts, &labels.channels, &labels.drills, &labels.output_belt_lines]
            .into_iter().map(|texts| texts_bytes(texts)).sum::<usize>()
}

impl FinishedWarmUp {
    /// The bytes a copy holds, or none for a world with a trace that has no bound
    fn bytes(&self) -> Option<usize> {
        let fill = match self.fill_report.as_ref().and_then(|report| report.fill.as_ref()) {
            Some(BackpressureFill::Cap { changing, .. }) => texts_bytes(changing),
            _ => 0,
        };
        Some(self.world.warmup_clone_bytes()?
            .saturating_add(size_of::<Self>())
            .saturating_add(labels_bytes(&self.labels))
            .saturating_add(self.lines_statuses.as_deref().map_or(0, slice_bytes))
            .saturating_add(fill)
            .saturating_add(texts_bytes(&self.late_output_hands))
            .saturating_add(slice_bytes(&self.latencies))
            .saturating_add(self.settled.as_ref().map_or(0, |settled| settled.balance.to_string().len()))
            .saturating_add(self.shadow.as_ref().map_or(0, crate::shadow::Shadow::warmup_clone_bytes))
            .saturating_add(slice_bytes(&self.at_cycle_starts))
            .saturating_add(slice_bytes(&self.outputs))
            .saturating_add(slice_bytes(&self.fluid_outputs)))
    }

    /// Only the recorders a run asks for, as its own warm-up leaves them
    fn seen_by(mut self, asked: Observers, transitions: bool) -> Self {
        let world = &mut self.world;
        if !transitions {
            world.states = None;
        } else if !asked.game_states {
            // without the game's states the trackers remember nothing of a warm-up
            world.states = Some(States::of(world.inserters.len(), world.machines.len(), world.drills.len(), false));
        }
        if !asked.output_lines {
            self.lines_statuses = None;
            if let Some(belt) = world.belts.output_belt.as_mut() { belt.hands.evidence = None; }
        }
        world.timetable = world.timetable.take().filter(|_| asked.timetable);
        self.shadow = self.shadow.filter(|_| asked.shadow);
        self.observers = asked;
        self
    }
}

/// The warm-ups a session keeps at most, and the bytes they and their keys may hold together: enough for the runs of a few
/// clocks, small enough for a browser worker
const WARM_UPS_KEPT: usize = 32;
const WARM_UPS_KEPT_BYTES: usize = 6 << 20;

struct Kept {
    key: WarmUpKey,
    warm_up: FinishedWarmUp,
    bytes: usize,
}

/// The finished warm-ups, the one asked last at the end; the first are dropped where a bound is passed
pub(crate) struct WarmUps {
    byte_limit: usize,
    kept: Vec<Kept>,
    bytes: usize,
    taken: u64,
}

impl Default for WarmUps {
    fn default() -> Self {
        WarmUps { byte_limit: WARM_UPS_KEPT_BYTES, kept: Vec::new(), bytes: 0, taken: 0 }
    }
}

impl WarmUps {
    /// The bytes it may hold from here on; 0 keeps nothing
    pub(crate) fn limit_bytes(&mut self, byte_limit: usize) {
        self.byte_limit = byte_limit;
        self.make_room(0);
    }

    pub(crate) fn is_on(&self) -> bool {
        self.byte_limit > 0
    }

    pub(crate) fn clear(&mut self) {
        self.kept.clear();
        self.bytes = 0;
    }

    /// The runs that started from a kept warm-up, the warm-ups kept and their bytes
    pub(crate) fn sizes(&self) -> (u64, usize, usize) {
        (self.taken, self.kept.len(), self.bytes)
    }

    pub(crate) fn take_copy(&mut self, key: &WarmUpKey, asked: Observers, transitions: bool) -> Option<FinishedWarmUp> {
        let at = self.kept.iter().rposition(|kept| kept.key == *key && kept.warm_up.observers.serve(asked))?;
        self.kept[at..].rotate_left(1);
        self.taken += 1;
        self.kept.last().map(|kept| kept.warm_up.clone().seen_by(asked, transitions))
    }

    /// Keeps a copy of a finished warm-up, in place of those it serves for. One over the bytes allowed is not copied.
    pub(crate) fn keep(&mut self, key: WarmUpKey, warm_up: &FinishedWarmUp) {
        let Some(bytes) = warm_up.bytes().map(|bytes| bytes.saturating_add(size_of::<Kept>() - size_of::<FinishedWarmUp>() + key.inputs.bytes()))
            .filter(|&bytes| bytes <= self.byte_limit) else { return };
        let dropped = &mut self.bytes;
        self.kept.retain(|kept| {
            let stays = kept.key != key || !warm_up.observers.serve(kept.warm_up.observers);
            if !stays { *dropped -= kept.bytes; }
            stays
        });
        self.make_room(bytes);
        self.bytes += bytes;
        self.kept.push(Kept { key, warm_up: warm_up.clone(), bytes });
    }

    /// Drops the warm-ups asked least recently until one more of `bytes` fits
    fn make_room(&mut self, bytes: usize) {
        while !self.kept.is_empty() && (self.kept.len() >= WARM_UPS_KEPT || self.bytes + bytes > self.byte_limit) {
            self.bytes -= self.kept.remove(0).bytes;
        }
    }
}

#[cfg(test)]
#[path = "warmup_tests.rs"]
mod tests;
