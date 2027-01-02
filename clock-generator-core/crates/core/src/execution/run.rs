//! The clock-run orchestrator, its start and stop rules, and its observations.

use crate::config::{self, Config, RadiusTable};
use crate::{keys, planning};
use crate::serialization::{written::written, OrderedJsonValue};
use crate::plan;
use crate::world::{Control, ControlKind, Leads, Transfers, World};
use crate::contracts::options::{GoOnAt, RunOptions};
use crate::contracts::request::Members;
use serde_json::{value::RawValue, Value};
use std::sync::Arc;
use crate::hash::FxHashMap;
use crate::world::inserter::use_control;
use super::prepare::{
    Prepared, crafts_by_id, crafts_with_backpressure, fill, held_off, kick_start, kick_start_allowed, kick_start_items,
    looping_of, prepared_alone, prepared_with, set_up_the_named_start,
    tracks_prepare_states,
};
use super::outcome::{
    ClockResult, Fields, FillReport, LoopLedger, LoopWork, Loops, PricedSpan, RunOutcome, Stability, StateRepeat, TransferPlan,
    full_output_chests, late_output_hands_check_of,
};
use super::history::TransferHistory;
use crate::session::warmup::{FinishedWarmUp, Observers, WarmUpInputs, WarmUpKey, WarmUps};
use super::repeat_certificate::{ThresholdMargins, PairObservations, RepeatEvidence};
use super::repeat_ledger::{check_fork_step, ForkReason, RepeatProof};
use super::repeat::{
    WarmupBoundaries, installed, orbit_seek_ticks, purely_clocked, repeat_bin_on_period, ticks_until, warm_up_bin,
    whole_ticks_of,
};

type Res<T> = Result<T, String>;

/// `SIMULATION_BUDGET_TICKS` (plan/clock-window-cycle-limit.ts 10)
pub(crate) const SIMULATION_BUDGET_TICKS: f64 = 500_000.0;
const LONG_RUN_MAX_TICKS: i64 = 108_000;

/// `DEFAULT_WARMUP_WINDOW_CYCLES` (unclocked-run.ts 1296)
const DEFAULT_WARMUP_WINDOW_CYCLES: f64 = 10.0;

/// `LCM_STABILITY_TOLERANCE` (unclocked-run.ts 100)
pub(super) const LCM_STABILITY_TOLERANCE: f64 = 1.0;

impl RunOptions {
    /// The timeline option read (recording/timeline.rs `Options::parse`), or none
    pub fn timeline(&self) -> Res<Option<crate::timeline::Options>> {
        self.timeline_recording.as_ref().map(crate::timeline::Options::parse).transpose()
    }
}

impl RunOptions {
    /// Whether the run's builds get the pickup leads (`PickupStartAtTheTake`): "take" or none, yes; "entry", no
    pub fn pickup_leads(&self) -> Res<bool> {
        match self.pickup_start.as_deref() {
            None | Some("take") => Ok(true),
            Some("entry") => Ok(false),
            Some(other) => Err(format!("run option pickup_start {other:?}: neither \"take\" nor \"entry\"")),
        }
    }
}

impl GoOnAt {
    /// The index of the end where the run stops, or None where it goes on at every end
    pub fn stop_index(&self) -> Res<Option<usize>> {
        match &self.stop_at {
            OrderedJsonValue::Scalar(Value::Null) => Ok(None),
            OrderedJsonValue::Scalar(Value::Number(n)) => match n.as_u64().map(|k| k as usize) {
                Some(k) if k < self.window_cycles.len() => Ok(Some(k)),
                _ => Err(format!("go_on_at.stop_at {n}: not an index of the window cycles asked at")),
            },
            other => Err(format!("go_on_at.stop_at {other}: not an index or null")),
        }
    }
}

impl RunOptions {
    pub fn taker_order(&self) -> Res<config::TakerOrder> {
        config::TakerOrder::of(self.competing_takers_order.as_ref())
    }

    /// The lanes' start phases, in the Map's order
    pub fn pickup_phases(&self) -> Res<Vec<(String, Vec<f64>)>> {
        let Some(v) = &self.moving_pickup_phases else { return Ok(vec![]) };
        let bad = || format!("moving_pickup_phases {v}: not a Map of inserter ids to lists of numbers");
        let entries = v.get("~map").and_then(OrderedJsonValue::array).ok_or_else(bad)?;
        entries
            .iter()
            .map(|e| {
                let entry = e.array().ok_or_else(bad)?;
                let id = entry.first().and_then(|v| v.scalar().as_str()).ok_or_else(bad)?;
                let phases = entry.get(1).and_then(OrderedJsonValue::array).ok_or_else(bad)?.iter().map(|p| p.scalar().as_f64().ok_or_else(bad)).collect::<Res<Vec<f64>>>()?;
                Ok((id.to_string(), phases))
            })
            .collect()
    }
}

/// What a clock run is made from
pub struct RunInput<'a> {
    pub config: &'a Config,
    pub options: &'a RunOptions,
    pub data: &'a config::FactorioGameData,
    pub radius: &'a RadiusTable,
    /// The planned build's preparation, where the caller made it once for the run's world (`prepared`); else it is made
    pub prepared: Option<&'a Prepared>,
    /// Keep the sums after every tick of the loss trials (`RunOutcome.loss_series`), for a run being compared
    pub loss_series: bool,
    /// The members of the result asked for
    pub members: Members,
    /// A run of the copies (`runOnSharedLanes`): the config with its later copies and the rows of shared lanes; None
    /// for every other run
    pub copies: Option<&'a crate::copies::Copies>,
}

/// Where a run tells its reader the World as it stands (the comparison's record points)
pub type Reader<'r> = &'r mut dyn FnMut(&str, &World);

/// Whether a clock of the game runs through the steps of a run (`runThroughTicks`): one of a whole-tick window cycle, and
/// one of a p/q-tick window cycle where the run asks `counter_runs_through`
fn runs_through(scale: i64, counter_runs_through: bool) -> bool {
    scale == 1 || counter_runs_through
}

/// `resetAll(starts_clock)` over the clocks a run put its inserters on (ClockedEnableControl.reset): a clock that runs
/// through keeps its count where the reset does not start the clock; any other counts from this tick, dark for its latency
/// where the reset starts it (`latencies`, by inserter: build/controls.rs builds `dark_until` at the latency) and not at all
/// otherwise
fn reset_clocks(world: &mut World, starts_clock: bool, counter_runs_through: bool, latencies: &[i64]) {
    let tick = world.tick;
    // the registry holds every clock the configurable factory made: the inserters' and the drills' (`latencies` in the
    // order inserters, then drills)
    let controls = world.inserters.iter_mut().map(|a| &mut a.control).chain(world.drills.iter_mut().map(|d| &mut d.control));
    for (control, &latency) in controls.zip(latencies) {
        // a planner's clock (no clock of the game) never runs through: it starts again with every step
        let game = control.is_game_clock;
        if let ControlKind::FloatClock(clock) = &mut control.kind {
            if !game || starts_clock || !counter_runs_through {
                clock.reset(tick, if starts_clock { latency } else { 0 });
            }
        }
        if let ControlKind::Clock { scale, offset, dark_until, .. } = &mut control.kind {
            if game && runs_through(*scale, counter_runs_through) && !starts_clock {
                continue;
            }
            *offset = -tick;
            *dark_until = if starts_clock { latency } else { 0 };
        }
    }
    planning::reset_planner_clocks(world);
    world.controls_changed();
}

/// Whether an inserter of the config has no configured control: its override AUTO or none (`hasOverride` false)
fn on_the_planner(c: &config::InserterConfig) -> bool {
    c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_none_or(|e| e.mode == "AUTO")
}

/// The planner factory's control (`EnableControlFactory.createForEntityId`, inserter-enable-control-factory.ts 146-213) of
/// each inserter of a cold run with no configured control, by id, in `createForEntityId`'s order: an output inserter of
/// the plan is refused by name (its tree in a cold run is not ported; no run); one with a run clock is on
/// `unplannedInserterClocked`; a fuel-only one with none (always in TypeScript, reached by no request) and any other are
/// refused by name. The branch before (results that come too rarely) is refused by the plan. In a run of the copies an
/// inserter of a later copy takes the control the factory makes for its twin in the config's copy (`twinOf`,
/// unclocked-run.ts 1331-1337): the twin's clock of `clocks`, made over every copy's build on the twin's crafting
/// share, never the clock made for the later copy's own id, whose machine has no planned share.
fn cold_planner_controls(build: &config::Build, b: &plan::PlanBuild, plan: &plan::Plan, clocks: &[plan::InserterClock]) -> Res<Vec<(String, Control)>> {
    let mut out = Vec::new();
    for id in build.planner_inserter_ids() {
        let twin = crate::copies::twin_of(&id);
        if plan.all_output_inserters.contains(&twin) {
            return Err(format!("{id}: a planner's control of an output inserter in a cold run (not ported)"));
        }
        if let Some(c) = clocks.iter().find(|c| c.inserter == twin) {
            let control = planning::unplanned_clock(c)?;
            out.push((id, control));
            continue;
        }
        let pa = b.inserters.iter().find(|p| p.key == twin).ok_or(format!("{id}: not an inserter of the plan's build"))?;
        // a fuel-only inserter with no clock is always in TypeScript; none on the planner's control lacks one (only the
        // config's ALWAYS has none, and that one is configured), so it is refused by name
        if plan::fuel_only(b, pa) {
            return Err(format!("{id}: a fuel-only inserter with no clock of its own on the planner's control (always in TypeScript; no run reaches it)"));
        }
        return Err(format!("{id}: a planner's control in a cold run (not ported)"));
    }
    Ok(out)
}

/// The unplanned inserters' clocks of a cold run (`withEnableControls`, unclocked-run.ts 1285-1295), over the cold build's
/// registry (every copy's in a run of the copies), the fuel clocks on the plan's crafting shares
fn cold_inserter_clocks(b: &plan::PlanBuild, plan: &plan::Plan) -> Res<Vec<plan::InserterClock>> {
    let shares = if b.inserters.iter().any(|a| plan::fuel_only(b, a)) { plan::crafting_shares(b, plan)? } else { Vec::new() };
    plan::unplanned_inserter_clocks(b, plan.window_cycle_ticks()?, Some(&shares), &plan.off())
}

/// The controls that a planning run sets on its prepared build: the configured ones and the planner's
#[allow(clippy::too_many_arguments)]
fn planning_controls(build: &config::Build, world: &World, labels: &config::Labels, plan: &plan::Plan, clocks: &[plan::InserterClock], exact: Option<crate::fraction::Fraction>, window_cycle: config::WindowCycle, relative_start: i64, asked: planning::PlanningOptions) -> Res<planning::PlannerControls> {
    let configured = build.configured_controls(exact, window_cycle)?;
    planning::controls_of(world, labels, &build.plan_build(), plan, clocks, relative_start, asked, &configured)
}

/// `prepare_only`, and why a planning run with no options refuses the build on that preparation: at its plan, its inserter
/// clocks or its controls. A target that counts an item destroyed prepares nothing (`prepared_with`), so it gives no ticks
/// and crafts. A window cycle over the budget is no refusal here: a generation plans such a build again on a shorter one.
#[allow(clippy::type_complexity)]
pub fn prepare_with_controls(config: &Config, data: &config::FactorioGameData, radius: &RadiusTable, fractional_swings: bool) -> Res<(Option<(u64, Vec<(String, i64)>)>, Option<String>)> {
    let build = config::build_of(config, data)?;
    let (setpoint, overrides) = plan::targets_of(&config.setpoint, config.overrides.as_ref())?;
    let (prepared, world, labels) = if setpoint.destroyed {
        let (world, labels) = config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
        (None, world, labels)
    } else {
        let (ticks, world, labels) = prepared_alone(&build, data, radius)?;
        (Some((ticks, crafts_by_id(&world, &labels))), world, labels)
    };
    let b = build.plan_build();
    let controls = || {
        let counts: Vec<i64> = prepared.iter().flat_map(|(_, crafts)| crafts).map(|(_, crafts)| *crafts).collect();
        let plan = plan::plan_of(&b, &setpoint, &overrides, &counts, fractional_swings, &mut || crafts_with_backpressure(config, data, radius))?;
        let clocks = cold_inserter_clocks(&b, &plan)?;
        let period = plan.ticks_of_cycles(plan.recipe_lcm)?;
        let window_cycle = (period.to_decimal(), plan.exact.map(|_| period));
        planning_controls(&build, &world, &labels, &plan, &clocks, None, window_cycle, world.tick, Default::default())
    };
    let refused = controls().err();
    Ok((prepared, refused))
}

pub fn refused_before_the_run(input: &RunInput, build: Option<&crate::config::Build>) -> Res<()> {
    if input.copies.is_some_and(|c| c.trace.is_some()) && !input.members.copies {
        return Err("copies trace: request the copies member".into());
    }
    let o = input.options;
    let planning = o.cold_start != Some(true);
    // `keep_output_buffers` acts on the planned build only (unclocked-run.ts 823, 1112), which a cold run leaves: no run
    // asks it there, so it stays unproven and refused
    if o.keep_output_buffers == Some(true) && !planning {
        return Err("run option keep_output_buffers in a cold run (no run asks it; not ported)".into());
    }
    if let Some(n) = o.warmup_window_cycles {
        if !(n.fract() == 0.0 && (0.0..=9007199254740991.0).contains(&n)) {
            return Err(format!("run option warmup_window_cycles {n}: not a whole number of at least 0 (not ported)"));
        }
    }
    match o.decider_order.as_deref() {
        None | Some("built" | "reversed") => {}
        Some(d) => return Err(format!("run option decider_order {d}: neither built nor reversed")),
    }
    // The timeline's settle options as `recordSimulationTimeline` gives them.
    if let Some(t) = o.timeline()? {
        if let Some(n) = t.settle_window_cycles {
            if !(n.fract() == 0.0 && (0.0..=9007199254740991.0).contains(&n)) {
                return Err(format!("timeline_recording settle_window_cycles {n}: not a whole number (not ported)"));
            }
        }
        if let Some(n) = t.settle_ticks {
            if !(n.fract() == 0.0 && (0.0..=9007199254740991.0).contains(&n)) {
                return Err(format!("timeline_recording settle_ticks {n}: not a nonnegative whole tick (TypeScript asserts)"));
            }
        }
    }
    match (input.copies.is_some(), o.build_copies.is_some()) {
        (true, _) if planning => return Err("a planning run of the copies".into()),
        (false, true) => return Err("a run of the copies (build_copies) without its copies record".into()),
        (true, false) => return Err("a copies record for a run without build_copies".into()),
        _ => {}
    }
    // a cold run's inserters with no configured control go to the planner's factory (`cold_planner_controls`): ported for
    // a fuel-only inserter and one that takes only by-products (their clocks), in a run of the copies for a fuel-only one
    // only; the rest, decided by the config, here
    if !planning && input.config.inserters.iter().any(on_the_planner) {
        let made;
        let build = match build {
            Some(b) => b,
            None => {
                made = config::build_of(input.config, input.data)?;
                &made
            }
        };
        let b = build.plan_build();
        for id in build.planner_inserter_ids() {
            let pa = b.inserters.iter().find(|p| p.key == id).ok_or(format!("{id}: not an inserter of the plan's build"))?;
            let fuel_only = plan::fuel_only(&b, pa);
            if !(fuel_only || plan::by_product_only(&b, pa)) {
                return Err(format!("{id}: a planner's control in a cold run (not ported)"));
            }
            // no generation leaves a by-product-only inserter to the planner in a run of the copies (it is clocked there)
            if input.copies.is_some() && !fuel_only {
                return Err(format!("{id}: a by-product-only inserter on the planner's control in a run of the copies (not ported)"));
            }
        }
    }
    // the output lines hold the copies the setpoint asks for, or the run is refused
    crate::output_belt_config::graph_copies_refused(input.config)?;
    // the output belt (build/output_belt.rs): the kinds not yet ported, refused by name before any tick
    if input.config.output_belt.is_some() {
        // a run of the copies puts the belt in with its shared lanes (`installOutputBelt`); a planning run of one copy puts
        // it into its planned build (below)
        if o.output_belt == Some(true) && planning && input.copies.is_some() {
            return Err("a planning run of the copies with the output belt (withTheOutputBelt on the planned build)".into());
        }
        // a one-copy loss trial with the belt shuts its end (execution/loss.rs)
    }
    // an export lane (execution/exports.rs): a run of the copies holds each copy's products to their rates; its check reads
    // the final history, refused below as the member is
    let exports = input.config.belts.iter().flat_map(|b| &b.lanes).any(|l| l.consumption_per_second.is_some());
    // the loss trials' options, read before any tick; a run of the copies keys its trials with the lanes, which only a
    // trial of the copies (`copies`, as `runOnSharedLanes` gives it) does
    if let Some(v) = &o.disturbance_trial {
        let trial = crate::loss::TrialOptions::parse(v)?;
        if input.copies.is_some() && trial.copies.is_none() {
            return Err("a loss trial of a run of the copies without its copies (stateKeyWithLanes with no lanes)".into());
        }
        if let Some(r) = o.exact_window_cycle.filter(|_| trial.window_cycle_ticks.fract() != 0.0) {
            // The loss can state its own duration even when the run leaves its top-level duration implicit.
            let bin = crate::fraction::Fraction::of(r.numerator, r.denominator).ok()
                .filter(|p| p.numerator() > 0.0 && p.denominator() == r.denominator && p.to_decimal() == trial.window_cycle_ticks)
                .and_then(config::exact_subtick_clock);
            if bin.is_none() {
                return Err("a loss trial on a window cycle that is not whole under an exact_window_cycle (not ported)".into());
            }
        }
    }
    // A verified trial duration carries its reduced safe pair and agrees with any separately stated period.
    if let Some(r) = o.exact_window_cycle {
        let whole = |x: f64| x.fract() == 0.0 && x > 0.0 && x <= 9007199254740991.0;
        if !(whole(r.numerator) && whole(r.denominator)) {
            return Err("an exact_window_cycle that is not a ratio of safe positive integers".into());
        }
        let reduced = crate::fraction::Fraction::of(r.numerator, r.denominator)?;
        if reduced.denominator() != r.denominator {
            return Err("an exact_window_cycle that is not whole (its p/q from the ratio, not ported)".into());
        }
        if o.window_cycle_ticks.is_some_and(|w| w != r.numerator / r.denominator) {
            return Err("an exact_window_cycle other than the window_cycle_ticks (not ported)".into());
        }
    }
    // `go_on_at` (goOnStopOf, unclocked-run.ts 1478-1486, which asserts the first three; the others the core's own)
    if let Some(g) = &o.go_on_at {
        if o.align_fill != Some(true) {
            return Err("go_on_at: A run told where to stop is one something is put into (on_context)".into());
        }
        if o.observation_ticks.is_some() {
            return Err("go_on_at: A run told where to stop runs its window cycles, not observation_ticks".into());
        }
        let cycles = o.simulate_window_cycles.unwrap_or(1.0);
        let fine = g.window_cycles.iter().enumerate().all(|(at, &n)| n.fract() == 0.0 && n > 0.0 && n < cycles && (at == 0 || n > g.window_cycles[at - 1]));
        if !fine {
            return Err("go_on_at: the counts to stop at must be whole, rising and fewer than the run's window cycles (TypeScript asserts)".into());
        }
        g.stop_index()?;
        if input.copies.is_none() {
            return Err("go_on_at on a run that is not of the copies (no caller asks one; not ported)".into());
        }
        if o.disturbance_trial.is_some() {
            return Err("go_on_at with loss trials (no caller asks both; not ported)".into());
        }
        // a run that ends with its first whole repeat can reach several of the ends at one tick
        if o.orbit_judging == Some(true) {
            return Err("go_on_at with orbit_judging (no caller asks both)".into());
        }
    }
    // a run that goes on past its span, or that is asked where to stop, would go on from a span that ended early
    if o.stop_off_output.is_some() && (o.go_on_at.is_some() || o.prove_repeat_cycles.is_some() || o.disturbance_trial.is_some() || o.orbit_judging == Some(true)) {
        return Err("stop_off_output with go_on_at, prove_repeat_cycles, disturbance_trial or orbit_judging (no caller asks both)".into());
    }
    match o.stock_detail.as_deref() {
        None | Some("full" | "loop-windows" | "wake-ups" | "hands" | "hand-items" | "hand-inputs") => {}
        Some(d) => return Err(format!("the stock detail {d}")),
    }
    // `runAlone`'s recorders: a run of the cold build without loss trials (no reader asks a planning run or a trial)
    if input.members.drops && planning {
        return Err("drops: a planning run (no reader records one)".into());
    }
    if input.members.drops && o.disturbance_trial.is_some() {
        return Err("drops: a run with loss trials (no reader records one)".into());
    }
    if input.members.final_history || exports {
        let (setpoint, _) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
        if setpoint.destroyed {
            let made;
            let build = match build {
                Some(b) => b,
                None => {
                    made = config::build_of(input.config, input.data)?;
                    &made
                }
            };
            if let Some(id) = crate::history::always_enabled(&build.plan_build()).first() {
                return Err(format!("final_history: windowsOfThePlanWhereInsertersRunFree: {id} is left always enabled under a destroyed target"));
            }
        }
    }
    // a fed lane its feeders never fill throws in `installSharedLanes`: refused here, before the prepare
    if let Some(c) = input.copies {
        crate::copies::feeders_fill(c.install_config(input.config), &c.rows)?;
    }
    if planning {
        for control in input.config.inserters.iter().filter_map(|a| a.overrides.as_ref()?.enable_control.as_ref()) {
            if !matches!(control.mode.as_str(), "AUTO" | "ALWAYS" | "CLOCKED") {
                return Err(format!("a planning run with a configured {} control (ConfigurableEnableControlFactory, not ported)", control.mode));
            }
        }
    }
    Ok(())
}

/// Run the prepared build and collect the observations selected by the caller.
///
/// A phase-crossings request returns its trace just after the clock reset. An ordinary run warms up,
/// then starts the recorded span. Selected recorders take their initial readings here, including
/// timeline tick zero. After each successful [`step`](crate::step), collect selected wake activations,
/// fuel levels, stock, timeline and judged shadow in that order. When stock is enabled without a
/// usable stock recorder, the run can read drop room after the first tick if the held count rises.
/// The repeat test precedes the decision to stop or continue at a requested copies boundary.
///
/// At the end of the span, project the selected timeline, seal recorded transitions and capture transfer
/// history. An extra repeat-output span and selected loss trials can advance the live world before the
/// selected copies and lane values and drops are read. A run that records drops can include
/// the extra span, so its last drop tick can be later than the end of the recorded span. The run
/// refuses requests that combine drops with loss trials.
///
/// A requested copies trace continues on the live world. A requested output-block replay uses a clone
/// of that world. Finally, read the final hand drops, take the timetable if
/// present, and capture the requested plan snapshots for the outcome.
pub fn clock_run(input: &RunInput, read: Option<Reader>) -> Res<ClockResult> {
    run_clock(input, read, false, None)
}

/// `clock_run` that starts from a warm-up kept in the session where one fits, and keeps its own where none does
pub(crate) fn clock_run_from_kept_warm_ups(
    input: &RunInput,
    warm_ups: Option<(&mut WarmUps, &Arc<WarmUpInputs>)>,
) -> Res<ClockResult> {
    run_clock(input, None, false, warm_ups)
}

pub(crate) fn check_fluid_clock(input: &RunInput) -> Res<ClockResult> {
    run_clock(input, None, true, None)
}

/// Look for a closed state from the build's start. The interval between equal states
/// is also the next repeat, so its denials and production are measured independently
/// of the history span requested by the caller.
fn settled_fluid(
    mut world: World,
    labels: &[String],
    pacing: &crate::fluid::pacing::Pacing,
    plan: &crate::plan::Plan,
    whole_period: Option<i64>,
) -> Res<Option<crate::fluid::pacing::Observed>> {
    let Some((bin, keyed_from)) = warm_up_bin(installed(&world), whole_period, SIMULATION_BUDGET_TICKS - 1.0)? else {
        return Ok(None);
    };
    let start = world.tick;
    let denied = |world: &World| world.casting.as_ref().map_or(0, |stock| stock.denied_pickups);
    let mut seen: FxHashMap<_, (i64, Vec<_>, u64)> = FxHashMap::default();
    let mut key = keys::StateKey::default();
    world.states = None;
    world.transfers = None;
    world.timetable = None;
    world.leads = None;
    for boundary in 0..=6 {
        let ticks = bin * boundary;
        while world.tick < start + ticks {
            crate::step(&mut world)?;
        }
        if ticks < keyed_from {
            continue;
        }
        keys::key_into(&mut world, false, &mut key)?;
        let counts = pacing.capture(&world, labels)?;
        if let Some((first_tick, opening, first_denied)) = seen.get(&key) {
            let repeat = u32::try_from(ticks - first_tick).expect("a bounded fluid repeat");
            let base = plan.total_duration_ticks;
            let phase = crate::fraction::Fraction::parse(plan.recipe_lcm)?;
            if crate::fraction::Fraction::whole(repeat.into()).div(&base)?.div(&phase)?.denominator() != 1.0 {
                continue;
            }
            let mut observed = pacing.observed_balance(repeat, base, opening, &counts)?;
            let repeat_denied = denied(&world) - first_denied;
            observed.holds &= repeat_denied == 0;
            observed.balance["settling"] = serde_json::json!({
                "first_repeat_tick": first_tick,
                "startup_denied_pickups": first_denied,
                "repeat_denied_pickups": repeat_denied,
            });
            if let Some(timeline) = pacing.record_timeline(&world, labels, true)? {
                world.sched.fluid_timeline = Some(timeline);
                let end = world.tick + i64::from(repeat);
                while world.tick < end {
                    crate::step(&mut world)?;
                }
                observed.holds &= world.sched.fluid_timeline.take().expect("a fallback timeline").deliveries_fit();
            }
            return Ok(Some(observed));
        }
        seen.insert(std::mem::take(&mut key), (ticks, counts, denied(&world)));
    }
    Ok(None)
}

fn run_clock(
    input: &RunInput,
    mut read: Option<Reader>,
    check_fluid: bool,
    mut warm_ups: Option<(&mut WarmUps, &Arc<WarmUpInputs>)>,
) -> Res<ClockResult> {
    let o = input.options;
    // a planning run goes on from the prepared planned build, on the planner's controls (planning/controls.rs)
    let planning = o.cold_start != Some(true);
    if planning && o.fill_start == Some(true) {
        return Err("a planning run with the fill".into());
    }
    if planning && input.config.drills.iter().flat_map(|d| &d.configs)
        .filter_map(|d| d.overrides.as_ref()?.enable_control.as_ref())
        .any(|c| !matches!(c.mode.as_str(), "AUTO" | "ALWAYS" | "CLOCKED")) {
        return Err("a planning run with an unsupported configured drill control (ConfigurableEnableControlFactory)".into());
    }
    let has_reader = read.is_some();
    let mut tell = |at: &str, w: &World| {
        if let Some(r) = read.as_mut() {
            r(at, w);
        }
    };
    let build = config::build_for_run(input.config, input.data)?;
    if input.copies.is_some_and(|copies| copies.copies > 1 && !copies.rows.is_empty())
        && build.fluid_layout.is_some()
    {
        return Err(crate::fluid::pacing::issue(crate::fluid::Issue::SharedLanes));
    }
    // what the config and the options refuse (a copies run's options among them): before the prepare's first tick
    refused_before_the_run(input, Some(&build))?;
    // a run of the copies (`runOnSharedLanes`): its cold build is the config with its later copies, on the rows' lanes
    let copies = input.copies;
    // the planned build: prepare, then the plan (or both as the caller kept them for this world)
    let made;
    let prep = match input.prepared {
        Some(p) => p,
        None => {
            made = prepared_with(&build, input, &mut tell)?;
            &made
        }
    };
    let prepare_ticks = prep.ticks;
    let plan = &prep.plan;
    let cold_config = copies.map_or(input.config, |c| &c.all);
    let expanded;
    let cold_build = match copies {
        Some(c) => {
            expanded = config::build_of_copies(&c.all, input.config, input.data)?;
            &expanded
        }
        None => &build,
    };
    // `withEnableControls` makes the unplanned clocks over the cold build's registry: every copy's. Always from the run's
    // own config (`always_enabled_by_config`): the prepared plan's were made from the config that prepared the world,
    // whose controls the world's key leaves out. The fuel clocks read the plan's crafting shares (`plannedCraftingShares`
    // over the cold build's registry, unclocked-run.ts 1247; only the fuel clocks read them)
    let cold_plan_build = cold_build.plan_build();
    let inserter_clocks = cold_inserter_clocks(&cold_plan_build, plan)?;
    // the products that leave on belts, of every copy (`exportedProductsOf`, execution/exports.rs): the output check holds
    // them to their rates from the final history, the loss trials in bins
    let exported = crate::export::exported_items(&cold_plan_build, copies.is_some())?;
    // the inserters that take the setpoint's item back off the belts its output inserters drop it onto: what they take is
    // not output
    let output_taker_keys = crate::export::output_takers(&cold_plan_build, |key| plan.all_output_inserters.iter().any(|id| id == key));

    // the config the install of the output section reads: a run of the copies reads the copies record's where given
    let lines_config = copies.map_or(input.config, |c| c.install_config(input.config));
    // the member for a config that states `output_lines`; for one of the hand section, or of neither, where asked
    let lines_asked = input.members.output_lines.unwrap_or_else(|| lines_config.output_lines.is_some());
    // the cold build with its counters (recordedBuildOf), on its controls (`withEnableControls`); for a planning run the
    // prepared planned build
    let span_timetable = (!planning || check_fluid) && o.record_timetable == Some(true) && o.timetable_span_only == Some(true);
    let counter_runs_through = o.counter_runs_through == Some(true);
    let orbit_judging = o.orbit_judging == Some(true);
    // `fill_late_output_hands`: only `true` is asked (`=== true` in TypeScript); false stands as not asked
    let fill_late = o.fill_late_output_hands == Some(true);
    if fill_late && !planning {
        return Err("run option fill_late_output_hands outside a planning run".into());
    }
    let belt_inputs_on_latch = o.belt_inputs_on_latch == Some(true);
    if belt_inputs_on_latch && !fill_late {
        return Err("run option belt_inputs_on_latch without fill_late_output_hands".into());
    }
    let exact_output_hands = o.exact_output_hands == Some(true);
    if exact_output_hands && !planning {
        return Err("run option exact_output_hands outside a planning run".into());
    }
    let one_output_cycle = o.one_output_cycle == Some(true);
    if one_output_cycle && !exact_output_hands {
        return Err("run option one_output_cycle without exact_output_hands".into());
    }
    let planning_options = planning::PlanningOptions { fill_late_output_hands: fill_late, belt_inputs_on_latch, exact_output_hands, one_output_cycle };
    // runWindowCyclesOf: the window cycle stated, else the ratio's decimal (the option's, or under a rate pair the composed
    // period, whose ratio the run's duration carries), else the plan's cycles
    // the timeline's window cycle where the run states none (`options.window_cycle_ticks ?? timeline_recording.window_cycle_ticks`)
    let timeline = o.timeline()?;
    let stated = o.window_cycle_ticks.or(timeline.as_ref().map(|t| t.window_cycle_ticks));
    let period = match (stated, o.exact_window_cycle) {
        (_, Some(r)) => Some(crate::fraction::Fraction::of(r.numerator, r.denominator)?),
        (None, None) => Some(plan.ticks_of_cycles(plan.recipe_lcm)?),
        (Some(_), None) => None,
    };
    let w = stated.or_else(|| period.map(|p| p.to_decimal())).expect("a stated or computed cycle");
    if !(w.is_finite() && w > 0.0) {
        return Err("a window cycle that is not a positive number".into());
    }
    // Exact rate pairs carry a reduced fraction of safe whole numbers. Compare it to the budget before narrowing.
    let exact_period = period.filter(|_| o.exact_window_cycle.is_some() || plan.exact.is_some());
    // What a configured window without a window cycle of its own counts on. A stated duration that is the plan's keeps the plan's ratio.
    let window_cycle = (w, exact_period.or_else(|| plan.exact.and_then(|_| plan.ticks_of_cycles(plan.recipe_lcm).ok()).filter(|p| p.to_decimal() == w)));
    let over_budget = |ticks, exact: Option<crate::fraction::Fraction>| match exact {
        Some(p) => p.numerator() as i128 >= p.denominator() as i128 * SIMULATION_BUDGET_TICKS as i128,
        None => ticks >= SIMULATION_BUDGET_TICKS,
    };
    let refused_window = if over_budget(w, exact_period) {
        Some(w)
    } else if plan.has_output_shares && (stated.is_some() || o.exact_window_cycle.is_some()) {
        // The weighted planner may pass an oversized ordinary repeat to this check. A supplied
        // run duration cannot make those transfers a valid allocation.
        let planned = plan.ticks_of_cycles(plan.recipe_lcm)?;
        over_budget(planned.to_decimal(), plan.exact.map(|_| planned)).then(|| planned.to_decimal())
    } else {
        None
    };
    if let Some(w) = refused_window {
        // `runWindowCyclesOf` throws the caller's `ClockWindowCycleLimitError` (unclocked-run.ts 852-865): for a made target
        // the refusal names what its rejection holds, so that the error can be made from it (core-result.ts `mirroredErrorOf`);
        // a destroyed target's terminal count (`plannedOutputSwingCount` of its output inserters) is not named
        if plan.counts_destroyed() {
            return Err("a window cycle over the simulation budget (threw)".into());
        }
        return Err(format!(
            "a window cycle over the simulation budget (threw): window cycle {w} ticks, limit {SIMULATION_BUDGET_TICKS} ticks, terminal swing count {}, base cycle {} ticks, lcm {} computed, {} used",
            plan.swings.to_decimal(),
            plan.total_duration_ticks.to_decimal(),
            plan.computed_lcm,
            plan.recipe_lcm
        ));
    }
    let whole_period = whole_ticks_of(w, exact_period);
    if whole_period == Some(0) {
        // under 1e-6 ticks: TypeScript's bins are then 0 and its `% 0` NaN (never keyed); the core's would divide by 0
        return Err(format!("a window cycle of {w} ticks, whose p/q has p = 0"));
    }
    // the recorded span, known from the window cycle and the options: refused before the fill and the warm-up
    let recorded_asked = o.observation_ticks.unwrap_or(w * o.simulate_window_cycles.unwrap_or(1.0));
    if !(recorded_asked.is_finite() && recorded_asked >= 0.0) {
        return Err(format!("a recorded span of {recorded_asked} ticks"));
    }
    // a timeline of a settled window cycle warms up for its settle window cycles where more, or for its settle ticks
    // exactly (runWindowCyclesOf, unclocked-run.ts 1355-1367)
    let asked_cycles = libm::fmaximum(o.warmup_window_cycles.unwrap_or(DEFAULT_WARMUP_WINDOW_CYCLES), timeline.as_ref().and_then(|t| t.settle_window_cycles).unwrap_or(0.0));
    let budget_cycles = ((SIMULATION_BUDGET_TICKS - 1.0) / w).floor();
    let cycles = libm::fminimum(asked_cycles, budget_cycles);
    let warm_up_ticks = match timeline.as_ref().and_then(|t| t.settle_ticks) {
        None => w * cycles,
        Some(t) if t <= w * budget_cycles => t,
        Some(_) => return Err("The exact timeline start exceeds the warm-up tick budget (TypeScript asserts)".into()),
    };

    let judge_settled_fluid = plan.fluid_pacing.is_some() && (check_fluid || !planning);
    // What the run starts its span from: a warm-up that an earlier run of the session finished, else its own. A run that is
    // read on the way, a check of a fluid plan and a run that ends before the warm-up make their own.
    let observers = Observers {
        game_states: input.members.transitions && o.factorio_states != Some(false),
        shadow: input.members.shadow,
        output_lines: lines_asked && (o.output_belt == Some(true) || copies.is_some()),
        timetable: !planning && o.record_timetable == Some(true) && !span_timetable,
    };
    let warm_up_key = warm_ups.as_ref().filter(|_| !has_reader && !check_fluid && o.phase_crossings.is_none()).map(|(_, inputs)| WarmUpKey {
        inputs: Arc::clone(inputs),
        window_cycle: w.to_bits(),
        warm_up_ticks: warm_up_ticks.to_bits(),
        // what else a drill's warm-up reads of a timeline and of the observers: whether it may leave out its repeats
        drills_step_every_tick: cold_config.drills.as_ref().is_some_and(|d| !d.configs.is_empty())
            && (o.timeline_recording.is_some() || lines_asked || observers.game_states),
    });
    let kept_warm_up = match (warm_ups.as_mut(), warm_up_key.as_ref()) {
        (Some((store, _)), Some(key)) => store.take_copy(key, observers, input.members.transitions),
        _ => None,
    };
    let warmup_reused = kept_warm_up.is_some();
    let warmed_up = match kept_warm_up {
        Some(kept) => kept,
        None => {
            // the status of each drop of the config's `output_lines`, as the install takes them (one of the three install sites)
            let mut lines_statuses: Option<Vec<crate::output_belt_config::DropStatus>> = None;
            let (mut world, mut labels) = if planning && !check_fluid {
                prep.planned.clone().ok_or("a planning run with no planned build")?
            } else {
                // an AUTO inserter's control, the planner's factory's, made where the World is built (no write after it)
                let auto = if check_fluid {
                    cold_build.planner_inserter_ids().into_iter().map(|id| (id, Control::always())).collect()
                } else {
                    cold_planner_controls(cold_build, &cold_plan_build, plan, &inserter_clocks)?
                };
                let (mut world, mut labels) = o.world_on_window_cycle(cold_build, input.data, input.radius, true, &auto, Some(window_cycle))?;
                world.leads = if o.pickup_leads()? { Some(Leads::of(&world)) } else { None };
                world.transfers = Some(Transfers::of(&world));
                // the config's output belt in a one-copy run (`withTheOutputBelt`): at tick 0, as both its places put it in
                // install site: the cold run of one copy
                if copies.is_none() && o.output_belt == Some(true) {
                    lines_statuses = prep.output_lines.install(&mut world, &mut labels, input.config, lines_asked)?;
                }
                // the rows' lanes, before the first tick (`on_context`: installSharedLanes)
                if let Some(c) = copies {
                    // `installSharedLanes` ends with the config's output belt; both read the copies record's config where given.
                    // Install site: the run of the copies
                    lines_statuses = crate::copies::install(&mut world, &mut labels, input.config, c)?.statuses.filter(|_| lines_asked);
                    // what the lanes verdict reads (`copyLaneTakes`'s recorders), where asked, and where a run asked at ends reads
                    // what the copies made at each (`go_on_at`)
                    if input.members.copies || o.go_on_at.is_some() {
                        let (setpoint, _) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
                        let ends = c.record_ends.clone().unwrap_or_else(|| plan::output_ends(&build.plan_build(), &setpoint));
                        let mut record = crate::copies_record::CopiesRecord::of(&world, &labels, c.install_config(input.config), &c.rows, ends.as_ref())?;
                        if let Some(request) = &c.trace { record.trace = Some(crate::copies_trace::Trace::new(request, &world, &labels)?); }
                        world.copies_record = Some(Box::new(if input.members.copies { record } else { record.made_only() }));
                    }
                }
                if !lines_asked {
                    if let Some(belt) = world.belts.output_belt.as_mut() { belt.hands.evidence = None; belt.join_paths(); }
                }
                // `runAlone`'s recorders (`recordInserters`, on_context), where asked: before the fill, as the copies record
                if o.record_timetable == Some(true) && !span_timetable {
                    world.timetable = Some(crate::timetable::Record::of(&world, &labels));
                }
                if input.members.drops {
                    world.drops_record = Some(Box::new(crate::drops_record::DropsRecord::of(&world, &labels)?));
                }
                (world, labels)
            };
            // a planning run puts the output belt into its planned build after `setUpTheStart` (below)
            if let Some(pacing) = &plan.fluid_pacing {
                pacing.set_caster_cadence(&mut world, &labels.machines)?;
            }
            // the state transitions, where asked: on the run's build from here (a planning run's from its warm-up, whose first
            // tick replaces whatever its prepare left in the trackers' memory; checked below)
            if input.members.transitions && world.states.is_none() {
                world.states = Some(crate::states::States::of(world.inserters.len(), world.machines.len(), world.drills.len(), o.factorio_states != Some(false)));
            }
            let outputs: Vec<usize> = plan
                .all_output_inserters
                .iter()
                .map(|id| labels.inserters.iter().position(|(l, _)| l == id).ok_or(format!("output inserter {id} not in the build")))
                .collect::<Res<_>>()?;
            // of the inserters that carry several items, those of the output (of every copy), those onto a belt and those that
            // take a product back off its output belts count each item
            let target = plan.made_item.as_ref().and_then(|item| world.items.iter().position(|i| i == item));
            for (arm, (id, _)) in world.inserters.iter_mut().zip(&labels.inserters).filter(|(arm, _)| arm.items.len() > 1) {
                arm.output_item = target.filter(|_| if copies.is_some() { plan.all_output_inserters.contains(&crate::copies::twin_of(id)) } else { plan.all_output_inserters.contains(id) });
                if arm.output_item.is_some() || matches!(arm.drop, crate::world::Drop::Belt { .. }) || exported.iter().any(|e| e.takers.contains(id)) || output_taker_keys.contains(id) {
                    arm.dropped_by_item = vec![0.0; world.items.len()];
                }
            }
            let fluid_outputs: Vec<usize> = if plan.fluid_per_cycle.is_some() {
                plan.output_machines.iter().map(|id|
                    labels.machines.iter().position(|l| l == id).ok_or(format!("output machine {id} not in the build")))
                    .collect::<Res<_>>()?
            } else { vec![] };

            // the fill (backpressureBuildOf, unclocked-run.ts 1000-1026), its ticks the run's preparation
            let (mut fill_report, mut fill_ticks, mut relative_start) = (None, None, 0);
            // the kick start of the cold build (`withTheColdStart`), or after the fill (backpressureBuildOf): once
            let looping = looping_of(&world);
            let asked = kick_start_items(cold_config)?;
            kick_start_allowed(&looping, asked)?;
            let mut kicked = false;
            // `EnableControlFactory.late_output_hands`: filled where the planner's controls are made, else empty
            let mut late_output_hands = Vec::new();
            if planning || check_fluid {
                // the relative ticks count from the prepare's end; `setUpTheStart` empties the output machines' main product, unless
                // the run keeps it (unclocked-run.ts 1112)
                relative_start = world.tick;
                set_origin(&mut world, relative_start);
                let emptied: &[String] = if o.keep_output_buffers == Some(true) { &[] } else { &plan.output_machines };
                for id in emptied {
                    let m = labels.machines.iter().position(|l| l == id).ok_or(format!("output machine {id} not in the build"))?;
                    let machine = &mut world.machines[m];
                    if let Some(item) = machine.output_item.filter(|&item| machine.inventory.get(item) > 0.0) {
                        machine.inventory.set(item, 0.0);
                    }
                }
                // the start the run names (what a recording of the game held), in `setUpTheStart`'s order
                set_up_the_named_start(&mut world, &labels, o)?;
                // `withTheOutputBelt` on the planned build (unclocked-run.ts): the one-copy install at the tick the prepared build
                // stands at, before its controls; the swap's `controls_changed` below makes every inserter due, wakes every machine
                // and drops every kept lean-step seal, so no wake mark or seal kept from the prepare outlives the install
                // install site: the planned run of one copy
                if copies.is_none() && o.output_belt == Some(true) {
                    lines_statuses = prep.output_lines.install(&mut world, &mut labels, input.config, lines_asked)?;
                    if !lines_asked {
                        if let Some(belt) = world.belts.output_belt.as_mut() { belt.hands.evidence = None; belt.join_paths(); }
                    }
                }
                // useControls on a live list, in the context's order: the swap, then `controlSwapped` alarms the member
                let exact = exact_period.filter(|_| o.exact_window_cycle.is_some());
                let planned = planning_controls(&build, &world, &labels, plan, &inserter_clocks, exact, window_cycle, relative_start, planning_options)?;
                late_output_hands = planned.late_output_hands;
                for (k, control) in planned.inserters.into_iter().enumerate() {
                    use_control(&mut world.inserters[k], control, false);
                    let member = world.sched.member_of[k];
                    world.sched.alarm(member);
                }
                // then every drill (`useControls`' order): WORKING, both bars at 0, what it holds kept
                for (drill, control) in world.drills.iter_mut().zip(planned.drills) {
                    drill.use_control(control);
                }
                // the one call after every control write of the swap, the drills' included
                world.controls_changed();
                kicked = true;
            }
            if let Some(pacing) = &plan.fluid_pacing {
                if check_fluid {
                    // Check runs before there are windows to export. Expect an arm without planned
                    // transfers or a separate clock to run free.
                    for (arm, (id, _)) in world.inserters.iter_mut().zip(&labels.inserters) {
                        if !plan.transfers.iter().any(|transfer| transfer.entity == *id)
                            && !inserter_clocks.iter().any(|clock| clock.inserter == *id)
                        {
                            use_control(arm, Control::always(), false);
                        }
                    }
                    crate::world::control::exact_check_budgets(&mut world, plan)?;
                    world.controls_changed();
                }
                if check_fluid || !planning {
                    pacing.start_casting_stock(&mut world, &labels.machines)?;
                }
            }
            let before_fill = (judge_settled_fluid && o.fill_start == Some(true)).then(|| world.clone());
            if o.fill_start == Some(true) {
                // the inserters on a clock of their own, of the clocks made with no crafting shares (an error there is the run's)
                let own: Vec<String> = plan::unplanned_inserter_clocks(&cold_plan_build, plan.window_cycle_ticks()?, None, &plan.off())?
                    .into_iter()
                    .filter(|c| c.own_clock)
                    .map(|c| c.inserter)
                    .collect();
                let (held, held_count) = held_off(input.config, cold_config, &labels, &own);
                // The fill uses the stated window or the planned cycle. The exact trial period controls the run after the fill.
                let fill_window = o.window_cycle_ticks.unwrap_or(plan.window_cycle_ticks()?);
                let mut report = FillReport { window_cycle_ticks: fill_window, held_off: held_count, fill: None, kept_cold: "nothing_clocked" };
                // a run that asks for alignment (`align_fill`, which the output witness asks for to read its runs on one grid) or a
                // run of copies fills to a whole number of window cycles (`aligned_to`); on a part-tick window cycle it keeps the
                // cold start. A timetable does not align the fill: it records each clock's own position, so the run that asks for
                // one starts where the same run without it starts
                let aligned = o.align_fill == Some(true) || o.build_copies.is_some();
                if held_count > 0 && aligned && fill_window.fract() != 0.0 {
                    report.kept_cold = "fractional_window_cycle";
                } else if held_count > 0 {
                    // the clocks `withEnableControls` puts on after the fill
                    let kept: Vec<Control> = world.inserters.iter().map(|a| a.control.clone()).collect();
                    let kept_drills: Vec<Control> = world.drills.iter().map(|d| d.control.clone()).collect();
                    let aligned_to = if aligned { fill_window as i64 } else { 1 };
                    let made = fill(&mut world, &labels, &held, aligned_to)?;
                    // the fill's end is recorded as BackpressureFillStep ends, before the kick start that follows it
                    tell("fill_end", &world);
                    kick_start(&mut world, &looping, asked);
                    kicked = true;
                    for (k, control) in kept.into_iter().enumerate() {
                        // useControl on a live list: the swap, then `controlSwapped` alarms the member
                        use_control(&mut world.inserters[k], control, false);
                        let member = world.sched.member_of[k];
                        world.sched.alarm(member);
                    }
                    // then every drill (`useControls`' order): WORKING, both bars at 0, what it holds kept
                    for (drill, control) in world.drills.iter_mut().zip(kept_drills) {
                        drill.use_control(control);
                    }
                    world.controls_changed();
                    fill_ticks = Some(made.ticks());
                    report.fill = Some(made);
                    relative_start = world.tick;
                    set_origin(&mut world, relative_start);
                }
                fill_report = Some(report);
            }
            if !kicked {
                kick_start(&mut world, &looping, asked);
            }

            // each clock's latency, which a reset that starts it leaves dark (build/controls.rs builds `dark_until` at it): read from the
            // controls the run is on, after a planning run's swap (a configured clock installed there has its latency); no reset
            // writes `dark_until` before this one, and the fill swaps the kept controls back as they were made
            let latencies: Vec<i64> = installed(&world).map(|c| match &c.kind {
                ControlKind::Clock { dark_until, .. } => *dark_until,
                ControlKind::FloatClock(clock) => clock.dark_until,
                _ => 0,
            }).collect();
            // the warm-up (warmUp, WarmupStep.execute): the clocks start; at each armed boundary, until a repeat is found, the
            // state is keyed; a repeat stops it where the full warm-up's state stands
            reset_clocks(&mut world, true, counter_runs_through, &latencies);
            if let Some(request) = &o.phase_crossings {
                return crate::phase_crossings::record(world, &labels, request).map(ClockResult::PhaseCrossings);
            }
            let settled = if judge_settled_fluid {
                let mut cold = match before_fill {
                    None => world.clone(),
                    Some(mut start) => {
                        kick_start(&mut start, &looping, asked);
                        reset_clocks(&mut start, true, counter_runs_through, &latencies);
                        start
                    }
                };
                cold.copies_record = None;
                cold.drops_record = None;
                settled_fluid(cold, &labels.machines, plan.fluid_pacing.as_ref().unwrap(), plan, whole_period)?
            } else {
                None
            };
            let full_warmup = copies.and_then(|c| c.lane_observation.as_ref()).is_some_and(|read| read.full_warmup);
            let bin = if full_warmup { None } else { warm_up_bin(installed(&world), whole_period, warm_up_ticks)? };
            tell("warmup_start", &world);
            let start = world.tick;
            // the warm-up's end as a double (a part-tick window cycle's is not whole), and the whole ticks the full one runs
            let end = start as f64 + warm_up_ticks;
            let full = ticks_until(start as f64, end);
            let mut boundaries = WarmupBoundaries::default();
            let mut drill_warmup = (w.fract() == 0.0 && full % w as i64 == 0
                && bin.is_some_and(|(period, _)| period == w as i64)
                && !planning && !has_reader && !orbit_judging && !fill_late && copies.is_none()
                && !judge_settled_fluid && !lines_asked && o.output_block_trace.is_none()
                && o.timeline_recording.is_none() && o.go_on_at.is_none()
                && super::drill_warmup::DrillWarmup::eligible(&world))
                .then(super::drill_warmup::DrillWarmup::default);
            let mut drill_warmup_skipped = 0;
            let mut key = keys::StateKey::default();
            // the shadow, where asked: the outputs in the context's order, read at the warm-up's start and where each whole
            // window cycle of it ends (WarmupStep's loop top, before its stop)
            let mut shadow = input.members.shadow.then(|| {
                let mut in_context_order = outputs.clone();
                in_context_order.sort_unstable();
                crate::shadow::Shadow::begin(&world, in_context_order, w, (warm_up_ticks / w).floor())
            });
            let mut next_cycle_end = shadow.as_ref().and_then(|s| s.first_cycle_end(start));
            // `outputDropsOf`, in a planning run with late output hands: what the output inserters had dropped at the warm-up's start and where
            // each of its whole window cycles ends, read where the shadow reads (its watch: a whole-tick window cycle only)
            let takers = output_takers_in(&world, &labels, &output_taker_keys, plan);
            let dropped_now = |world: &World| net_of(outputs.iter().map(|&k| world.inserters[k].output_dropped()).sum::<f64>(), world, takers.as_ref());
            let count_late = fill_late || !late_output_hands.is_empty();
            let mut at_cycle_starts = if count_late { vec![dropped_now(&world)] } else { Vec::new() };
            // a chest that only fills keeps the whole state from repeating: the drops are counted over the repeat of all else
            let filling = if count_late { crate::world::repeat_key::filling_containers(&world) } else { Vec::new() };
            let mut late_boundaries = WarmupBoundaries::default();
            let mut next_late_end = (count_late && w.fract() == 0.0 && w > 0.0).then(|| start + w as i64);
            loop {
                if next_cycle_end == Some(world.tick) {
                    if let Some(s) = shadow.as_mut() {
                        s.cycle_ended(&world);
                        next_cycle_end = Some(world.tick + w as i64);
                    }
                }
                if next_late_end == Some(world.tick) {
                    at_cycle_starts.push(dropped_now(&world));
                    next_late_end = Some(world.tick + w as i64);
                }
                let ticks = world.tick - start;
                if world.tick as f64 >= end || boundaries.stop_at == Some(ticks) {
                    break;
                }
                if boundaries.should_key(ticks, bin) {
                    keys::key_into(&mut world, false, &mut key)?;
                    if !filling.is_empty() && late_boundaries.repeat.is_none() {
                        late_boundaries.observe(ticks, full, orbit_judging, &mut key.without_stock_of(&filling));
                    }
                    boundaries.observe(ticks, full, orbit_judging, &mut key);
                    if boundaries.stop_at == Some(ticks) { break; }
                    if boundaries.repeat.is_none() {
                        if let Some(replay) = drill_warmup.as_mut() {
                            let period = w as i64;
                            // The original loop exits before taking a key at its end. Keep its final
                            // cycle so judgement starts with the same lazy belt and observer state.
                            let cycles = ((full - ticks) / period - 1) as usize;
                            if cycles > 0 && replay.skip(&mut world, period, cycles)? {
                                drill_warmup_skipped = period as u64 * cycles as u64;
                                if let Some(shadow) = shadow.as_mut().filter(|_| next_cycle_end.is_some()) {
                                    shadow.replay_last_cycle(cycles);
                                    next_cycle_end = Some(world.tick + period);
                                }
                                drill_warmup = None;
                            }
                        }
                    }
                }
                crate::step(&mut world)?;
            }
            let warm_up_ran = (world.tick - start) as u64;
            tell("warmup_end", &world);
            // a stop left out whole repeats: what the controls count in spans of the run moves on by them (`skipRepeatedTicks`,
            // after WarmupStep.execute returns)
            let repeat_ticks = boundaries.repeat;
            let late_repeat_ticks = repeat_ticks.or(late_boundaries.repeat);
            drop(boundaries);
            if repeat_ticks.is_some() && !orbit_judging {
                planning::skip_repeated_ticks(&mut world, warm_up_ticks.ceil() as i64 - warm_up_ran as i64)?;
            }
            let finished = FinishedWarmUp {
                observers, world, labels, lines_statuses, fill_report, fill_ticks, relative_start, late_output_hands, latencies,
                settled, warm_up_ran, drill_warmup_skipped, full, repeat_ticks, late_repeat_ticks, shadow, at_cycle_starts, outputs, fluid_outputs,
            };
            // a run with neither fill nor warm-up has nothing to save
            if let (Some((store, _)), Some(key), true) = (warm_ups, warm_up_key, warm_up_ran > 0 || fill_ticks.unwrap_or(0) > 0) {
                store.keep(key, &finished);
            }
            finished
        }
    };
    let FinishedWarmUp {
        observers: _, mut world, labels, mut lines_statuses, fill_report, fill_ticks, relative_start, late_output_hands, latencies,
        settled, warm_up_ran, drill_warmup_skipped, full, repeat_ticks, late_repeat_ticks, mut shadow, at_cycle_starts, outputs, fluid_outputs,
    } = warmed_up;
    let produced = |world: &World| fluid_outputs.iter().map(|&k| world.machines[k].fluid_produced().expect("a fluid target producer")).sum::<f64>();
    let takers = output_takers_in(&world, &labels, &output_taker_keys, plan);
    // what the output is expected to move: what the output inserters are planned to drop, less what the takers are planned to take
    let expected_output = if takers.is_some() { plan.expected_output() - plan.planned_takings(&output_taker_keys) } else { plan.expected_output() };
    let total_expected_output = if takers.is_some() { expected_output.round() } else { plan.total_expected_output() };
    // what the takers have taken, where there are some
    let taken = |world: &World| net_of(0.0, world, takers.as_ref());
    let mut key = keys::StateKey::default();
    let repeat_window_cycles = repeat_ticks.filter(|_| purely_clocked(input.config, w)).map(|r| r as f64 / w);
    let repeat_cycles = repeat_window_cycles.filter(|&n| n > 1.0 && w * n < SIMULATION_BUDGET_TICKS);
    let orbit_cycles = repeat_cycles.filter(|_| orbit_judging && !judge_settled_fluid);

    // the span (simulate, SimulateStep): the history cleared, recording unless the run asks for no histories
    let ticks_before_run = world.tick - relative_start;
    let transfers = world.transfers.as_mut().expect("the run's transfer counter");
    // a log per entity: every inserter, then every drill
    let n_entities = transfers.entities();
    let watched_exports = if exported.is_empty() {
        Vec::new()
    } else {
        crate::export::watched(input.data, exported.clone(), &labels, &world.items)
    };
    let recording_histories = o.record_histories != Some(false);
    transfers.log = (input.members.transfers || input.members.final_history || (recording_histories && !exported.is_empty())).then(|| vec![Vec::new(); n_entities]);
    transfers.clear();
    transfers.recording = recording_histories;
    transfers.output_item = outputs.iter().find_map(|&k| world.inserters[k].output_item);
    transfers.set_output_counts(
        (!transfers.recording && repeat_cycles.is_some() && orbit_cycles.is_none()).then_some(outputs.as_slice()),
    );
    // the fillers and takers, whose transfers the check of the products reads where no history is recorded
    let export_fillers: Vec<usize> = if !transfers.recording && !watched_exports.is_empty() {
        watched_exports.iter().flat_map(crate::export::Watched::counted).collect()
    } else {
        Vec::new()
    };
    transfers.set_export_fillers((!transfers.recording && !exported.is_empty()).then_some(export_fillers.as_slice()));
    transfers.ticks_before_run = ticks_before_run;
    transfers.origin = world.tick;
    let span_origin = world.tick;
    if let Some(states) = world.states.as_mut() {
        states.clear();
        states.recording = o.record_histories != Some(false);
        states.origin = span_origin;
    }
    reset_clocks(&mut world, ticks_before_run == 0, counter_runs_through, &latencies);
    let now = world.tick;
    planning::set_relative_start(&mut world, now);
    // `observation_ticks`, else the window cycles asked for (one by default); a double, whole or not
    let recorded = match o.observation_ticks {
        Some(t) => t,
        None => w * o.simulate_window_cycles.unwrap_or(1.0),
    };
    if !(recorded.is_finite() && recorded >= 0.0) {
        return Err(format!("a recorded span of {recorded} ticks"));
    }
    let dropped = |world: &World| net_of(outputs.iter().map(|&k| world.inserters[k].output_dropped()).sum::<f64>() + produced(world), world, takers.as_ref());
    let dropped_before = dropped(&world);
    let taken_before = taken(&world);
    let mut orbit_output = Vec::new();
    let mut previous_bin_output = dropped_before;
    let mut record_orbit_bin = |world: &World, ticks: i64| {
        if orbit_cycles.is_some_and(|cycles| ticks <= (w * cycles) as i64 && ticks % w as i64 == 0) {
            let total = dropped(world);
            orbit_output.push(total - previous_bin_output);
            previous_bin_output = total;
        }
    };
    let fluid_opening = plan.fluid_pacing.as_ref()
        .map(|pacing| pacing.capture(&world, &labels.machines)).transpose()?;
    if !judge_settled_fluid {
        world.sched.fluid_timeline = plan.fluid_pacing.as_ref()
            .map(|pacing| pacing.record_timeline(&world, &labels.machines, true)).transpose()?.flatten();
    }
    // the stock recorder (`StockRecorder`): what it makes is not compared; what it asks of the lanes is made
    let stock = o.machine_stock == Some(true);
    let asks_room = match o.stock_detail.as_deref() {
        None | Some("full" | "loop-windows" | "wake-ups") => stock,
        Some("hands" | "hand-items" | "hand-inputs") => false,
        Some(d) => return Err(format!("the stock detail {d}")),
    };
    // the stop at a repeated state: keyed at the span's tick 0 and at every bin boundary after a tick
    let repeat_bin = if o.detect_repeat == Some(true) && o.simulate_window_cycles.unwrap_or(1.0) > 1.0 { repeat_bin_on_period(input.config, w, exact_period)? } else { None };
    let stop_bin = repeat_bin.filter(|&(b, _)| b < recorded).map(|(b, cycles)| (b as i64, cycles));
    let stop_bin = stop_bin.and_then(|(bin, cycles)| {
        let cap = if orbit_judging {
            orbit_seek_ticks(bin, LONG_RUN_MAX_TICKS).min(SIMULATION_BUDGET_TICKS as i64 - 1)
        } else {
            i64::MAX
        };
        (bin <= cap).then_some((bin, cycles, cap / bin))
    });
    let mut boundary_by_key: FxHashMap<keys::StateKey, i64> = FxHashMap::default();
    let mut exact_boundaries = (o.observe_repeat_proof == Some(true) && stop_bin.is_some())
        .then(super::repeat_ledger::ExactBoundaries::default);
    if stop_bin.is_some() {
        keys::key_into(&mut world, false, &mut key)?;
        if let Some(exact) = &mut exact_boundaries {
            exact.capture_from_rounded(&world, 0, false, Some(&key));
        }
        boundary_by_key.insert(std::mem::take(&mut key), 0);
    }
    let held = |world: &World| -> Vec<f64> { world.inserters.iter().map(|a| a.held.map_or(0.0, |(_, q)| q)).collect() };
    let mut held_before = held(&world);
    // the recording itself, where asked: it makes the same lane asks in place of the loop's own
    let mut recording = (stock && input.members.stock).then(|| crate::stock::Stock::of(&world, o.stock_detail.as_deref()));
    // the fuel levels (`FuelLevelRecorder`), made before the stock recorder (unclocked-run.ts `simulate`); it only reads
    let mut fuel_levels = (o.fuel_levels == Some(true) && input.members.fuel_levels).then(|| crate::fuel::FuelLevels::of(&world));
    // the timeline (`TimelineRecorder`), made after the stock recorder; it only reads, and samples tick 0 here
    let mut timeline_recorder = match (&timeline, input.members.timeline_recording) {
        (Some(t), true) => Some(crate::timeline::Timeline::of_with_copies(
            &world, &labels, &cold_build.inserters_listed(), t, copies.is_some(),
        )),
        _ => None,
    };
    let (mut output_dropped_at_first_tick, mut state_repeat) = (None, None);
    if span_timetable {
        world.timetable = Some(crate::timetable::Record::of(&world, &labels));
    }
    tell("simulate_start", &world);
    let span_start = world.tick;
    let priced_stop = stop_bin.zip(o.prove_repeat_cycles).filter(|(_, cap)| {
        cap.is_finite() && *cap > 0.0 && matches!(recording, Some(Ok(_)))
    }).map(|((bin, cycles, _), cap)| (bin, cycles, (cap / cycles).floor() as i64));
    let mut priced_observations = priced_stop.map(|(bin, _, _)| PairObservations::new(1, bin));
    let mut priced_span = None;
    if let Some(obs) = &mut priced_observations {
        if obs.capture(&world, false).is_err() {
            priced_observations = None;
            priced_span = Some(PricedSpan::Sampled { reason: ForkReason::ForkFailed, ticks_added: 0 });
        }
    }
    let notes_margins = priced_observations.is_some();
    if notes_margins {
        ThresholdMargins::start(&mut world);
    }
    let priced_cycle = |evidence: RepeatEvidence, witness_key: keys::StateKey, witness_bonus: Vec<f64>,
        stock: crate::stock::Stock, time, world: &World| {
        let (bin, cycles, _) = priced_stop.expect("the paid span has a stop bin");
        let cycle_bins = evidence.repeat_ticks / bin;
        let meta = super::return_witness::WitnessMeta::of(world, &labels, None);
        let return_witness = super::return_witness::ReturnWitness::from_key(
            &witness_key, &witness_bonus, &meta, evidence, bin,
        ).map(Box::new);
        PricedSpan::Proved {
            repeat: StateRepeat { bin_ticks: bin as f64, window_cycles_per_bin: cycles, from_bin: (evidence.closing_bin - cycle_bins) as f64,
                cycle_bins: cycle_bins as f64, certification: Some(evidence) },
            stock: Box::new(stock.named(&labels, &world.items)), ticks_added: time,
            return_witness,
        }
    };
    let span_end = span_start as f64 + recorded;
    let first_end = (o.first_cycle_stability == Some(true) && w.fract() == 0.0
        && fluid_outputs.is_empty() && plan.fluid_pacing.is_none()
        && o.simulate_window_cycles.is_some_and(|n| n >= 2.0)
        && o.observation_ticks.is_none() && o.detect_repeat != Some(true)).then_some(w as i64);
    let first_repeat_end = first_end.zip(repeat_cycles).map(|(end, n)| end + (w * (n - 1.0)) as i64);
    let mut first_cycle_stability = None;
    let mut first_repeat_output = None;
    let mut observe_first_repeat = |world: &World| {
        if first_repeat_end == Some(world.tick - span_start) && orbit_cycles.is_none() {
            let t = world.transfers.as_ref().expect("the run's transfer counter");
            first_repeat_output = Some(t.output_total(&outputs) + taken(world) - taken_before);
        }
    };
    let transfer_snapshot = |world: &World| -> Res<Option<TransferHistory>> {
        let Some(tracker) = world.transfers.as_ref() else { return Ok(None) };
        let Some(history) = tracker.history() else { return Ok(None) };
        if tracker.from_an_empty_pickup.contains(&true) {
            return Err("a transfer from a pickup left with an empty hand (handSizeFor of no item)".into());
        }
        Ok(Some(TransferHistory {
            ticks_before_run,
            items: world.items.clone(),
            // inserter k, then drill d as n + d
            entities: history.into_iter().map(|(k, records)| {
                (labels.inserters.get(k).map_or_else(|| labels.drills[k - labels.inserters.len()].clone(), |l| l.0.clone()), records)
            }).collect(),
        }))
    };
    let export_transfer_snapshot = |world: &World| -> Res<Option<TransferHistory>> {
        let Some(tracker) = world.transfers.as_ref() else { return Ok(None) };
        let Some(history) = tracker.export_history() else { return Ok(None) };
        if tracker.export_from_an_empty_pickup() {
            return Err("a transfer from a pickup left with an empty hand (handSizeFor of no item)".into());
        }
        Ok(Some(TransferHistory {
            ticks_before_run,
            items: world.items.clone(),
            entities: history.into_iter().map(|(k, records)| {
                (labels.inserters.get(k).map_or_else(|| labels.drills[k - labels.inserters.len()].clone(), |l| l.0.clone()), records)
            }).collect(),
        }))
    };
    let export_check = |history: Option<&Res<crate::history::FinalHistory>>| -> Res<Vec<crate::export::Shortfall>> {
        match history {
            Some(Err(e)) if !exported.is_empty() => Err(format!("the export check's final history: {e}")),
            Some(Ok(history)) if !exported.is_empty() => {
                let moved = |id: &str, item: &crate::ItemRef| -> f64 {
                    history.iter().filter(|(e, _)| e == id).flat_map(|(_, windows)| windows)
                        .filter(|t| &t.item == item).fold(0.0, |sum, t| sum + t.amount)
                };
                Ok(crate::export::shortfalls_of_window_cycle(input.data, &exported, moved, w))
            }
            _ => Ok(vec![]),
        }
    };
    // the ends a run of the copies is asked at (`goOnStopOf`): an end can lie in the repeat this run runs on past its span
    let mut go_on = match &o.go_on_at {
        None => None,
        Some(g) => Some(GoOnStops {
            ends: go_on_ends(&g.window_cycles, span_start as f64, w, span_end, repeat_cycles)?,
            counts: &g.window_cycles,
            stop: g.stop_index()?,
            made: Vec::new(),
        }),
    };
    if let Some(s) = shadow.as_mut() {
        s.judged_starts(&world);
    }
    // the update list observed over the span, where asked: its Activations kept by the span's tick they were made in
    let mut wake_activations: Option<Vec<Value>> = input.members.wake_activations.then(Vec::new);
    if wake_activations.is_some() {
        world.sched.events = Some(Vec::new());
    }
    let mut return_witness: Option<Box<super::return_witness::ReturnWitness>> = None;
    // what the outputs had dropped where the bin of `stop_off_output` that is running began
    let mut bin_dropped_before = dropped_before;
    while (world.tick as f64) < span_end {
        crate::step(&mut world)?;
        let ticks = world.tick - span_start;
        record_orbit_bin(&world, ticks);
        if let (Some(kept), Some(events)) = (wake_activations.as_mut(), world.sched.events.as_mut()) {
            for e in events.drain(..).filter(|e| e.kind == crate::scheduling::EVENT_ACTIVATION) {
                let inserter = world.sched.members[e.member].inserter;
                kept.push(serde_json::json!([ticks - 1, labels.inserters[inserter].0, crate::scheduling::CAUSE_NAMES[e.cause as usize]]));
            }
        }
        // the after-tick recorders in their order: the fuel levels, the stock, the judged recorder (simulate-step.ts 48-53)
        if let Some(f) = fuel_levels.as_mut() {
            f.record(&world);
        }
        if stock {
            if let Some(Ok(r)) = recording.as_mut() {
                r.record(&mut world);
            } else {
                // `roomIfRose`: asked for a belt drop at a tick after the first where the held count rose
                let held_now = held(&world);
                for k in 0..held_now.len() {
                    if asks_room && ticks > 1 && held_now[k] > held_before[k] {
                        world.drop_room_for_stack(k);
                    }
                }
                held_before = held_now;
            }
            output_dropped_at_first_tick.get_or_insert(dropped(&world) - dropped_before);
        }
        if let Some(t) = timeline_recorder.as_mut() {
            t.record(&world);
        }
        // the judged recorder, after the stock recorder and before the stop (simulate-step.ts 48-53)
        if let Some(s) = shadow.as_mut() {
            s.judged_record(&world, ticks as f64);
        }
        if first_end == Some(ticks) {
            let export_shortfalls = if exported.is_empty() {
                vec![]
            } else {
                let history = export_transfer_snapshot(&world)?.map(|raw| {
                    crate::history::final_history(&raw, &world, &labels, &build.plan_build(), plan, w, o.cold_start != Some(true), one_output_cycle)
                });
                export_check(history.as_ref())?
            };
            first_cycle_stability = Some(Stability {
                holds: false,
                actual_output_items: dropped(&world) - dropped_before,
                expected_output_items: total_expected_output,
                used_lcm: plan.recipe_lcm,
                repeat_window_cycles,
                repeat_output_items: None,
                fluid_balance: None,
                export_shortfalls,
                full_output_stocks: full_output_chests(&world, &outputs, &labels),
            });
        }
        observe_first_repeat(&world);
        if let Some((bin, window_cycles, last_bin)) = stop_bin.filter(|&(b, _, last)| ticks % b == 0 && ticks / b <= last) {
            let boundary = ticks / bin;
            keys::key_into(&mut world, false, &mut key)?;
            if let Some(exact) = &mut exact_boundaries {
                exact.capture_from_rounded(&world, boundary, false, Some(&key));
            }
            let earlier = boundary_by_key.get(&key).copied();
            if earlier.is_none() {
                if boundary < last_bin {
                    boundary_by_key.insert(std::mem::take(&mut key), boundary);
                } else {
                    boundary_by_key.clear();
                }
            }
            if let Some(earlier) = earlier {
                state_repeat = Some(StateRepeat {
                    bin_ticks: bin as f64,
                    window_cycles_per_bin: window_cycles,
                    from_bin: earlier as f64,
                    cycle_bins: (boundary - earlier) as f64,
                    certification: None,
                });
            }
        }
        if let Some((_, obs)) = priced_stop.zip(priced_observations.as_mut())
            .filter(|((bin, _, _), _)| ticks % bin == 0)
        {
            obs.push_margin(ThresholdMargins::take(&mut world));
            ThresholdMargins::start(&mut world);
            match obs.capture(&world, false) {
                Ok(Some((evidence, witness_key, witness_bonus))) => {
                    let stock = recording.as_ref().and_then(|stock| stock.as_ref().ok()).expect("paid span has stock");
                    priced_span = Some(priced_cycle(evidence, witness_key, witness_bonus, stock.clone(), 0, &world));
                    priced_observations = None;
                }
                Ok(None) => (),
                Err(_) => {
                    priced_span = Some(PricedSpan::Sampled { reason: ForkReason::ForkFailed, ticks_added: 0 });
                    priced_observations = None;
                }
            }
        }
        if state_repeat.is_some() {
            break;
        }
        if let Some(asked) = &o.stop_off_output {
            let (from, bin) = (i64::from(asked.from_tick), i64::from(asked.bin_ticks.get()));
            if ticks >= from && (ticks - from) % bin == 0 {
                let now = dropped(&world);
                if ticks > from && (now - bin_dropped_before - asked.expected).abs() > asked.tolerance {
                    break;
                }
                bin_dropped_before = now;
            }
        }
        // the go-on stop, after the repeat stop (`repeat() || go_on_stop()`), with the answer the request gives
        if go_on.as_mut().is_some_and(|g| g.stops_at(&world)) {
            break;
        }
    }
    drop(boundary_by_key);
    let partial_margin = notes_margins.then(|| ThresholdMargins::take(&mut world));
    // nobody observes after the span
    world.sched.events = None;
    // the last tick of the span, which a run of one copy judges up to
    let span_last_tick = world.tick;
    let span_ran = (world.tick - span_start) as u64;
    let recorded = recorded.min(span_ran as f64);
    let repeat_proof = exact_boundaries.zip(stop_bin).map(|(exact, (bin, cycles, _))| {
        let closing = (recorded as i64) / bin;
        let proof = exact.proof(state_repeat.as_ref().map(|repeat| repeat.from_bin as i64), closing, bin, closing as f64 * cycles);
        if let RepeatProof::Proved { evidence } = proof {
            let meta = super::return_witness::WitnessMeta::of(&world, &labels, None);
            return_witness = exact.witness(closing, bin, evidence, &meta);
        }
        proof
    });
    if matches!(repeat_proof, Some(RepeatProof::Proved { .. })) {
        priced_span = None;
    } else if let Some(((bin, _, cap), mut obs)) = priced_stop.zip(priced_observations) {
        let cap = cap.max((span_last_tick - span_start) / bin);
        let limit = span_start.saturating_add(cap.saturating_mul(bin));
        if world.tick >= limit {
            priced_span = Some(PricedSpan::Sampled { reason: ForkReason::Cap, ticks_added: 0 });
        } else {
            let mut fork = world.clone();
            let mut stock = recording.as_ref().and_then(|stock| stock.as_ref().ok()).expect("paid span has stock").clone();
            partial_margin.expect("paid span has partial margins").resume(&mut fork);
            let result = (|| -> Res<PricedSpan> {
                while fork.tick < limit {
                    check_fork_step()?;
                    crate::step(&mut fork)?;
                    stock.record(&mut fork);
                    if (fork.tick - span_start) % bin == 0 {
                        #[cfg(test)]
                        super::repeat_ledger::FORK_HANDS_AT_NEXT_BOUNDARY.with_borrow_mut(|first| {
                            if let Some(first) = first.as_mut().filter(|hands| hands.is_empty()) {
                                first.extend(stock.inserters.iter().map(|inserter| inserter.held.ticks().collect()));
                            }
                        });
                        obs.push_margin(ThresholdMargins::take(&mut fork));
                        ThresholdMargins::start(&mut fork);
                        if let Some((evidence, witness_key, witness_bonus)) = obs.capture(&fork, false)? {
                            return Ok(priced_cycle(evidence, witness_key, witness_bonus, stock, fork.tick - span_last_tick, &fork));
                        }
                    }
                }
                Ok(PricedSpan::Sampled { reason: ForkReason::Cap, ticks_added: fork.tick - span_last_tick })
            })();
            priced_span = Some(result.unwrap_or_else(|_| PricedSpan::Sampled {
                reason: ForkReason::ForkFailed, ticks_added: fork.tick - span_last_tick,
            }));
        }
    }
    let next_repeat = match (&state_repeat, recording.as_mut()) {
        (Some(repeat), Some(Ok(stock))) if o.record_next_repeat == Some(true) && priced_stop.is_none() => {
            let ticks = (repeat.cycle_bins * repeat.bin_ticks) as i64 + 1;
            Some((ticks as u64, super::next_repeat::record(&mut world, ticks, stock)?))
        }
        _ => None,
    };
    let (next_repeat_ticks, next_repeat_table) = next_repeat.unwrap_or_default();
    // the recording: of the ticks recorded, after the warm-up's ticks where it settles (unclocked-run.ts 925-926, 1637-1638)
    let timeline_recording = timeline_recorder.map(|t| {
        let before = if timeline.as_ref().is_some_and(|o| o.settles()) { warm_up_ticks } else { ticks_before_run as f64 };
        t.value(&world, recorded, before)
    });
    // the drills still enabled where the run ends have their last run recorded (`DrillTransferTracker.endRun`)
    let World { transfers, drills, tick, .. } = &mut world;
    if let Some(t) = transfers.as_mut() {
        t.end_run(drills, *tick);
    }
    tell("simulate_end", &world);
    let span_table = if span_timetable { world.timetable.take() } else { None };
    // the recorded run is over: its state transitions sealed, the history records nothing after it
    let transitions = world.states.take().map(|states| {
        if planning && warm_up_ran == 0 && states.game_states && !tracks_prepare_states(o, &input.members) {
            return Err("a planning run's game states from its prepare (no warm-up tick)".to_string());
        }
        states.seal(&labels, &world.items, recorded)
    });
    // the history as `finalHistoryOf` takes it: before the output check's second span
    let transfer_history = transfer_snapshot(&world)?;
    let final_history = match (&transfer_history, input.members.final_history || (recording_histories && !exported.is_empty())) {
        (Some(raw), true) => Some(crate::history::final_history(raw, &world, &labels, &build.plan_build(), plan, w, o.cold_start != Some(true), one_output_cycle)),
        _ => None,
    };
    // `exportedLanesShortOfConsumption` over the final history, by inserter and item
    let mut export_shortfalls = if exported.is_empty() {
        vec![]
    } else if recording_histories {
        export_check(final_history.as_ref())?
    } else {
        let history = export_transfer_snapshot(&world)?.map(|raw| {
            crate::history::final_history(&raw, &world, &labels, &build.plan_build(), plan, w, o.cold_start != Some(true), one_output_cycle)
        });
        export_check(history.as_ref())?
    };
    let final_history = final_history.filter(|_| input.members.final_history);
    let transfer_history = transfer_history.filter(|_| input.members.transfers);

    // checkOutput; what the output inserters had dropped when the recorded window cycle ended, before anything counts on
    // from it, gives the late output hands check
    let late_output_hands_check = (fill_late || !late_output_hands.is_empty()).then(|| late_output_hands_check_of(w, late_repeat_ticks, warm_up_ran, &at_cycle_starts, dropped(&world), expected_output));
    let actual = dropped(&world) - dropped_before;
    let expected = total_expected_output;
    let full_output_stocks = full_output_chests(&world, &outputs, &labels);
    // Finish the contiguous orbit where the recorded span did not already cover it.
    let (mut extra_span, mut repeat_output_items) = (None, None);
    let mut orbit_at_expected = None;
    if let Some(n) = orbit_cycles {
        let orbit_end = span_start + (w * n) as i64;
        if world.tick < orbit_end {
            tell("simulate_start", &world);
            let extra_start = world.tick;
            while world.tick < orbit_end {
                crate::step(&mut world)?;
                record_orbit_bin(&world, world.tick - span_start);
            }
            extra_span = Some((world.tick - extra_start) as u64);
            tell("simulate_end", &world);
        }
        let total: f64 = orbit_output.iter().sum();
        let hand = build.plan_build().inserters.iter().filter(|a| plan.all_output_inserters.contains(&a.key))
            .chain(build.plan_build().inserters.iter().filter(|a| output_taker_keys.contains(&a.key)))
            .fold(1.0_f64, |size, a| size.max(a.stack_size));
        orbit_at_expected = Some((total - expected * n).abs() <= LCM_STABILITY_TOLERANCE
            && orbit_output.iter().all(|items| (items - expected).abs() <= hand));
        repeat_output_items = Some(total);
        let transfers = world.transfers.as_ref().expect("the run's transfer counter");
        if !watched_exports.is_empty() {
            export_shortfalls = watched_exports.iter().filter_map(|export| {
                let mut delivered = vec![0.0; orbit_output.len()];
                // what the fillers moved, less what the takers moved
                for (inserters, sign) in [(&export.fillers, 1.0), (&export.takers, -1.0)] {
                    for &k in inserters {
                        for transfer in transfers.export_records(k).expect("the export belts' transfer log") {
                            // Transfer ticks start at 1, so a bin includes the tick at its end.
                            if transfer.end > 0 {
                                let bin = ((transfer.end - 1) / w as i64) as usize;
                                if bin < delivered.len() && world.items[transfer.item] == export.exported.item {
                                    delivered[bin] += sign * transfer.amount;
                                }
                            }
                        }
                    }
                }
                crate::export::shortfall_of_bins(export, &delivered, w, true)
            }).collect();
        }
    } else if let Some(n) = repeat_cycles {
        // the TypeScript's second SimulateStep: its own start and end points
        tell("simulate_start", &world);
        let extra_start = world.tick;
        while world.tick < extra_start + (w * (n - 1.0)) as i64 {
            crate::step(&mut world)?;
            observe_first_repeat(&world);
            // the repeat is counted whole, also where the answer is to stop
            if let Some(g) = &mut go_on {
                g.stops_at(&world);
            }
        }
        extra_span = Some((world.tick - extra_start) as u64);
        tell("simulate_end", &world);
        let t = world.transfers.as_ref().expect("the run's transfer counter");
        if t.output_from_an_empty_pickup(&outputs) {
            return Err("a transfer from a pickup left with an empty hand (handSizeFor of no item)".into());
        }
        repeat_output_items = Some(if fluid_outputs.is_empty() {
            t.output_total(&outputs) + taken(&world) - taken_before
        } else { dropped(&world) - dropped_before });
    }
    // a drill's run closed into a machine with no input of its item: `miningDrillMaxInsertion`'s getOrThrow threw there
    if world.transfers.as_ref().is_some_and(|t| t.drill_threw) {
        return Err("a drill's transfer into a machine with no input of its item (miningDrillMaxInsertion threw)".into());
    }
    let repeats_at_expected = |repeat_output: Option<f64>| orbit_at_expected.unwrap_or_else(|| match (repeat_window_cycles, repeat_output) {
        (Some(n), Some(items)) => (items - expected_output * n).abs() <= LCM_STABILITY_TOLERANCE * n,
        _ => true,
    });
    let holds = |actual: f64, no_shortfalls: bool, no_full_chests: bool, repeats: bool| {
        (actual - expected).abs() <= LCM_STABILITY_TOLERANCE && no_shortfalls && no_full_chests && repeats
    };
    if let Some(first) = &mut first_cycle_stability {
        first.repeat_output_items = if let Some(n) = orbit_cycles {
            let items = repeat_output_items.expect("the completed orbit's output");
            first.actual_output_items = items / n;
            if !exported.is_empty() {
                first.export_shortfalls.clone_from(&export_shortfalls);
            }
            Some(items)
        } else {
            first_repeat_output
        };
        first.holds = holds(first.actual_output_items, first.export_shortfalls.is_empty(),
            first.full_output_stocks.is_empty(), repeats_at_expected(first.repeat_output_items));
    }
    let steady_repeat_holds = repeats_at_expected(repeat_output_items);
    let mut model_holds = true;
    let mut fluid_balance = None;
    let mut actual = actual;
    if let (Some(n), Some(total)) = (orbit_cycles, repeat_output_items) {
        if recorded == w {
            actual = total / n;
        }
    }
    let fluid_timeline = world.sched.fluid_timeline.take();
    if let (Some(pacing), Some(opening)) = (&plan.fluid_pacing, fluid_opening) {
        let ticks = (world.tick - span_start) as u32;
        let base = plan.total_duration_ticks;
        let cycles = crate::fraction::Fraction::whole(ticks.into()).div(&base)?;
        let phase = crate::fraction::Fraction::parse(plan.recipe_lcm)?;
        let phase_closed = cycles.div(&phase)?.denominator() == 1.0;
        model_holds = false;
        if ticks > 0 && phase_closed {
            let observed = pacing.observed_balance(ticks, base, &opening, &pacing.capture(&world, &labels.machines)?)?;
            model_holds = !judge_settled_fluid && observed.holds && fluid_timeline.is_none_or(|timeline| timeline.deliveries_fit());
            fluid_balance = Some(observed.balance);
            actual = observed.drawn * span_ran as f64 / f64::from(ticks);
            if repeat_output_items.is_some() {
                repeat_output_items = Some(observed.drawn);
            }
        }
    }
    let mut repeat_window_cycles = repeat_window_cycles;
    if judge_settled_fluid {
        repeat_window_cycles = None;
        repeat_output_items = None;
    }
    if let Some(observed) = settled {
        let ticks = observed.balance["period_ticks"].as_f64().expect("fluid repeat ticks");
        model_holds = observed.holds;
        repeat_window_cycles = Some(ticks / w);
        repeat_output_items = (ticks > w).then_some(observed.drawn);
        if model_holds || observed.balance["settling"]["repeat_denied_pickups"].as_u64() != Some(0) || fluid_balance.is_none() {
            actual = observed.drawn * w / ticks;
            fluid_balance = Some(observed.balance);
        } else if let Some(balance) = fluid_balance.as_mut() {
            balance["settling"] = observed.balance["settling"].clone();
        }
    }
    let stability_check = Stability {
        holds: model_holds && holds(actual, export_shortfalls.is_empty(), full_output_stocks.is_empty(), judge_settled_fluid || steady_repeat_holds),
        actual_output_items: actual,
        expected_output_items: expected,
        used_lcm: plan.recipe_lcm,
        repeat_window_cycles,
        repeat_output_items,
        fluid_balance,
        export_shortfalls,
        full_output_stocks,
    };
    // the loss trials (disturbanceTrialOf) go on from where the run ended, its counters of pickups and transfers taken off
    // first: the pickups are those counted before the trials
    let (disturbance_trial, loss_args, loss_series, pickups_from_the_take) = match &o.disturbance_trial {
        None => (None, None, None, world.leads.as_ref().map_or(0, |l| l.given) as f64),
        Some(v) => {
            let trial = crate::loss::TrialOptions::parse(v)?;
            let pickups = crate::loss::detach_history(&mut world) as f64;
            let plan_build = build.plan_build();
            // `simulated.output_inserter_states`: the output inserters in the context's order
            let mut in_context_order = outputs.clone();
            in_context_order.sort_unstable();
            let loss_period = period.filter(|_| o.exact_window_cycle.is_some());
            let mut args = crate::loss::args_of(&world, input.config, plan, &plan_build, &labels, &trial, loss_period, &inserter_clocks, &in_context_order)?;
            // `watched_exports` (unclocked-run.ts 1876-1879): the export belts, but for the target that an output inserter puts there
            args.watched_exports = watched_exports;
            // in a trial of the copies the takers of every copy's target, a copy's by its twins of the output inserters
            args.output_takers = takers.as_ref().map(|(item, takers)| (*item, if trial.copies.is_none() { takers.clone() } else {
                let keys = crate::export::output_takers(&cold_plan_build, |key| plan.all_output_inserters.contains(&crate::copies::twin_of(key)));
                keys.iter().filter_map(|key| labels.inserters.iter().position(|(l, _)| l == key)).collect()
            }));
            // a trial of the copies holds the rows' lanes (none in a run of one copy)
            let lanes = match (&trial.copies, copies) {
                (None, _) => None,
                (Some(_), Some(c)) => Some(crate::copies::trial_lanes(&c.rows, c.install_config(input.config))?),
                (Some(_), None) => Some(vec![]),
            };
            // the switch reads the context's inserters: in a run of the copies, every copy's (the cold build's)
            let cold_plan_build = copies.map(|_| cold_build.plan_build());
            let switch_build = cold_plan_build.as_ref().unwrap_or(&plan_build);
            let jump = o.cut_wait_jump != Some(false) && !reads_after_loss(input, &world, has_reader, lines_asked);
            let (outcome, series) = super::loss::loss_trials_with_jump(&mut world, &labels, switch_build,
                &in_context_order, &trial, &args, lanes.as_deref(), orbit_judging, input.loss_series, &mut tell, jump)?;
            (Some(outcome), Some(args), series, pickups)
        }
    };
    // `everyOneRunsThroughSteps` over the registry: the inserters' clocks and the drills'
    let every_clock_runs_through = installed(&world).all(|c| {
        !planning::has_planner_clock(c) && match c.kind {
            ControlKind::Clock { scale, .. } => runs_through(scale, counter_runs_through),
            ControlKind::FloatClock(_) => counter_runs_through,
            _ => true,
        }
    });
    let loss_ticks = disturbance_trial.as_ref().map(|t: &crate::loss::Outcome| t.ticks as u64);
    let cut_work = disturbance_trial.as_ref().map(|trial| trial.cut_work.clone()).unwrap_or_default();
    let continued = disturbance_trial.as_ref().map_or(0, |trial| trial.continuation_credited);
    let executed_prepare = input.prepared.is_none();
    let loop_ledger = LoopLedger {
        prepare: prepare_ticks.map(|ticks| LoopWork::preparation(ticks, executed_prepare)),
        backpressure_prepare: prep.backpressure_ticks.map(|ticks| LoopWork::preparation(ticks, executed_prepare)),
        fill: fill_ticks.map(|ticks| if warmup_reused {
            LoopWork { credited: ticks, warmup_reused: ticks, ..LoopWork::default() }
        } else {
            LoopWork {
                proved: matches!(fill_report.as_ref().and_then(|report| report.fill.as_ref()), Some(super::outcome::BackpressureFill::Repeat { .. })),
                ..LoopWork::stepped(ticks)
            }
        }),
        warm_up: if warmup_reused {
            let reused = warm_up_ran - drill_warmup_skipped;
            LoopWork { credited: reused, warmup_reused: reused, ..LoopWork::default() }
        } else {
            LoopWork { stepped: warm_up_ran - drill_warmup_skipped,
                left_out: if repeat_ticks.is_some() { (full as u64).saturating_sub(warm_up_ran) } else { drill_warmup_skipped },
                proved: repeat_ticks.is_some() || drill_warmup_skipped > 0, ..LoopWork::default() }
        },
        span: LoopWork { stepped: span_ran + next_repeat_ticks, left_out: if state_repeat.is_some() { (ticks_until(span_start as f64, span_end) as u64).saturating_sub(span_ran) } else { 0 },
            proved: state_repeat.is_some(), ..LoopWork::default() },
        extra_span: extra_span.map(LoopWork::stepped),
        loss: loss_ticks.map(|ticks| LoopWork { stepped: ticks - cut_work.left_out as u64 - continued, left_out: cut_work.left_out as u64,
            proved: cut_work.proved, credited: continued, continuation_credited: continued, ..LoopWork::default() }),
        cut_reasons: cut_work.reasons,
    };
    let fields = Fields {
        disturbance_trial,
        stability_check,
        state_repeat,
        repeat_proof,
        return_witness,
        output_dropped_at_first_tick,
        ticks_simulated: warm_up_ticks + recorded,
        recorded_ticks: recorded,
        clock_tick_at_start: warm_up_ran as f64,
        every_clock_runs_through,
        total_expected_output: expected,
        used_terminal_swing_count: plan.used_terminal_swing_count(&build.plan_build()),
        pickups_from_the_take,
        inserter_clocks,
    };
    let loops = Loops {
        prepare: prepare_ticks,
        backpressure_prepare: prep.backpressure_ticks,
        fill: fill_ticks,
        warm_up: warm_up_ran,
        span: span_ran + next_repeat_ticks,
        extra_span,
        loss: loss_ticks,
    };
    // the output lines' status and evidence over the judged window: a run of the copies judges up to the copies record's
    // last tick (`copiesViewOf`), in the record's ticks (the world's); a run of one copy up to its span's, from its relative
    // start; every event after the window's end is left out, so no extra span or loss trial reaches it
    // a config of neither section: its marked drops' status `legacy` (the preflight's), where the member is asked
    if lines_statuses.is_none() && lines_asked && lines_config.output_belt.is_none() && lines_config.output_lines.is_none() {
        lines_statuses = Some(crate::output_belt_config::preflight(lines_config)?);
    }
    let mut answer_size = crate::session::AnswerSize::default();
    let lines_member = lines_statuses.as_ref().map(|statuses| {
        let (last, origin) = match world.copies_record.as_ref() {
            Some(record) => (record.run_last_tick(), 0),
            None => (span_last_tick - relative_start, relative_start),
        };
        let window = crate::output_belt_config::judged_window(last, w);
        let records = world.belts.output_belt.as_mut().and_then(|belt| {
            belt.advance_to(belt.done.max(world.tick));
            belt.hands.evidence.as_ref().map(|e| e.records.as_slice())
        }).unwrap_or_default();
        let whole = crate::output_belt_config::lines_member(statuses, window, records, origin, &labels.output_belt_lines, lines_config);
        if input.members.line_events {
            let events = crate::output_belt_config::line_events(statuses, window, records, origin, &labels.output_belt_lines, lines_config);
            answer_size.written_as(whole, events)
        } else {
            written(whole)
        }
    });
    // the copies record goes in for `go_on_at` too; the member only where asked
    let mut beside = crate::copies_record::Beside::default();
    if input.members.copies && world.copies_record.is_some() && copies.is_some_and(|c| c.read_output_key) {
        let belt = world.belts.output_belt.as_mut().ok_or("output key requested without an output belt")?;
        let mut belt_key = vec![];
        belt.key_into(world.tick, &mut belt_key);
        let stacks: usize = belt.lines.iter().map(|line| line.stacks.len()).sum();
        let key = keys::observed_words(&mut world, true)?;
        let occurrences = key.windows(belt_key.len()).filter(|&words| words == belt_key).count();
        beside.output_key = Some(serde_json::json!({"stacks":stacks, "occurrences":occurrences}));
    }
    if input.members.copies && world.copies_record.is_some() && copies.is_some_and(|c| c.lane_observation.is_some()) {
        let end = world.tick;
        let lanes: Vec<_> = world.belts.shared_lanes.iter_mut().map(|lane| {
            lane.advance_to(end);
            let mut key = vec![];
            lane.key_into(end, &mut key);
            serde_json::json!({"key": key.iter().map(u64::to_string).collect::<Vec<_>>(), "cuts": lane.cuts,
                "initial": lane.initial, "supplied": lane.supplied, "items": lane.items()})
        }).collect();
        beside.lanes = Some(serde_json::json!(lanes));
    }
    let drops = world.drops_record.take().map(|r| {
        if input.members.flat_drops { answer_size.written_as(r.member(&world), r.flat_member(&world)) } else { written(r.member(&world)) }
    });
    // Freeze the ordinary answer at the run boundary before continuing a recorded game probe.
    let traced = copies.filter(|c| c.trace.is_some() && input.members.copies && world.copies_record.is_some());
    let mut copies_made = None;
    if let Some(c) = traced {
        // the trace runs the world on, so the record is read as it stands here
        let record = world.copies_record.clone().expect("a traced run's record");
        let (items, belt) = (world.items.clone(), world.belts.output_belt.as_ref().map(|belt| belt.hands.clone()));
        let lanes = crate::copies::trial_lanes(&c.rows, c.install_config(input.config))?;
        beside.trace = Some(crate::copies_trace::Trace::finish(&mut world, &labels, &cold_plan_build, &lanes)?);
        beside.output_belt = belt.as_ref();
        beside.flat = input.members.flat_copies;
        copies_made = Some(written(record.member(&items, beside)));
    } else if let Some(record) = world.copies_record.as_ref().filter(|_| input.members.copies) {
        beside.output_belt = world.belts.output_belt.as_ref().map(|belt| &belt.hands);
        let whole = record.member(&world.items, beside.clone());
        copies_made = Some(if input.members.copies_belt && o.go_on_at.is_some() {
            #[derive(serde::Serialize)]
            struct Belt<B> {
                #[serde(skip_serializing_if = "Option::is_none")]
                output_belt: Option<B>,
            }
            answer_size.written_as(whole, Belt { output_belt: beside.output_belt.map(|belt| belt.member()) })
        } else if input.members.flat_copies {
            answer_size.written_as(whole, record.member(&world.items, crate::copies_record::Beside { flat: true, ..beside }))
        } else {
            written(whole)
        });
    }
    let output_block_rows = o.output_block_trace.as_ref().map(|request|
        crate::output_block_trace::record(&mut world.clone(), &labels, &cold_plan_build, request)).transpose()?;
    let final_hand_drops = o.final_hand_drops.as_ref().map(|name| labels.inserters.iter().position(|(id, _)| id == name)
        .map(|index| world.inserters[index].items_dropped).ok_or_else(|| format!("no final hand named {name}"))).transpose()?;
    Ok(ClockResult::Run(RunOutcome { answer_size, final_hand_drops, timetable: next_repeat_table.or(span_table).or_else(|| world.timetable.take()), first_cycle_stability, output_block_rows, fields, loops, loop_ledger, loss_args, fill: fill_report, loss_series, transfers: transfer_history, final_history, transitions, stock: recording.map(|r| r.map(|r| r.named(&labels, &world.items))), priced_span,
        fuel_levels: fuel_levels.map(|f| f.series(&labels.machines)), timeline_recording, shadow, wake_activations,
        copies: copies_made,
        transfer_plan: input.members.transfer_plan.then(|| TransferPlan {
            late_output_hands_check,
            ..TransferPlan::of(plan, crate::plan::crafting_shares(&build.plan_build(), plan), late_output_hands)
        }),
        output_cycle_plan: input.members.output_cycle_plan.then(|| {
            let (setpoint, _) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
            crate::plan_member::OutputCyclePlanRead::of(plan, &setpoint.item)
        }),
        plan_marks: input.members.plan_marks.then(|| crate::plan_member::PlanMarks::of(plan, input.options.fractional_swings == Some(true))),
        drops,
        copies_at_ends: go_on.map(|g| g.made),
        output_lines: lines_member }))
}

/// What the copies made at an end the run was asked at
#[derive(serde::Serialize)]
struct MadeAtEnd<M> {
    count: f64,
    last_tick: i64,
    made: M,
}

/// The ends a run of the copies is asked at whether to go on (`go_on_at`), and what the copies made at each it reached
struct GoOnStops<'a> {
    ends: Vec<f64>,
    /// The window cycles asked at, one an end
    counts: &'a [f64],
    stop: Option<usize>,
    made: Vec<Box<RawValue>>,
}

impl GoOnStops<'_> {
    /// At every end reached and not yet asked, keeps what the copies made so far and the tick; whether the run stops here.
    /// After its stop a run is asked no more, also in the repeat it still runs on.
    fn stops_at(&mut self, world: &World) -> bool {
        while let Some(&end) = self.ends.get(self.made.len()) {
            if self.stop.is_some_and(|stop| self.made.len() > stop) || (world.tick as f64) < end {
                return false;
            }
            let at = self.made.len();
            let made = world.copies_record.as_ref().map(|r| r.made_flat());
            self.made.push(written(MadeAtEnd { count: self.counts[at], last_tick: world.tick, made }));
            if self.stop == Some(at) {
                return true;
            }
        }
        false
    }
}

/// The tick at which a run from `start` is asked for each count of window cycles: where a run made for that many has run its
/// last tick, the repeat of its stability check (`repeatCheckOf`) included; each rounded up on its own. The run asked runs its
/// own repeat on past its span, so an end may lie there, but not after it.
fn go_on_ends(counts: &[f64], start: f64, w: f64, span_end: f64, repeat_cycles: Option<f64>) -> Res<Vec<f64>> {
    let last_tick_of = |recorded_end: f64| match repeat_cycles {
        Some(cycles) => (recorded_end + w * (cycles - 1.0)).ceil(),
        None => recorded_end,
    };
    let run_end = last_tick_of(span_end);
    let ends: Vec<f64> = counts.iter().map(|&n| last_tick_of((start + w * n).ceil())).collect();
    if ends.iter().any(|&end| end > run_end) {
        return Err("go_on_at: The ends to stop at must not come after the run's last tick".into());
    }
    Ok(ends)
}

/// Keep this list in sync with the live reads after `loss_trials` in `run_clock`.
fn reads_after_loss(input: &RunInput<'_>, world: &World, has_reader: bool, lines_asked: bool) -> bool {
    let o = input.options;
    // The copies member also owns its output key, lane observations and trace.
    has_reader || lines_asked || (input.members.copies && input.copies.is_some())
        || world.drops_record.is_some() || world.timetable.is_some()
        || o.output_block_trace.is_some() || o.final_hand_drops.is_some()
}

/// Where the relative ticks count from moves (`relative_tick.start`): the transfer tracker reads its ticks from there
fn set_origin(world: &mut World, tick: i64) {
    if let Some(t) = world.transfers.as_mut() {
        t.origin = tick;
    }
    if let Some(s) = world.states.as_mut() {
        s.origin = tick;
    }
}

#[cfg(test)]
#[path = "configured_controls_tests.rs"]
mod configured_controls_tests;

#[cfg(test)]
#[path = "planner_copies_tests.rs"]
mod planner_copies_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn timeline_build() -> Value {
        let mut config: Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
        )).unwrap();
        config.as_object_mut().unwrap().remove("format");
        config["setpoint"]["copies"] = json!(1);
        config["setpoint"]["items_per_second"] = json!(20);
        config["chests"] = json!([{"id": 1, "type": "infinity-chest", "item_filter": []}]);
        for lane in config["belts"][0]["lanes"].as_array_mut().unwrap() {
            lane["lane_end"] = json!({"kind": "infinite"});
        }
        config["inserters"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        config["drills"]["configs"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        config
    }

    fn timeline_run(config: &Value, options: Value, copies: Option<Value>) -> Res<Value> {
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let mut session = crate::session::Session::new(data, RadiusTable::builtin());
        let members = Members { timeline_recording: true, stock: true, ..Default::default() };
        let copies = copies.map(|copy| copy.to_string());
        let output = session.run(&config.to_string(), &options.to_string(), copies.as_deref(), members)?;
        Ok(serde_json::from_str(&output).unwrap())
    }

    fn witness_run(config: &Value, options: &Value, compact: bool) -> Res<Value> {
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let mut session = crate::session::Session::new(data, RadiusTable::builtin());
        let members = if compact {
            let text = json!({"config": "", "options": "", "members": {"stock": true, "timetable_runs": true}}).to_string();
            let crate::request::Operation::Run { members, .. } = crate::request::Request::read(&text)?.operation else { unreachable!() };
            members
        } else {
            Members { stock: true, ..Default::default() }
        };
        let output = session.run(&config.to_string(), &options.to_string(), None, members)?;
        Ok(serde_json::from_str(&output).unwrap())
    }

    fn witness_build() -> Value {
        json!({
            "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.5, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.25}],
            "inserters": [
                {"id": 1, "source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "ALWAYS"}}},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 240, "ranges": [{"start": 0, "end": 59}]}}}
            ],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
                {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "infinite"}},
                {"ingredient": null, "stack_size": 4}
            ]}],
            "chests": [{"id": 1, "type": "buffer-chest", "storage_size": 4800, "item_filter": {"name": "iron-gear-wheel", "quality": "normal"}}]
        })
    }

    fn witness_options() -> Value {
        json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 2,
            "simulate_window_cycles": 3, "machine_stock": true, "record_timetable": true})
    }

    /// The witness options of a run that asks for no timetable: `record_timetable` taken out, not set to false
    fn quiet_witness_options() -> Value {
        let mut options = witness_options();
        options.as_object_mut().unwrap().remove("record_timetable");
        options
    }

    /// A run through `clock_run` with the same reader on every side: the answer, and the world tick where the fill
    /// ends (none without a fill) and where the warm-up starts
    fn started_run(config: &Value, options: &Value, layout: Option<&Value>) -> (Value, Option<i64>, i64) {
        let parsed = config::config_of_value(config.clone()).unwrap();
        let options = RunOptions::parse(&options.to_string()).unwrap();
        let copies = layout.map(|layout| crate::copies::Copies::of(
            &serde_json::from_value(config.clone()).unwrap(),
            &serde_json::from_value(layout.clone()).unwrap(),
        ).unwrap());
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let radius = RadiusTable::builtin();
        let members = Members { stock: true, ..Default::default() };
        let input = RunInput { config: &parsed, options: &options, data: &data, radius: &radius, prepared: None,
            loss_series: false, members, copies: copies.as_ref() };
        let (mut fill_end, mut warmup_start) = (None, None);
        let run = {
            let mut reader = |at: &str, world: &World| match at {
                "fill_end" => fill_end = Some(world.tick),
                "warmup_start" => warmup_start = Some(world.tick),
                _ => {}
            };
            let ClockResult::Run(run) = clock_run(&input, Some(&mut reader)).unwrap() else { panic!("expected a clock run") };
            run
        };
        let answer = serde_json::from_str(&crate::answer_text::outcome_text(&run, members)).unwrap();
        (answer, fill_end, warmup_start.expect("a warm-up start"))
    }

    fn fill_ticks(answer: &Value) -> i64 {
        answer["fills"][0]["fill"]["ticks"].as_i64().unwrap_or_else(|| panic!("no fill: {}", answer["fills"]))
    }

    /// A timetable that holds recorded rows for every record (the side that asked for one)
    fn assert_recorded_timetable(answer: &Value) {
        let records = answer["timetable"].as_array().expect("a timetable");
        assert!(!records.is_empty());
        for record in records {
            assert!(!record["rows"].as_array().unwrap().is_empty(), "{record}");
        }
    }

    fn assert_no_timetable(answer: &Value) {
        assert!(answer.get("timetable").is_none_or(Value::is_null), "{}", answer["timetable"]);
    }

    /// Asking for a timetable leaves the run as it is without one: the fill, the world tick where the warm-up starts,
    /// the stepped work of every loop and the stock. Only the side that asked has a timetable.
    #[test]
    fn a_timetable_leaves_the_backpressure_start_unchanged() {
        let config = witness_build();
        let (quiet, quiet_fill_end, quiet_start) = started_run(&config, &quiet_witness_options(), None);
        let fill = fill_ticks(&quiet);
        // the fixture's quiet fill is not a whole number of its 240-tick window cycles: an aligned fill would end elsewhere
        assert!(fill > 0 && fill % 240 != 0, "quiet fill of {fill} ticks");
        assert_no_timetable(&quiet);
        let (logged, logged_fill_end, logged_start) = started_run(&config, &witness_options(), None);
        assert_recorded_timetable(&logged);
        assert_eq!(logged["fills"], quiet["fills"]);
        assert_eq!(logged_fill_end, quiet_fill_end);
        assert_eq!(logged_start, quiet_start);
        assert_eq!(logged["loop_ledger"], quiet["loop_ledger"]);
        assert_eq!(logged["loops"], quiet["loops"]);
        assert_eq!(logged["ticks"], quiet["ticks"]);
        assert_eq!(logged["stock"], quiet["stock"]);
        // the recorded position is the clock's, which counts from the warm-up's start: not the world tick modulo the cycle
        assert_ne!(logged_start % 240, 0, "the fixture's warm-up must start off a whole window cycle");
        let clocked = logged["timetable"].as_array().unwrap().iter()
            .find(|record| record["window_cycle_ticks"] == 240).expect("the clocked hand's record");
        // a row is written after its tick's step, for the tick the step makes (`now`): the row of tick t holds the clock's
        // position (t + offset) mod 240, and the warm-up's reset puts the offset at minus its start
        let row_of = |tick: i64| &clocked["rows"][(tick - clocked["first_tick"].as_i64().unwrap()) as usize];
        assert_eq!(row_of(logged_start + 1)[2], 1, "{}", row_of(logged_start + 1));
        assert_eq!(row_of(logged_start + 239)[2], 239, "{}", row_of(logged_start + 239));
        assert_eq!(row_of(logged_start + 240)[2], 0, "{}", row_of(logged_start + 240));
    }

    /// The same pair through the session with no reader: the stepped work and the stock are the quiet run's
    #[test]
    fn a_timetable_leaves_the_session_run_work_unchanged() {
        let config = witness_build();
        let quiet = witness_run(&config, &quiet_witness_options(), false).unwrap();
        let logged = witness_run(&config, &witness_options(), false).unwrap();
        assert_no_timetable(&quiet);
        assert_recorded_timetable(&logged);
        assert_eq!(logged["fills"], quiet["fills"]);
        assert_eq!(logged["loop_ledger"], quiet["loop_ledger"]);
        assert_eq!(logged["loops"], quiet["loops"]);
        assert_eq!(logged["ticks"], quiet["ticks"]);
        assert_eq!(logged["stock"], quiet["stock"]);
    }

    /// A run that records the maker log's timetable (`log_timetable`) is counted toward the session's bounds as the same
    /// run without it, so a logged generation keeps and drops the answers a quiet one does. Its answer, reused too, keeps
    /// the timetable. A timetable a run asks for itself counts
    #[test]
    fn a_session_counts_the_log_timetable_answer_as_the_quiet_answer() {
        let session = || crate::session::Session::new(serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap(), RadiusTable::builtin());
        let config = witness_build().to_string();
        let members = Members { stock: true, ..Default::default() };
        let mut logged_options = quiet_witness_options();
        logged_options["record_timetable"] = json!(true);
        logged_options["log_timetable"] = json!(true);
        let mut quiet = session();
        let quiet_answer: Value = serde_json::from_str(&quiet.run(&config, &quiet_witness_options().to_string(), None, members).unwrap()).unwrap();
        let mut logged = session();
        let logged_text = logged.run(&config, &logged_options.to_string(), None, members).unwrap();
        let logged_answer: Value = serde_json::from_str(&logged_text).unwrap();
        assert_no_timetable(&quiet_answer);
        assert_recorded_timetable(&logged_answer);
        let mut without = logged_answer.clone();
        without.as_object_mut().unwrap().remove("timetable");
        assert_eq!(without, quiet_answer);
        let (_, quiet_kept, quiet_bytes) = quiet.answers_kept();
        assert_eq!(logged.answers_kept(), (0, quiet_kept, quiet_bytes));
        let again: Value = serde_json::from_str(&logged.run(&config, &logged_options.to_string(), None, members).unwrap()).unwrap();
        assert_eq!(logged.answers_kept().0, 1);
        assert_eq!(again["timetable"], logged_answer["timetable"]);
        let mut asked = session();
        asked.run(&config, &witness_options().to_string(), None, members).unwrap();
        assert!(asked.answers_kept().2 > quiet_bytes + logged_answer["timetable"].to_string().len());
    }

    /// `align_fill` fills to a whole number of window cycles, with or without a timetable, and starts elsewhere than the
    /// ordinary fill
    #[test]
    fn an_explicit_alignment_fills_to_whole_window_cycles_with_or_without_a_timetable() {
        let config = witness_build();
        let (ordinary, _, ordinary_start) = started_run(&config, &quiet_witness_options(), None);
        let mut options = quiet_witness_options();
        options["align_fill"] = json!(true);
        let (aligned, aligned_fill_end, aligned_start) = started_run(&config, &options, None);
        assert_eq!(fill_ticks(&aligned) % 240, 0, "{}", aligned["fills"]);
        assert_ne!(aligned["fills"], ordinary["fills"]);
        assert_ne!(aligned_start, ordinary_start);
        assert_no_timetable(&aligned);
        options["record_timetable"] = json!(true);
        let (recorded, recorded_fill_end, recorded_start) = started_run(&config, &options, None);
        assert_recorded_timetable(&recorded);
        assert_eq!(recorded["fills"], aligned["fills"]);
        assert_eq!(recorded_fill_end, aligned_fill_end);
        assert_eq!(recorded_start, aligned_start);
        assert_eq!(recorded["loop_ledger"], aligned["loop_ledger"]);
        assert_eq!(recorded["stock"], aligned["stock"]);
    }

    /// A run of the copies fills to a whole number of window cycles, with or without a timetable
    #[test]
    fn a_run_of_copies_fills_to_whole_window_cycles_with_or_without_a_timetable() {
        let mut config = witness_build();
        config["setpoint"]["copies"] = json!(2);
        let layout = json!({"rows": [], "copies": {"later": ["whole"]}});
        let mut options = quiet_witness_options();
        options["build_copies"] = json!({"later": ["whole"]});
        let (copies, copies_fill_end, copies_start) = started_run(&config, &options, Some(&layout));
        assert_eq!(fill_ticks(&copies) % 240, 0, "{}", copies["fills"]);
        assert_no_timetable(&copies);
        options["record_timetable"] = json!(true);
        let (recorded, recorded_fill_end, recorded_start) = started_run(&config, &options, Some(&layout));
        assert_recorded_timetable(&recorded);
        assert_eq!(recorded["fills"], copies["fills"]);
        assert_eq!(recorded_fill_end, copies_fill_end);
        assert_eq!(recorded_start, copies_start);
        assert_eq!(recorded["loop_ledger"], copies["loop_ledger"]);
    }

    /// On a part-tick window cycle an aligned fill keeps the cold start; a timetable alone fills as the quiet run does
    #[test]
    fn a_part_tick_window_cycle_keeps_the_cold_start_only_where_the_fill_is_aligned() {
        let config = witness_build();
        let mut options = quiet_witness_options();
        options["window_cycle_ticks"] = json!(240.5);
        let (quiet, quiet_fill_end, quiet_start) = started_run(&config, &options, None);
        assert!(fill_ticks(&quiet) > 0);
        options["record_timetable"] = json!(true);
        let (logged, logged_fill_end, logged_start) = started_run(&config, &options, None);
        assert_eq!(logged["fills"], quiet["fills"]);
        assert_eq!(logged_fill_end, quiet_fill_end);
        assert_eq!(logged_start, quiet_start);
        assert_eq!(logged["loop_ledger"], quiet["loop_ledger"]);
        options["align_fill"] = json!(true);
        let (aligned, aligned_fill_end, _) = started_run(&config, &options, None);
        assert_eq!(aligned["fills"][0]["kept_cold"], "fractional_window_cycle", "{}", aligned["fills"]);
        assert_eq!(aligned_fill_end, None);
    }

    /// Without the fill (a cold start) a timetable changes nothing either
    #[test]
    fn a_timetable_leaves_a_cold_start_unchanged() {
        let config = witness_build();
        let mut options = quiet_witness_options();
        options.as_object_mut().unwrap().remove("fill_start");
        let (quiet, quiet_fill_end, quiet_start) = started_run(&config, &options, None);
        assert_eq!(quiet_fill_end, None);
        options["record_timetable"] = json!(true);
        let (logged, logged_fill_end, logged_start) = started_run(&config, &options, None);
        assert_recorded_timetable(&logged);
        assert_eq!(logged_fill_end, None);
        assert_eq!(logged_start, quiet_start);
        assert_eq!(logged["loop_ledger"], quiet["loop_ledger"]);
        assert_eq!(logged["stock"], quiet["stock"]);
    }

    #[test]
    fn long_run_can_certify_in_sampled_bins_past_a_shorter_pilot_budget() {
        use super::super::repeat_ledger::FAIL_EXACT_READS;
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        let mut config = request["config"].take();
        // Idle hands give an exact repeat. The whole-tick bin still spans four fractional window cycles.
        for inserter in config["inserters"].as_array_mut().unwrap() {
            inserter["overrides"]["enable_control"]["ranges"] = json!([]);
        }
        let mut options = request["options"].take();
        options.as_object_mut().unwrap().remove("disturbance_trial");
        options["detect_repeat"] = json!(true);
        options["observe_repeat_proof"] = json!(true);
        options["simulate_window_cycles"] = json!(8);
        options["machine_stock"] = json!(true);
        let cap_cycles = 1;
        let previous = FAIL_EXACT_READS.replace(true);
        let ordinary = witness_run(&config, &options, false);
        options["prove_repeat_cycles"] = json!(cap_cycles);
        let priced = witness_run(&config, &options, false);
        FAIL_EXACT_READS.set(previous);

        let ordinary = ordinary.unwrap();
        let mut priced = priced.unwrap();
        let span = priced.as_object_mut().unwrap().remove("priced_span").unwrap();
        assert_eq!(ordinary["fields"]["repeat_proof"]["status"], "sampled");
        assert_eq!(span["status"], "proved", "{span}");
        assert_eq!(span["ticks_added"], 0);
        let repeat = &span["repeat"];
        let closing_bin = repeat["certification"]["closing_bin"].as_i64().unwrap() as f64;
        assert!(closing_bin * repeat["window_cycles_per_bin"].as_f64().unwrap() > cap_cycles as f64);
        assert!(closing_bin * repeat["bin_ticks"].as_f64().unwrap() <= ordinary["fields"]["recorded_duration.ticks"].as_f64().unwrap());
        assert_eq!(priced, ordinary);
    }

    #[test]
    fn return_witness_wired_for_exact_and_priced_long_runs() {
        use super::super::repeat_ledger::FAIL_EXACT_READS;

        // S1: IRON_GEAR_WHEEL_BULK with a simple clocked run
        let mut config: Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/config-samples/intermediates/iron-gear-wheel/iron-gear-wheel-bulk.json"
        )).unwrap();
        config.as_object_mut().unwrap().remove("format");
        config["inserters"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        config["inserters"][1]["overrides"] = json!({
            "enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 360, "ranges": [{"start": 0, "end": 59}]}
        });
        let options = json!({
            "cold_start": true,
            "window_cycle_ticks": 360,
            "warmup_window_cycles": 2,
            "detect_repeat": true,
            "observe_repeat_proof": true,
            "simulate_window_cycles": 20,
            "machine_stock": true,
        });

        let exact = witness_run(&config, &options, false).unwrap();
        assert_eq!(exact["fields"]["repeat_proof"]["status"], "proved");
        let evidence = &exact["fields"]["repeat_proof"]["evidence"];
        let witness = exact["fields"].get("return_witness").expect("exact long run must publish return_witness");
        let bins = &witness["bins"];
        let period = bins["period_ticks"].as_i64().unwrap();
        let bin_ticks = bins["bin_ticks"].as_i64().unwrap();
        assert_eq!(period, evidence["repeat_ticks"].as_i64().unwrap());
        assert_eq!((bins["to"].as_i64().unwrap() - bins["from"].as_i64().unwrap()) * bin_ticks, period);
        assert_eq!(witness["covered"], json!(["machines", "hands"]));
        assert_eq!(witness["lanes"], json!([]));

        // FAIL_EXACT_READS -> sampled, no return_witness
        let previous = FAIL_EXACT_READS.replace(true);
        let sampled = witness_run(&config, &options, false).unwrap();
        FAIL_EXACT_READS.set(previous);
        assert_eq!(sampled["fields"]["repeat_proof"]["status"], "sampled");
        assert!(sampled["fields"].get("return_witness").is_none());

        // Priced span (prove_repeat_cycles) on fractional-loss fixture
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        let mut frac_config = request["config"].take();
        for inserter in frac_config["inserters"].as_array_mut().unwrap() {
            inserter["overrides"]["enable_control"]["ranges"] = json!([]);
        }
        let mut frac_opts = request["options"].take();
        frac_opts.as_object_mut().unwrap().remove("disturbance_trial");
        frac_opts["detect_repeat"] = json!(true);
        frac_opts["observe_repeat_proof"] = json!(true);
        frac_opts["simulate_window_cycles"] = json!(8);
        frac_opts["machine_stock"] = json!(true);
        frac_opts["prove_repeat_cycles"] = json!(1);
        let previous = FAIL_EXACT_READS.replace(true);
        let priced = witness_run(&frac_config, &frac_opts, false).unwrap();
        FAIL_EXACT_READS.set(previous);
        assert_eq!(priced["priced_span"]["status"], "proved");
        assert!(priced["priced_span"].get("return_witness").is_some(), "proved priced_span must publish return_witness");
        assert!(priced["fields"].get("return_witness").is_none(), "sampled exact proof must not publish fields.return_witness");
    }

    #[test]
    fn witness_narrow_stock_preserves_aligned_fill_and_hands() {
        let config = witness_build();
        // the aligned fill against the ordinary one; the full and the narrow stock both on the aligned fill
        let mut options = witness_options();
        options["align_fill"] = json!(true);
        let full = witness_run(&config, &options, false).unwrap();
        let short = witness_run(&config, &quiet_witness_options(), false).unwrap();
        assert_ne!(full["fills"][0]["fill"]["ticks"], short["fills"][0]["fill"]["ticks"]);
        options["record_timetable"] = json!(false);
        for detail in ["hand-items", "hand-inputs"] {
            options["stock_detail"] = json!(detail);
            let narrow = witness_run(&config, &options, false).unwrap();
            assert_eq!(narrow["fills"], full["fills"]);
            assert_eq!(narrow["fields"]["clock_tick_at_start"], full["fields"]["clock_tick_at_start"]);
            for (a, b) in narrow["stock"]["inserters"].as_array().unwrap().iter().zip(full["stock"]["inserters"].as_array().unwrap()) {
                assert_eq!(a["held"], b["held"]);
                assert_eq!(a["held_item"], b["held_item"]);
                assert_eq!(a["factorio_state"], json!([]));
                assert_eq!(a["status"], json!([]));
                assert_eq!(a["at_pickup"], json!([]));
                assert!(a.get("drop_room").is_none());
            }
            if detail == "hand-inputs" {
                let machine = &narrow["stock"]["machines"][0];
                assert_eq!(machine["inputs"], full["stock"]["machines"][0]["inputs"]);
                assert_eq!(machine["outputs"], json!([]));
                for member in ["products_finished", "crafts_started", "fluid_produced", "results_placed"] {
                    assert!(machine.get(member).is_none(), "{member}");
                }
            } else {
                assert_eq!(narrow["stock"]["machines"], json!([]));
            }
        }
    }

    #[test]
    fn witness_timetable_runs_match_the_recorded_span() {
        let config = witness_build();
        // on the ordinary fill and on the aligned one the production witnesses ask for (takt-output-witness.ts)
        for align in [false, true] {
            let mut options = witness_options();
            if align {
                options["align_fill"] = json!(true);
            }
            let full = witness_run(&config, &options, false).unwrap();
            options["timetable_span_only"] = json!(true);
            let compact = witness_run(&config, &options, true).unwrap();
            assert_eq!(compact["fills"], full["fills"]);
            for (raw, packed) in full["timetable"].as_array().unwrap().iter().zip(compact["timetable"].as_array().unwrap()) {
                let period = packed["window_cycle_ticks"].as_i64();
                let zero = (packed["first_tick"].as_i64().unwrap() - raw["first_tick"].as_i64().unwrap()) as usize;
                let mut count = 0;
                for run in packed["runs"].as_array().unwrap() {
                    let length = run[0].as_i64().unwrap();
                    let position = run[3].as_i64().unwrap();
                    for offset in 0..length {
                        let position = period.map_or(-1, |p| (position + offset) % p);
                        assert_eq!(raw["rows"][zero + count], json!([run[1], run[2], position]));
                        count += 1;
                    }
                }
                assert!(zero > 0);
                assert_eq!(count, 720);
            }
        }
    }

    #[test]
    fn witness_first_cycle_stability_matches_standalone_with_export_shortfalls() {
        let mut config = witness_build();
        config["belts"].as_array_mut().unwrap().push(json!({
            "id": 2, "type": "turbo-transport-belt", "lanes": [
                {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "consumption_per_second": 40},
                {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}
            ]
        }));
        config["chests"].as_array_mut().unwrap().push(json!({
            "id": 2, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 8}]
        }));
        config["inserters"].as_array_mut().unwrap().push(json!({
            "id": 3, "source": {"type": "chest", "id": 2}, "sink": {"type": "belt", "id": 2, "belt_direction": 0},
            "stack_size": 1, "overrides": {"enable_control": {"mode": "ALWAYS"}}
        }));
        for histories in [true, false] {
            let mut options = witness_options();
            options["simulate_window_cycles"] = json!(1);
            options["record_histories"] = json!(histories);
            let standalone = witness_run(&config, &options, false).unwrap();
            assert!(!standalone["fields"]["stability_check"]["export_shortfalls"].as_array().unwrap().is_empty());
            options["simulate_window_cycles"] = json!(3);
            options["first_cycle_stability"] = json!(true);
            let combined = witness_run(&config, &options, false).unwrap();
            assert_eq!(combined["first_cycle_stability"], standalone["fields"]["stability_check"]);
        }
    }

    #[test]
    fn non_orbit_repeat_counts_output_when_histories_are_off() {
        let config = json!({
            "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.0, "copies": 1},
            "overrides": {"lcm": 1, "terminal_swing_count": 1},
            "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.0}],
            "inserters": [
                {"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "machine", "id": 1}, "stack_size": 3,
                    "overrides": {"enable_control": {"mode": "ALWAYS"}}},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 60, "ranges": [{"start": 0, "end": 10}]}}}
            ],
            "belts": [],
            "chests": [
                {"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
                {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]}
            ]
        });

        let mut single_opts = json!({
            "cold_start": true,
            "window_cycle_ticks": 60,
            "warmup_window_cycles": 20,
            "simulate_window_cycles": 1,
            "record_histories": true
        });
        let with_histories = witness_run(&config, &single_opts, false).unwrap();
        let expected_stability = &with_histories["fields"]["stability_check"];
        let repeat_cycles = expected_stability["repeat_window_cycles"].as_f64().expect("a multi-cycle repeat");
        assert!(repeat_cycles > 1.0, "expected a multi-cycle repeat: {expected_stability}");
        assert_eq!(expected_stability["holds"], json!(true), "{expected_stability}");
        let expected_repeat_output = expected_stability["repeat_output_items"].as_f64().unwrap();
        assert!(expected_repeat_output > 0.0, "{expected_stability}");

        single_opts["record_histories"] = json!(false);
        let without_histories = witness_run(&config, &single_opts, false).unwrap();
        assert_eq!(without_histories["fields"]["stability_check"], *expected_stability);

        // Also check first_cycle_stability over a multi-cycle span (matching witness screens).
        let mut combined_opts = json!({
            "cold_start": true,
            "window_cycle_ticks": 60,
            "warmup_window_cycles": 20,
            "simulate_window_cycles": 3,
            "first_cycle_stability": true,
            "record_histories": true
        });
        let combined_on = witness_run(&config, &combined_opts, false).unwrap();
        assert_eq!(combined_on["first_cycle_stability"], *expected_stability);
        combined_opts["record_histories"] = json!(false);
        let combined_off = witness_run(&config, &combined_opts, false).unwrap();
        assert_eq!(combined_off["first_cycle_stability"], *expected_stability);

        // Full transfer histories remain unrecorded when record_histories is false.
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let mut session = crate::session::Session::new(data, RadiusTable::builtin());
        let with_log_member = session.run(
            &config.to_string(),
            &single_opts.to_string(),
            None,
            Members { transfers: true, ..Default::default() },
        ).unwrap();
        let with_log_member: Value = serde_json::from_str(&with_log_member).unwrap();
        assert_eq!(with_log_member["fields"]["stability_check"], *expected_stability);
        assert_eq!(with_log_member["transfers"]["entities"], json!([]));
    }

    #[test]
    fn export_shortfalls_match_with_histories_off() {
        let make_config = |consumption_per_second: f64| {
            json!({
                "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.0, "copies": 1},
                "overrides": {"lcm": 1, "terminal_swing_count": 1},
                "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.0}],
                "inserters": [
                    {"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "machine", "id": 1}, "stack_size": 3,
                        "overrides": {"enable_control": {"mode": "ALWAYS"}}},
                    {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                        "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 60, "ranges": [{"start": 0, "end": 10}]}}},
                    {"id": 3, "source": {"type": "chest", "id": 2}, "sink": {"type": "belt", "id": 1, "belt_direction": 0}, "stack_size": 2,
                        "overrides": {"enable_control": {"mode": "ALWAYS"}}}
                ],
                "belts": [{
                    "id": 1, "type": "turbo-transport-belt", "lanes": [
                        {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "consumption_per_second": consumption_per_second},
                        {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}
                    ]
                }],
                "chests": [
                    {"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
                    {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]}
                ]
            })
        };

        // 1. Export demand is met: holds must stay true and export_shortfalls empty with histories off.
        let met_config = make_config(2.0);
        for orbit in [false, true] {
            let mut single_opts = json!({
                "cold_start": true,
                "window_cycle_ticks": 60,
                "warmup_window_cycles": 20,
                "simulate_window_cycles": 1,
                "orbit_judging": orbit,
                "record_histories": true
            });
            let on = witness_run(&met_config, &single_opts, false).unwrap();
            let expected = &on["fields"]["stability_check"];
            assert_eq!(expected["holds"], json!(true), "orbit={orbit}: {expected}");
            assert!(expected.get("export_shortfalls").is_none(), "orbit={orbit}: {expected}");

            single_opts["record_histories"] = json!(false);
            let off = witness_run(&met_config, &single_opts, false).unwrap();
            assert_eq!(off["fields"]["stability_check"], *expected, "met single orbit={orbit}");

            let mut combined_opts = json!({
                "cold_start": true,
                "window_cycle_ticks": 60,
                "warmup_window_cycles": 20,
                "simulate_window_cycles": 3,
                "first_cycle_stability": true,
                "orbit_judging": orbit,
                "record_histories": true
            });
            let combined_on = witness_run(&met_config, &combined_opts, false).unwrap();
            assert_eq!(combined_on["first_cycle_stability"], *expected, "met combined on orbit={orbit}");
            combined_opts["record_histories"] = json!(false);
            let combined_off = witness_run(&met_config, &combined_opts, false).unwrap();
            assert_eq!(combined_off["first_cycle_stability"], *expected, "met combined off orbit={orbit}");
        }

        // 2. Partial shortfall: delivered_per_second must match histories-on rather than dropping to 0.
        let short_config = make_config(40.0);
        for orbit in [false, true] {
            let mut single_opts = json!({
                "cold_start": true,
                "window_cycle_ticks": 60,
                "warmup_window_cycles": 20,
                "simulate_window_cycles": 1,
                "orbit_judging": orbit,
                "record_histories": true
            });
            let on = witness_run(&short_config, &single_opts, false).unwrap();
            let expected = &on["fields"]["stability_check"];
            let shortfalls = expected["export_shortfalls"].as_array().expect("export_shortfalls");
            assert_eq!(shortfalls.len(), 1, "orbit={orbit}: {expected}");
            assert!(shortfalls[0]["delivered_per_second"].as_f64().unwrap() > 0.0, "orbit={orbit}: {expected}");

            single_opts["record_histories"] = json!(false);
            let off = witness_run(&short_config, &single_opts, false).unwrap();
            assert_eq!(off["fields"]["stability_check"], *expected, "short single orbit={orbit}");

            let mut combined_opts = json!({
                "cold_start": true,
                "window_cycle_ticks": 60,
                "warmup_window_cycles": 20,
                "simulate_window_cycles": 3,
                "first_cycle_stability": true,
                "orbit_judging": orbit,
                "record_histories": true
            });
            let combined_on = witness_run(&short_config, &combined_opts, false).unwrap();
            combined_opts["record_histories"] = json!(false);
            let combined_off = witness_run(&short_config, &combined_opts, false).unwrap();
            assert_eq!(combined_off["first_cycle_stability"], combined_on["first_cycle_stability"], "short combined orbit={orbit}");
        }

        // 3. Full transfer histories remain unrecorded when record_histories is false.
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let mut session = crate::session::Session::new(data, RadiusTable::builtin());
        let opts = json!({
            "cold_start": true,
            "window_cycle_ticks": 60,
            "warmup_window_cycles": 20,
            "simulate_window_cycles": 1,
            "record_histories": false
        });
        let with_log_member = session.run(
            &met_config.to_string(),
            &opts.to_string(),
            None,
            Members { transfers: true, final_history: true, ..Default::default() },
        ).unwrap();
        let with_log_member: Value = serde_json::from_str(&with_log_member).unwrap();
        assert_eq!(with_log_member["fields"]["stability_check"]["holds"], json!(true));
        assert!(with_log_member["fields"]["stability_check"].get("export_shortfalls").is_none());
        assert_eq!(with_log_member["transfers"]["entities"], json!([]));
    }

    #[test]
    fn timeline_whole_exact_cycle_matches_numeric_cycle() {
        let config = timeline_build();
        for max_ticks in [0, 240] {
            let mut options = json!({
                "cold_start": true, "window_cycle_ticks": 240, "machine_stock": true,
                "warmup_window_cycles": 2,
                "timeline_recording": {"window_cycle_ticks": 240, "max_ticks": max_ticks}
            });
            let numeric = timeline_run(&config, options.clone(), None).unwrap();
            options["exact_window_cycle"] = json!({"numerator": 240, "denominator": 1});
            let exact = timeline_run(&config, options, None).unwrap();
            assert!(!numeric["stock"].is_null());
            assert_eq!(exact["timeline_recording"], numeric["timeline_recording"]);
            assert_eq!(exact["stock"], numeric["stock"]);
            assert_eq!(exact["fields"]["clock_tick_at_start"], numeric["fields"]["clock_tick_at_start"]);
        }
    }

    fn assert_fractional_timeline(numerator: u64, denominator: u64) {
        let period = numerator as f64 / denominator as f64;
        let mut config = timeline_build();
        config["inserters"][0]["overrides"]["enable_control"] = json!({
            "mode": "CLOCKED", "window_cycle_ticks": period, "ranges": [{"start": 2, "end": 50}]
        });
        let mut options = json!({
            "cold_start": true, "warmup_window_cycles": 0,
            "exact_window_cycle": {"numerator": numerator, "denominator": denominator},
            "timeline_recording": {"window_cycle_ticks": period, "settle_window_cycles": 2}
        });
        let full = timeline_run(&config, options.clone(), None).unwrap();
        let recording = &full["timeline_recording"];
        assert_eq!(recording["end_tick"].as_f64(), Some(period.ceil()));
        assert_eq!(recording["truncated"], false);
        assert_eq!(recording["requested_ticks"].as_f64(),
            Some(period.min(full["loops"]["span"].as_f64().unwrap())));
        assert_eq!(recording["ticks_before_recording"].as_f64(), Some(period * 2.0));

        options["timeline_recording"]["settle_ticks"] = json!(17);
        options["timeline_recording"]["max_ticks"] = json!(0);
        let clipped = timeline_run(&config, options, None).unwrap();
        let recording = &clipped["timeline_recording"];
        assert_eq!(recording["end_tick"].as_f64(), Some(0.0));
        assert_eq!(recording["truncated"], true);
        assert_eq!(recording["requested_ticks"].as_f64(),
            Some(period.min(clipped["loops"]["span"].as_f64().unwrap())));
        assert_eq!(recording["ticks_before_recording"].as_f64(), Some(17.0));
    }

    #[test]
    fn timeline_fractional_subtick_cycle() {
        assert_fractional_timeline(640, 3);
    }

    #[test]
    fn timeline_fractional_float_clock_cycle() {
        assert_fractional_timeline(10_499_999_999, 100_000_000);
    }

    #[test]
    fn timeline_retains_exact_cycle_validation() {
        let config = timeline_build();
        let mut options = json!({
            "cold_start": true, "exact_window_cycle": {"numerator": 1280, "denominator": 6},
            "timeline_recording": {"window_cycle_ticks": 640.0 / 3.0}
        });
        assert_eq!(timeline_run(&config, options.clone(), None).unwrap_err(),
            "an exact_window_cycle that is not whole (its p/q from the ratio, not ported)");
        options["exact_window_cycle"] = json!({"numerator": 640, "denominator": 3});
        options["window_cycle_ticks"] = json!(240);
        assert_eq!(timeline_run(&config, options, None).unwrap_err(),
            "an exact_window_cycle other than the window_cycle_ticks (not ported)");
    }

    fn timeline_entity_ids(output: &Value) -> Vec<&str> {
        output["timeline_recording"]["entities"].as_array().unwrap().iter()
            .map(|entity| entity[0].as_str().unwrap()).collect()
    }

    #[test]
    fn timeline_whole_and_partial_copies_are_copy_major() {
        let mut config = timeline_build();
        config["setpoint"]["copies"] = json!(3);
        let options = json!({
            "cold_start": true, "warmup_window_cycles": 0, "build_copies": 3,
            "timeline_recording": {"window_cycle_ticks": 480}
        });
        let copies = json!({"rows": [], "copies": {"later": ["whole", ["machine:1", "chest:1", "drill:1"]]}});
        let output = timeline_run(&config, options, Some(copies)).unwrap();
        assert_eq!(timeline_entity_ids(&output), [
            "machine:1", "chest:1", "inserter:1", "drill:1",
            "machine:100001", "chest:100001", "inserter:100001", "drill:100001",
            "machine:200001", "chest:200001", "drill:200001",
        ]);

        let events = output["timeline_recording"]["events"].as_array().unwrap();
        let mut groups = events.chunk_by(|a, b| a[2] == b[2]);
        let mixed = groups.find(|group| {
            group.iter().any(|event| event[0] == "inserter:1") &&
                group.iter().any(|event| event[0] == "machine:100001")
        }).expect("a tick with both copy 0 inserter and copy 1 machine events");
        let entities = timeline_entity_ids(&output);
        let order = |event: &Value| entities.iter().position(|id| event[0] == *id).unwrap();
        assert!(mixed.windows(2).all(|pair| order(&pair[0]) <= order(&pair[1])), "{mixed:?}");
    }

    #[test]
    fn timeline_single_copy_preserves_kind_order_with_a_large_entity_id() {
        let mut config = timeline_build();
        config["machines"][0]["id"] = json!(100_001);
        config["inserters"][0]["source"]["id"] = json!(100_001);
        config["drills"]["configs"][0]["target"]["id"] = json!(100_001);
        let options = json!({
            "cold_start": true, "warmup_window_cycles": 0,
            "timeline_recording": {"window_cycle_ticks": 480}
        });
        let output = timeline_run(&config, options, None).unwrap();
        assert_eq!(timeline_entity_ids(&output), ["machine:100001", "chest:1", "inserter:1", "drill:1"]);
        let events = output["timeline_recording"]["events"].as_array().unwrap();
        assert!(events.chunk_by(|a, b| a[2] == b[2]).any(|group| {
            group.iter().any(|event| event[0] == "machine:100001") &&
                group.iter().any(|event| event[0] == "inserter:1")
        }), "the copies fixture must exercise same-tick events across kinds");
    }

    #[test]
    fn timeline_uses_the_run_cycle_for_warmup_and_span() {
        let options = json!({
            "cold_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 0,
            "timeline_recording": {"window_cycle_ticks": 120, "settle_window_cycles": 3}
        });
        let output = timeline_run(&timeline_build(), options, None).unwrap();
        let recording = &output["timeline_recording"];
        assert_eq!(output["loops"]["warm_up"], 720);
        assert_eq!(output["loops"]["span"], 240);
        assert_eq!(recording["ticks_before_recording"].as_f64(), Some(720.0));
        assert_eq!(recording["requested_ticks"].as_f64(), Some(240.0));
        assert_eq!(recording["end_tick"].as_f64(), Some(240.0));
    }

    #[test]
    fn recording_continues_a_whole_tick_clock_and_resets_a_fractional_one_unless_requested() {
        // 128 whole ticks versus 12672/23 ticks: ten cycles of the second run 5510 ticks.
        assert!(runs_through(1, false));
        assert!(!runs_through(23, false));
        assert!(runs_through(23, true));
    }

    #[test]
    fn an_end_to_stop_at_may_lie_in_the_repeat_after_the_span_and_no_later() {
        // window cycles of 100 ticks, a span of 8 from tick 50; asked at 2 and at 4
        let ends = |span: f64, repeat| super::go_on_ends(&[2.0, 4.0], 50.0, 100.0, 50.0 + 100.0 * span, repeat);
        assert_eq!(ends(8.0, None), Ok(vec![250.0, 450.0]));
        assert_eq!(ends(8.0, Some(4.0)), Ok(vec![550.0, 750.0]));
        // the later end at the span's last tick, then past it, then both past it
        assert_eq!(ends(8.0, Some(5.0)), Ok(vec![650.0, 850.0]));
        assert_eq!(ends(8.0, Some(6.0)), Ok(vec![750.0, 950.0]));
        assert_eq!(ends(8.0, Some(9.0)), Ok(vec![1050.0, 1250.0]));
        // a run that ends before the later end, its repeat included, is refused
        for repeat in [None, Some(5.0), Some(9.0)] {
            assert!(ends(3.0, repeat).is_err_and(|e| e.contains("must not come after the run's last tick")), "{repeat:?}");
        }
    }

    #[test]
    fn go_on_at_is_refused_with_whole_repeats_judged() {
        let mut config = witness_build();
        config["setpoint"]["copies"] = json!(2);
        let copies = json!({"rows": [], "copies": {"later": ["whole"]}});
        let run = |orbit_judging: bool| timeline_run(&config, json!({"cold_start": true, "align_fill": true, "window_cycle_ticks": 240,
            "simulate_window_cycles": 4, "build_copies": {"later": ["whole"]}, "orbit_judging": orbit_judging,
            "go_on_at": {"window_cycles": [1, 2], "stop_at": null}}), Some(copies.clone()));
        assert_eq!(run(true).unwrap_err(), "go_on_at with orbit_judging (no caller asks both)");
        assert_eq!(run(false).unwrap()["copies_at_ends"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn go_on_at_reads_its_stop_and_refuses_the_corpus_marker() {
        let parse = |t: &str| RunOptions::parse(t).map(|o| o.go_on_at.expect("go_on_at").stop_index());
        assert_eq!(parse(r#"{"go_on_at":{"window_cycles":[2,4],"stop_at":0}}"#), Ok(Ok(Some(0))));
        assert_eq!(parse(r#"{"go_on_at":{"window_cycles":[2,4],"stop_at":null}}"#), Ok(Ok(None)));
        assert!(parse(r#"{"go_on_at":{"window_cycles":[2,4],"stop_at":2}}"#).is_ok_and(|s| s.is_err()));
        assert!(parse(r#"{"go_on_at":{"window_cycles":[2,4],"stop_at":-1}}"#).is_ok_and(|s| s.is_err()));
        // stop_at is required; a function's marker is not read
        assert!(parse(r#"{"go_on_at":{"window_cycles":[2,4]}}"#).is_err());
        assert!(parse(r#"{"go_on_at":{"window_cycles":[2,4],"stop_at":0,"goOn":{"~fn":"function"}}}"#).is_err());
    }
}

/// The World's places of the inserters `keys` that take the target back off its output belts, with the target's; none where
/// there are none
fn output_takers_in(world: &World, labels: &crate::config::Labels, keys: &[String], plan: &crate::planning::plan::Plan) -> Option<(usize, Vec<usize>)> {
    let item = plan.made_item.as_ref().and_then(|item| world.items.iter().position(|i| i == item))?;
    let takers: Vec<usize> = keys.iter().filter_map(|key| labels.inserters.iter().position(|(l, _)| l == key)).collect();
    (!takers.is_empty()).then_some((item, takers))
}

/// `gross` less what `takers` have taken of the target (dropped and held); `gross` itself, with no work, where there are none
fn net_of(gross: f64, world: &World, takers: Option<&(usize, Vec<usize>)>) -> f64 {
    match takers {
        Some((item, takers)) => gross - takers.iter().fold(0.0, |sum, &k| sum + world.inserters[k].taken_of(*item)),
        None => gross,
    }
}
