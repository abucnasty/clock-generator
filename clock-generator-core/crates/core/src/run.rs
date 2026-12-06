//! The run layer around the tick engine (plan/unclocked-run.ts `simulateBuild`): the start rule, the prepare step, the
//! control swaps, and a whole clock run (`clock_run`). Each function names the TypeScript it
//! stands for (paths under clock-generator/src).
#![forbid(unsafe_code)]

use crate::belts::Stock;
use crate::config::{self, Config, Labels, RadiusTable};
use crate::keys;
use crate::numbers::{js_max, js_min};
use crate::plan::{self, InserterClock};
use crate::planning;
use crate::world::{Base, ContainerKind, Control, ControlKind, Drop, Inserter, Item, Leads, Pickup, Target, Transfers, World, FULL_OUTPUT, IDLE};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

type Res<T> = Result<T, String>;

/// `SIMULATION_BUDGET_TICKS` (plan/clock-window-cycle-limit.ts 10)
const SIMULATION_BUDGET_TICKS: f64 = 500_000.0;
/// `DEFAULT_WARMUP_WINDOW_CYCLES` (unclocked-run.ts 1296)
const DEFAULT_WARMUP_WINDOW_CYCLES: f64 = 10.0;
/// `LCM_STABILITY_TOLERANCE` (unclocked-run.ts 100)
const LCM_STABILITY_TOLERANCE: f64 = 1.0;

/// The run options the core reads (`RunOptions`, unclocked-run.ts 504-654), as the corpus records them at the seam. A
/// member not named here is refused by its name.
#[derive(Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunOptions {
    pub cold_start: Option<bool>,
    pub output_block_trace: Option<crate::output_block_trace::Request>,
    pub phase_crossings: Option<crate::phase_crossings::Request>,
    pub record_timetable: Option<bool>,
    pub final_hand_drops: Option<String>,
    pub planning_key_counts: Option<bool>,
    /// Probe the original nonrepeating planning count on the actual warm-up boundaries.
    pub growing_control_key: Option<bool>,
    pub fill_start: Option<bool>,
    /// Installs the config's output belt; `config.rs` refuses a config that states one, so it installs nothing here
    pub output_belt: Option<bool>,
    pub window_cycle_ticks: Option<f64>,
    /// Whether the observers work out the game's states: they read only
    pub factorio_states: Option<bool>,
    /// The plan's swings a cycle are the fraction the machines make (`createMadePlan`'s fractional branch)
    pub fractional_swings: Option<bool>,
    /// In what order the takers of one machine are updated, on both builds of the run (`config::TakerOrder`)
    pub competing_takers_order: Option<Value>,
    /// End the fill on a complete window cycle for a run observed from its cold start.
    pub align_fill: Option<bool>,
    /// Return the tick count and last tick from the drop recorder.
    pub read_tick_span: Option<bool>,
    /// The span is this many window cycles (default 1)
    pub simulate_window_cycles: Option<f64>,
    /// The span is this many ticks, where it is set
    pub observation_ticks: Option<f64>,
    /// Whether the span's transfers are recorded (default true)
    pub record_histories: Option<bool>,
    /// The stock recorder is told after each tick of the span: its series are not kept (not compared), its lane asks are made
    pub machine_stock: Option<bool>,
    /// Which series the stock recorder keeps (`StockDetail`): "hands" makes no lane ask
    pub stock_detail: Option<String>,
    /// The fuel each burner machine held over the span (`FuelLevelRecorder`, fuel.rs): recorded where the member
    /// `fuel_levels` is asked too; it only reads, so the run is the same without it
    pub fuel_levels: Option<bool>,
    /// The span stops at a repeated state at a bin boundary (`provenRepeatBin`), with more than one window cycle
    pub detect_repeat: Option<bool>,
    /// A clock of a p/q-tick window cycle runs through the steps of the run too (`runThroughTicks`)
    pub counter_runs_through: Option<bool>,
    /// The lanes' start phases by inserter id (`MovingPickupPhases`), the codec's `{"~map": [[id, [phase, ...]], ...]}`,
    /// seeded on both builds of the run (`config::seed_moving_phases`)
    pub moving_pickup_phases: Option<Value>,
    /// The loss trials after the run (`disturbanceTrialOf`, loss.rs), as the codec gave them: read by `TrialOptions::parse`
    pub disturbance_trial: Option<Value>,
    /// The later copies of a run of the copies (`{"later": [...]}`): the run is made only with its copies record
    /// (`RunInput.copies`), whose later copies these are
    pub build_copies: Option<Value>,
    /// The lanes a run of the copies shares: a live member, rebuilt from the copies record's rows (`RunInput.copies`)
    pub shared_lanes: Option<Value>,
    /// The verified period of the clock under trial as a ratio (`RunOptions.exact_window_cycle`): the run's
    /// `duration.exact_ticks`
    pub exact_window_cycle: Option<Ratio>,
    /// Where a run of the copies is asked whether to go on (`RunOptions.go_on_at`), with the answers as data: the run
    /// returns what the copies made at each end asked (`RunOutcome.copies_at_ends`)
    pub go_on_at: Option<GoOnAt>,
    /// Where a belt-fed inserter's pickup after a wait at its machine's output block is recorded from
    /// (`RunOptions.pickup_start`, unclocked-run.ts 3265-3375): "take" (the default) keeps the counters' leads, "entry"
    /// makes none, on both builds
    pub pickup_start: Option<String>,
    /// Hold the output inserters whose hand is filled late to their planned hand alone, and count the output over the
    /// warm-up's repeat (`RunOptions.fill_late_output_hands`): only `true`
    /// is asked. Refused by name: a chest-fed input on its latch alone, the count over a proven repeat, a run that is
    /// not a planning run
    pub fill_late_output_hands: Option<bool>,
    /// The output machines keep their main product at the start (`RunOptions.keep_output_buffers`, `setUpTheStart`,
    /// unclocked-run.ts 1102-1120): read in a planning run only; a cold run that asks it is refused by name (no run does)
    pub keep_output_buffers: Option<bool>,
    /// The warm-up's window cycles before the budget's bound (`runWindowCyclesOf`, unclocked-run.ts 1377-1379; default
    /// 10): a whole number, 0 (no warm-up: the span starts where the controls start) or more; any other refused by name
    pub warmup_window_cycles: Option<f64>,
    /// In what order the clock's window deciders were built ("built" or "reversed", `DeciderOrder`): the run's config
    /// already holds it (`buildAsBuiltConfig` writes each decider's `decider_build_order`); the run reads it no further
    pub decider_order: Option<String>,
    /// What machines hold when the clock starts (`RunOptions.start_stock`, `setUpTheStart`): by machine id, its `items`, and
    /// its `crafting_progress` and `bonus_progress` where given; every hand is then emptied. Read in a planning run only
    pub start_stock: Option<Value>,
    /// What hands hold when the run starts (`RunOptions.start_hands`): by inserter id, `item_name` and `quantity`
    pub start_hands: Option<Value>,
    /// What containers hold when the run starts (`RunOptions.start_containers`): by container id and item
    pub start_containers: Option<Value>,
    /// A timeline of the span (`TimelineRecordingOptions`, timeline.rs `Options`): its window cycle where the run states
    /// none, a warm-up of its settle window cycles where more, or of its settle ticks; recorded where the member
    /// `timeline_recording` is asked too
    pub timeline_recording: Option<Value>,
}

impl RunOptions {
    /// The timeline option read (timeline.rs `Options::parse`), or none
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

/// `go_on_at` on the wire: the window cycles at whose ends the run is asked (`window_cycles`, as TypeScript's), and
/// `stop_at`, required: the index of the end whose answer is false (every earlier answer true), or null (every answer
/// true)
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct GoOnAt {
    pub window_cycles: Vec<f64>,
    pub stop_at: Value,
}

impl GoOnAt {
    /// The index of the end where the run stops, or None where it goes on at every end
    pub fn stop_index(&self) -> Res<Option<usize>> {
        match &self.stop_at {
            Value::Null => Ok(None),
            Value::Number(n) => match n.as_u64().map(|k| k as usize) {
                Some(k) if k < self.window_cycles.len() => Ok(Some(k)),
                _ => Err(format!("go_on_at.stop_at {n}: not an index of the window cycles asked at")),
            },
            other => Err(format!("go_on_at.stop_at {other}: not an index or null")),
        }
    }
}

/// A ratio on the wire (`Ratio`, entities/traits/ratio.ts): numerator over denominator
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Ratio {
    pub numerator: f64,
    pub denominator: f64,
}

impl RunOptions {
    pub fn taker_order(&self) -> Res<config::TakerOrder> {
        config::TakerOrder::of(self.competing_takers_order.as_ref())
    }

    /// The lanes' start phases, in the Map's order
    pub fn pickup_phases(&self) -> Res<Vec<(String, Vec<f64>)>> {
        let Some(v) = &self.moving_pickup_phases else { return Ok(vec![]) };
        let bad = || format!("moving_pickup_phases {v}: not a Map of inserter ids to lists of numbers");
        let entries = v.get("~map").and_then(Value::as_array).ok_or_else(bad)?;
        entries
            .iter()
            .map(|e| {
                let id = e.get(0).and_then(Value::as_str).ok_or_else(bad)?;
                let phases = e.get(1).and_then(Value::as_array).ok_or_else(bad)?.iter().map(|p| p.as_f64().ok_or_else(bad)).collect::<Res<Vec<f64>>>()?;
                Ok((id.to_string(), phases))
            })
            .collect()
    }

    /// The World of a build of the run: in its taker order, its lanes at their start phases (`recordedBuildOf` 938-939).
    /// `planner`: a controlled build's AUTO inserters' controls (`config::world_of_in`)
    pub fn world_of(&self, build: &config::Build, data: &Value, radius: &RadiusTable, controlled: bool, planner: &[(String, Control)]) -> Res<(World, config::Labels)> {
        let exact = self.exact_window_cycle.map(|r| crate::fraction::Fraction::of(r.numerator, r.denominator)).transpose()?;
        let (mut world, labels) = config::world_on_period(build, data, radius, controlled, self.taker_order()?, planner, exact)?;
        config::seed_moving_phases(&mut world, &labels, &self.pickup_phases()?)?;
        Ok((world, labels))
    }
}

impl RunOptions {
    /// The options' codec text: the undefined marker is an absent member, any other marker is refused
    pub fn parse(text: &str) -> Res<RunOptions> {
        let mut value: Value = serde_json::from_str(text).map_err(|e| format!("options text: {e}"))?;
        if let Value::Object(members) = &mut value {
            members.retain(|_, v| !(v.as_object().is_some_and(|o| o.len() == 1 && o.get("~") == Some(&Value::String("u".into())))));
        }
        // Archived corpus requests used the presence of a reader as their fill alignment flag.
        // Convert those recorded inputs to the two data options at the wire boundary.
        if let Value::Object(members) = &mut value {
            if let Some(reader) = members.remove("on_context").filter(|v| !v.is_null()) {
                members.insert("align_fill".into(), Value::Bool(true));
                if reader.get("read_tick_span").and_then(Value::as_bool) == Some(true) {
                    members.insert("read_tick_span".into(), Value::Bool(true));
                }
            }
        }
        // the refusal names the member; serde's list of the members read is left out of it
        serde_json::from_value(value).map_err(|e| format!("run option: {}", e.to_string().split(", expected").next().unwrap_or_default()))
    }
}

/// What a clock run is made from
pub struct RunInput<'a> {
    pub config: &'a Config,
    pub options: &'a RunOptions,
    pub data: &'a Value,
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

/// The planned build prepared and planned: the prepare step's ticks and the plan. A function of the config without its
/// controls (`world_of` makes the planned build without them; each world has one plan) and of the run options the
/// planned build reads (`fractional_swings`, `competing_takers_order`), so one a world and those options.
pub struct Prepared {
    /// None for a target that counts an item destroyed: its planned build is not prepared (unclocked-run.ts 787-791)
    pub ticks: Option<u64>,
    /// The ticks of the plan's second prepare on dead-end lanes, where it made one
    pub backpressure_ticks: Option<u64>,
    pub plan: plan::Plan,
    /// The prepared planned build itself, with the counters it was made with (a planning run goes on from it)
    pub planned: Option<(World, config::Labels)>,
}

/// A planning history without warm-up begins with the game states last observed during preparation.
pub fn tracks_prepare_states(options: &RunOptions, members: &Members) -> bool {
    members.transitions && options.cold_start != Some(true) && options.factorio_states != Some(false)
        && (options.warmup_window_cycles == Some(0.0)
            || options.timeline_recording.as_ref().and_then(|timeline| timeline.get("settle_ticks")).and_then(Value::as_f64) == Some(0.0))
}

/// The planned build prepared (`prepareBuild`) and planned, `tell` told where the prepare step starts and ends
fn prepared_with(build: &config::Build, input: &RunInput, tell: &mut dyn FnMut(&str, &World)) -> Res<Prepared> {
    let (setpoint, overrides) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
    if setpoint.destroyed {
        // planned by arithmetic, with no crafts counted: the planned build is made with its counters (recordedBuildOf) and
        // not prepared (unclocked-run.ts 832-836); a planning run goes on from it as it was made
        let (mut planned, labels) = input.options.world_of(build, input.data, input.radius, false, &[])?;
        planned.leads = if input.options.pickup_leads()? { Some(Leads::of(&planned)) } else { None };
        planned.transfers = Some(Transfers::of(&planned));
        let plan = plan::destroyed_plan_of(&build.plan_build(), &setpoint, &overrides)?;
        return Ok(Prepared { ticks: None, backpressure_ticks: None, plan, planned: Some((planned, labels)) });
    }
    let (mut planned, labels) = input.options.world_of(build, input.data, input.radius, false, &[])?;
    // the counters of the recorded build (recordedBuildOf), on before the prepare: a planning run goes on from this build
    planned.leads = if input.options.pickup_leads()? { Some(Leads::of(&planned)) } else { None };
    planned.transfers = Some(Transfers::of(&planned));
    if tracks_prepare_states(input.options, &input.members) {
        planned.states = Some(crate::states::States::of(planned.inserters.len(), planned.machines.len(), planned.drills.len(), true));
    }
    prepare_controls(&mut planned)?;
    tell("prepare_start", &planned);
    let ticks = prepare_ticks(&mut planned, |_| {})?;
    tell("prepare_end", &planned);
    let crafts: Vec<i64> = planned.machines.iter().map(|m| m.craft_count).collect();
    let fractional_swings = input.options.fractional_swings == Some(true);
    let mut backpressure_ticks = None;
    let mut backpressure = || {
        let (ticks, crafts) = backpressure_prepare(input.config, input.data, input.radius, &mut *tell)?;
        backpressure_ticks = Some(ticks);
        Ok(crafts)
    };
    let plan = plan::plan_of(&build.plan_build(), &setpoint, &overrides, &crafts, fractional_swings, &mut backpressure)?;
    Ok(Prepared { ticks: Some(ticks), backpressure_ticks, plan, planned: Some((planned, labels)) })
}

/// `craftsWithBackpressure` (unclocked-run.ts 3024-3032): the config with every lane a dead end
/// (`withEveryLaneEnd`), its build from the config alone (`SimulationContext.fromConfig`, no run option) prepared; the
/// crafts of each machine
pub fn crafts_with_backpressure(config: &Config, data: &Value, radius: &RadiusTable) -> Res<Vec<i64>> {
    Ok(backpressure_prepare(config, data, radius, &mut |_, _| {})?.1)
}

/// The second prepare of `craftsWithBackpressure`: its ticks and the crafts, `tell` told where it starts and ends
fn backpressure_prepare(config: &Config, data: &Value, radius: &RadiusTable, tell: &mut dyn FnMut(&str, &World)) -> Res<(u64, Vec<i64>)> {
    let build = config::build_of_with_every_lane_dead_end(config, data)?;
    let (mut world, _) = config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
    prepare_controls(&mut world)?;
    tell("prepare_start", &world);
    let ticks = prepare_ticks(&mut world, |_| {})?;
    tell("prepare_end", &world);
    Ok((ticks, world.machines.iter().map(|m| m.craft_count).collect()))
}

/// The prepare step alone on the build of the config (`SimulationContext.fromConfig`, no run option, then
/// `PrepareStep.execute`): what `validateConfig` (validate-config.ts) and, with every lane a dead end
/// (`withEveryLaneEnd(config, "dead_end")`), `craftsWithBackpressure` (unclocked-run.ts) read of it: the ticks it ran and
/// each machine's crafts, by machine id in the World's order (the registry's)
pub fn prepare_only(config: &Config, data: &Value, radius: &RadiusTable, every_lane_dead_end: bool) -> Res<(u64, Vec<(String, i64)>)> {
    let build = if every_lane_dead_end { config::build_of_with_every_lane_dead_end(config, data)? } else { config::build_of(config, data)? };
    let (mut world, labels) = config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
    prepare_controls(&mut world)?;
    let ticks = prepare_ticks(&mut world, |_| {})?;
    Ok((ticks, labels.machines.iter().cloned().zip(world.machines.iter().map(|m| m.craft_count)).collect()))
}

/// The planned build's preparation of a run's config, to be kept for every run of the same world
pub fn prepared(input: &RunInput) -> Res<Prepared> {
    prepared_with(&config::build_for_run(input.config, input.data)?, input, &mut |_, _| {})
}

#[derive(Debug, Clone, PartialEq)]
pub enum BackpressureFill {
    Repeat { ticks: u64, period: u64, phase_ticks: u64 },
    Cap { ticks: u64, changing: Vec<String> },
}

impl BackpressureFill {
    fn ticks(&self) -> u64 {
        match self {
            Self::Repeat { ticks, .. } | Self::Cap { ticks, .. } => *ticks,
        }
    }
}

/// What a run that asked for the fill did (`FillReport`, backpressure-fill-step.ts 159-168)
#[derive(Debug, Clone, PartialEq)]
pub struct FillReport {
    pub window_cycle_ticks: f64,
    /// The inserters a clock holds off
    pub held_off: usize,
    /// The fill (its ticks, the period of the repeat, the ticks to the lane phase), or none: the cold start kept
    pub fill: Option<BackpressureFill>,
    /// Why the cold start was kept where there is no fill: "nothing_clocked", or "fractional_window_cycle" for a run
    /// with a reader on a window cycle that is not whole
    pub kept_cold: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FullOutputStock {
    pub chest: String,
    pub item: String,
    pub held: f64,
    pub inserters: Vec<String>,
}

/// `SimulationStabilityCheck` as the run gives it
#[derive(Debug, Clone, PartialEq)]
pub struct Stability {
    pub holds: bool,
    pub actual_output_items: f64,
    pub expected_output_items: f64,
    pub used_lcm: f64,
    pub repeat_window_cycles: Option<f64>,
    pub repeat_output_items: Option<f64>,
    /// The export belts that received less than their consumers take (`export_shortfalls`; absent when empty)
    pub export_shortfalls: Vec<crate::export::Shortfall>,
    pub full_output_stocks: Vec<FullOutputStock>,
}

/// The repeat that ended a span early (`StateRepeat`)
#[derive(Debug, Clone, PartialEq)]
pub struct StateRepeat {
    pub bin_ticks: f64,
    pub window_cycles_per_bin: f64,
    pub from_bin: f64,
    pub cycle_bins: f64,
}

/// The twelve result fields of a run (the run corpus's fields and `output_dropped_at_first_tick`)
#[derive(Debug, Clone, PartialEq)]
pub struct Fields {
    /// What the loss trials found, where the run asked for them
    pub disturbance_trial: Option<crate::loss::Outcome>,
    pub stability_check: Stability,
    pub state_repeat: Option<StateRepeat>,
    /// With `machine_stock`: what the output inserters dropped in the span's first tick
    pub output_dropped_at_first_tick: Option<f64>,
    pub ticks_simulated: f64,
    pub recorded_ticks: f64,
    pub clock_tick_at_start: f64,
    pub every_clock_runs_through: bool,
    pub total_expected_output: f64,
    pub used_terminal_swing_count: f64,
    pub pickups_from_the_take: f64,
    pub inserter_clocks: Vec<InserterClock>,
}

/// The ticks each loop of the run ran, in the order the ledger counts them (a fill counts as a prepare loop)
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Loops {
    pub prepare: Option<u64>,
    /// The plan's second prepare, on every lane a dead end (`craftsWithBackpressure`), where the plan asked for it
    pub backpressure_prepare: Option<u64>,
    pub fill: Option<u64>,
    pub warm_up: u64,
    pub span: u64,
    pub extra_span: Option<u64>,
    /// The loss trials (`beginTickLoop("loss_trials")`), where the run asked for them
    pub loss: Option<u64>,
}

impl Loops {
    pub fn ticks(&self) -> u64 {
        self.prepare.unwrap_or(0)
            + self.backpressure_prepare.unwrap_or(0)
            + self.fill.unwrap_or(0)
            + self.warm_up
            + self.span
            + self.extra_span.unwrap_or(0)
            + self.loss.unwrap_or(0)
    }
    pub fn count(&self) -> u64 {
        self.prepare.is_some() as u64
            + self.backpressure_prepare.is_some() as u64
            + self.fill.is_some() as u64
            + 2
            + self.extra_span.is_some() as u64
            + self.loss.is_some() as u64
    }
}

pub struct RunOutcome {
    pub fields: Fields,
    pub loops: Loops,
    /// What `disturbanceTrialOf` gave the loss trials, where the run asked for them
    pub loss_args: Option<crate::loss::Args>,
    /// The fill's report, in a run that asked for the fill
    pub fill: Option<FillReport>,
    /// The sums after every tick of the loss trials, where the input asked for them
    pub loss_series: Option<Vec<crate::loss::TickSums>>,
    /// The span's transfers as the trackers recorded them, where `Members::transfers` asked for them
    pub transfers: Option<TransferHistory>,
    /// `final_history`, where `Members::final_history` asked for it; an `Err` names what the core does not port
    pub final_history: Option<Res<crate::history::FinalHistory>>,
    /// `state_transition_history` sealed, where `Members::transitions` asked for it; an `Err` names what is not ported
    pub transitions: Option<Res<crate::states::Sealed>>,
    /// `machine_stock`, where `Members::stock` asked for it and the run records one; an `Err` names what is not ported
    pub stock: Option<Res<crate::stock::Stock>>,
    /// `fuel_levels`, where `Members::fuel_levels` and the option asked for it (fuel.rs)
    pub fuel_levels: Option<Vec<crate::fuel::Series>>,
    /// `timeline_recording`'s values, where `Members::timeline_recording` and the option asked for it (timeline.rs
    /// `Timeline::value`)
    pub timeline_recording: Option<Value>,
    /// The warm-up's shadow, where `Members::shadow` asked for it (its row by `Shadow::row`)
    pub shadow: Option<crate::shadow::Shadow>,
    /// The plan's transfers and lcm values, where `Members::transfer_plan` asked for them
    pub transfer_plan: Option<TransferPlan>,
    /// What `copyLaneTakes` gives, in its shape, where `Members::copies` asked for it
    pub copies: Option<serde_json::Value>,
    /// The output cycle plan as a caller reads it (plan_member.rs), where `Members::output_cycle_plan` asked for it
    pub output_cycle_plan: Option<Res<crate::plan_member::OutputCyclePlanRead>>,
    /// The plan's side marks and each entity's counts (plan_member.rs `PlanMarks`), where `Members::plan_marks` asked
    pub plan_marks: Option<crate::plan_member::PlanMarks>,
    /// What `runAlone`'s recorders give, in the member's shape (drops_record.rs), where `Members::drops` asked for it
    pub drops: Option<serde_json::Value>,
    pub output_block_rows: Option<Vec<Vec<[f64; 2]>>>,
    pub reader_ticks: Option<(u64, i64)>,
    pub final_hand_drops: Option<f64>,
    pub planning_key_counts: Option<Value>,
    pub growing_control_key: Option<u64>,
    pub timetable: Option<Vec<crate::timetable::Record>>,
    /// What the copies made at each end the run was asked at, where the request has `go_on_at`: `{count, made,
    /// last_tick}` an end, in order, the end it stopped at included
    pub copies_at_ends: Option<Vec<serde_json::Value>>,
    /// The span's Activations, where `Members::wake_activations` asked for them: `[tick, inserter id, cause]` each in the
    /// order made, `tick` the span's tick it was made in from 0 (the index the stock records that tick at)
    pub wake_activations: Option<Vec<Value>>,
}

/// The members of a run's result a caller asks for beyond the fields (the generator's callers read them; each is filled
/// only when asked)
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Members {
    /// The transfer history as recorded (`InventoryTransferHistory` before `finalHistoryOf`)
    pub transfers: bool,
    /// `final_history`: the recorded transfers as `finalHistoryOf` gives them (history.rs)
    pub final_history: bool,
    /// `state_transition_history`: the state transitions, sealed (states.rs)
    pub transitions: bool,
    /// `machine_stock`: the stock recording of a run that makes one (stock.rs)
    pub stock: bool,
    /// The stock as run lists (answer_text.rs `StockRunsView`) in place of the old form; read only with `stock`
    pub stock_runs: bool,
    /// The stock in its periodic form (`codec::stock_as_periods`) in place of the old one; read only with `stock`; not
    /// with `stock_runs`
    pub stock_periods: bool,
    /// `fuel_levels`: each burner machine's fuel over the span (fuel.rs), in a run with the option `fuel_levels`
    pub fuel_levels: bool,
    /// `timeline_recording`: each entity's signals and events over the span (timeline.rs), in a run with the option
    /// `timeline_recording`
    pub timeline_recording: bool,
    /// The shadow of the warm-up and its ledger row (shadow.rs)
    pub shadow: bool,
    /// `recipe_lcm`, `computed_lcm` and `serializable_transfer_plan` of the run's plan
    pub transfer_plan: bool,
    /// What the lanes verdict reads of a run of the copies (`copyLaneTakes`; copies_record.rs)
    pub copies: bool,
    /// The output cycle plan's numbers, the output inserters and machines, the target, the window cycle (plan_member.rs)
    pub output_cycle_plan: bool,
    /// `fractionalStartOf`, `plannedTerminalSwingCount`, `plannedWithFractionalSwings` and each entity's total and
    /// needed counts (plan_member.rs `PlanMarks`)
    pub plan_marks: bool,
    /// What the lane check's run of one copy alone reads: a drop recorder on every inserter and its hands by item
    /// (`runAlone`'s `recordInserters`; drops_record.rs)
    pub drops: bool,
    /// `wake_activations`: the span's update list observed, each Activation it made with its cause (scheduling.rs
    /// `Event`); observing changes no state, so the run is the same without it
    pub wake_activations: bool,
}

/// What the run's plan holds of its transfers (`SerializableTransferPlan`, with the lcm the run used)
#[derive(Debug, Clone)]
pub struct TransferPlan {
    pub recipe_lcm: f64,
    pub computed_lcm: f64,
    /// Per inserter or drill in the plan's order: its id, its items with the numerator and denominator of their
    /// transfers a cycle, its stack size
    pub entities: Vec<(String, Vec<(String, f64, f64)>, f64)>,
    /// `crafting_shares` (`plannedCraftingShares`): by machine id, sorted by id; an `Err` names what is not ported
    pub crafting_shares: Res<Vec<(String, f64)>>,
    /// `late_output_hands` (`EnableControlFactory.late_output_hands`): the ids, sorted
    pub late_output_hands: Vec<String>,
    /// `late_output_hands_check` (`lateOutputHandsCheckOf`), only in a run with `fill_late_output_hands`
    pub late_output_hands_check: Option<LateOutputHandsCheck>,
}

/// `LateOutputHandsCheck`: what a planning run with its late output hands filled moved over the repeat its warm-up proved
#[derive(Debug, Clone, PartialEq)]
pub struct LateOutputHandsCheck {
    /// The window cycles the warm-up's state repeats over; none where it proved no repeat
    pub repeat_window_cycles: Option<f64>,
    /// What the output inserters dropped over those window cycles; none where they were not counted
    pub output_items: Option<f64>,
    /// What they are planned to drop over them; none where they were not counted
    pub expected_items: Option<f64>,
    pub holds: bool,
}

/// `lateOutputHandsCheckOf` (unclocked-run.ts 1834-1859): where the warm-up's state repeats every p window cycles, what
/// the output inserters dropped over the p window cycles that end with the recorded one (from the warm-up's window-cycle
/// start `at_cycle_starts[first]` to `dropped_at_recorded_end`) against the expected output a window cycle times p.
/// Nothing counted (`holds` false) where no repeat was proved, where the repeat or the warm-up is not a whole number of
/// window cycles, where the repeat reaches the tick budget or where its first window cycle was not read.
fn late_output_hands_check_of(w: f64, repeat_ticks: Option<i64>, warm_up_ran: u64, at_cycle_starts: &[f64], dropped_at_recorded_end: f64, expected_a_cycle: f64) -> LateOutputHandsCheck {
    let window_cycles = repeat_ticks.map(|r| r as f64 / w);
    let warm_up_window_cycles = warm_up_ran as f64 / w;
    let integer = |x: f64| x.is_finite() && x.fract() == 0.0;
    if let Some(p) = window_cycles {
        let first = warm_up_window_cycles - (p - 1.0);
        if integer(p) && integer(warm_up_window_cycles) && w * p < SIMULATION_BUDGET_TICKS && first >= 0.0 && first < at_cycle_starts.len() as f64 {
            let expected_items = expected_a_cycle * p;
            let output_items = dropped_at_recorded_end - at_cycle_starts[first as usize];
            let holds = (output_items - expected_items).abs() <= LCM_STABILITY_TOLERANCE * p;
            return LateOutputHandsCheck { repeat_window_cycles: Some(p), output_items: Some(output_items), expected_items: Some(expected_items), holds };
        }
    }
    LateOutputHandsCheck { repeat_window_cycles: window_cycles, output_items: None, expected_items: None, holds: false }
}

impl TransferPlan {
    pub fn of(plan: &crate::plan::Plan, crafting_shares: Res<Vec<(String, f64)>>, mut late_output_hands: Vec<String>) -> TransferPlan {
        late_output_hands.sort();
        TransferPlan {
            crafting_shares: crafting_shares.map(|mut s| {
                s.sort_by(|a, b| a.0.cmp(&b.0));
                s
            }),
            late_output_hands,
            late_output_hands_check: None,
            recipe_lcm: plan.recipe_lcm,
            computed_lcm: plan.computed_lcm,
            entities: plan
                .transfers
                .iter()
                .map(|t| (t.entity.clone(), t.items.iter().map(|(i, f)| (i.clone(), f.numerator(), f.denominator())).collect(), t.stack))
                .collect(),
        }
    }
}

/// The transfer history of the span as recorded, before `finalHistoryOf`: its `ticks_before_run`, and each inserter or
/// drill that recorded a transfer (its id) in the order of its first record, with its transfers in the order recorded
#[derive(Debug, Clone)]
pub struct TransferHistory {
    pub ticks_before_run: i64,
    /// The World's item names, by `Item`
    pub items: Vec<String>,
    pub entities: Vec<(String, Vec<crate::world::TransferRecord>)>,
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
/// where the reset starts it (`latencies`, by inserter: config.rs builds `dark_until` at the latency) and not at all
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

/// The controls a run installed, in `useControls`' order: every inserter, then every drill
fn installed(world: &World) -> impl Iterator<Item = &Control> {
    world.inserters.iter().map(|a| &a.control).chain(world.drills.iter().map(|d| &d.control))
}

/// `wholeTicksOf` (warm-up-repeat.ts 37-42): the whole ticks a window cycle repeats in, itself or the p of its p/q
fn whole_ticks_of(window_cycle_ticks: f64, exact: Option<crate::fraction::Fraction>) -> Option<i64> {
    if window_cycle_ticks.fract() == 0.0 {
        return (window_cycle_ticks > 0.0).then_some(window_cycle_ticks as i64);
    }
    subtick_period(window_cycle_ticks, exact).map(|(p, _)| p)
}

fn subtick_period(w: f64, exact: Option<crate::fraction::Fraction>) -> Option<(i64, i64)> {
    match exact {
        Some(period) => config::exact_subtick_clock(period),
        None => config::subtick_clock_for_window_cycle(w),
    }
}

/// `warmUpRepeatOf` (warm-up-repeat.ts 53-95) over the run's controls: the bin and the ticks keyed from, where armed. A
/// clock's whole-tick repeat is its p (its `window_cycle_ticks`, scale 1 or q).
fn warm_up_bin<'a>(controls: impl Iterator<Item = &'a Control>, whole_period: Option<i64>, warm_up_ticks: f64) -> Res<Option<(i64, i64)>> {
    fn gcd(a: i64, b: i64) -> i64 {
        if b == 0 { a } else { gcd(b, a % b) }
    }
    let Some(mut bin) = whole_period else { return Ok(None) };
    let mut keyed_from = 0;
    for control in controls {
        match &control.kind {
            ControlKind::Always | ControlKind::Never => {}
            ControlKind::FloatClock(_) => return Ok(None),
            ControlKind::Clock { window_cycle_ticks: w, dark_until, .. } => {
                // TypeScript merges in doubles: a product past i64 is past the warm-up too
                bin = match (bin / gcd(bin, *w)).checked_mul(*w) {
                    Some(b) => b,
                    None => return Ok(None),
                };
                if bin as f64 > warm_up_ticks {
                    return Ok(None);
                }
                // the latency the clock's start leaves dark (the reset that starts it sets `dark_until` to it)
                keyed_from = keyed_from.max(*dark_until);
            }
            ControlKind::Latch { .. } => return Err("a latch among a run's controls".into()),
            ControlKind::Planned(nodes) => {
                let (mut clocks, mut periods) = (Vec::new(), Vec::new());
                planning::repeats_of(nodes, 0, &mut clocks, &mut periods);
                for whole in clocks {
                    let Some(w) = whole else { return Ok(None) };
                    bin = match (bin / gcd(bin, w)).checked_mul(w) {
                        Some(b) => b,
                        None => return Ok(None),
                    };
                    if bin as f64 > warm_up_ticks {
                        return Ok(None);
                    }
                }
                for period in periods {
                    // a span of a fraction of a tick is worked out in floats: not armed ("inexact clock")
                    if period.fract() != 0.0 || period <= 0.0 {
                        return Ok(None);
                    }
                    let p = period as i64;
                    bin = match (bin / gcd(bin, p)).checked_mul(p) {
                        Some(b) => b,
                        None => return Ok(None),
                    };
                    if bin as f64 > warm_up_ticks {
                        return Ok(None);
                    }
                }
            }
        }
    }
    Ok(if bin as f64 > warm_up_ticks { None } else { Some((bin, keyed_from)) })
}

#[derive(Default)]
struct WarmupBoundaries {
    seen: HashMap<Vec<u64>, i64>,
    repeat: Option<i64>,
    stop_at: Option<i64>,
}

impl WarmupBoundaries {
    fn should_key(&self, ticks: i64, bin: Option<(i64, i64)>) -> bool {
        self.stop_at.is_none() && bin.is_some_and(|(period, first)| ticks >= first && ticks % period == 0)
    }

    fn observe(&mut self, ticks: i64, full: i64, key: &mut Vec<u64>) {
        if let Some(earlier) = self.seen.get(key) {
            let repeat = ticks - earlier;
            self.repeat = Some(repeat);
            self.stop_at = Some(ticks + (full - ticks) % repeat);
        } else {
            self.seen.insert(std::mem::take(key), ticks);
        }
    }
}

/// `ticksUntil` (warmup-step.ts 86-91): the whole ticks from a whole start tick to the first tick at or past `end`
fn ticks_until(start: f64, end: f64) -> i64 {
    let mut ticks = 0f64.max((end - start).ceil());
    while ticks > 0.0 && start + ticks - 1.0 >= end {
        ticks -= 1.0;
    }
    while start + ticks < end {
        ticks += 1.0;
    }
    ticks as i64
}

/// Final output containers with no taker and no room for the item carried into them.
fn full_output_chests(world: &World, outputs: &[usize], labels: &Labels) -> Vec<FullOutputStock> {
    let mut rows: Vec<FullOutputStock> = Vec::new();
    for &k in outputs {
        let hand = &world.inserters[k];
        let Drop::Container { container } = hand.drop else { continue };
        let chest = &world.containers[container];
        if matches!(chest.kind, ContainerKind::Constant)
            || world.inserters.iter().any(|other| matches!(other.pickup, Pickup::Container { container: index, .. } if index == container))
        {
            continue;
        }
        let item = if !hand.items.is_empty() {
            hand.items.iter().copied().find(|&item| chest.is_full_for(item))
        } else if let Pickup::Machine { machine, .. } = hand.pickup {
            world.machines[machine].results.iter().map(|&(item, _)| item).find(|&item| chest.is_full_for(item))
        } else {
            None
        };
        let Some(item) = item else { continue };
        let chest_key = &labels.containers[container].0;
        let given_item = &world.items[item];
        let hand_key = &labels.inserters[k].0;
        if let Some(row) = rows.iter_mut().find(|row| row.chest == *chest_key && row.item == *given_item) {
            row.inserters.push(hand_key.clone());
        } else {
            rows.push(FullOutputStock { chest: chest_key.clone(), item: given_item.clone(), held: chest.current_quantity(item), inserters: vec![hand_key.clone()] });
        }
    }
    rows
}

/// `BACKPRESSURE_FILL_MAX_TICKS` (backpressure-fill-step.ts 30)
const FILL_MAX_TICKS: u64 = 100_000;

fn gcd(a: i64, b: i64) -> i64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// Whether an inserter of the config has no configured control: its override AUTO or none (`hasOverride` false)
fn on_the_planner(c: &config::InserterConfig) -> bool {
    c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_none_or(|e| e.mode == "AUTO")
}

/// The planner factory's control (`EnableControlFactory.createForEntityId`, inserter-enable-control-factory.ts 146-213) of
/// each inserter of a cold run with no configured control, by id, in `createForEntityId`'s order: an output inserter of
/// the plan is refused by name (its tree in a cold run is not ported; no run); one with a run clock is on
/// `unplannedInserterClocked`; a fuel-only one with none (always in TypeScript, reached by no request) and any other are
/// refused by name. The branches before
/// (results that come too rarely, a target that counts an item destroyed) are refused before the run
/// (`refused_before_the_run`).
fn cold_planner_controls(build: &config::Build, b: &plan::PlanBuild, plan: &plan::Plan, clocks: &[plan::InserterClock]) -> Res<Vec<(String, Control)>> {
    let mut out = Vec::new();
    for id in build.planner_inserter_ids() {
        if plan.all_output_inserters.contains(&id) {
            return Err(format!("{id}: a planner's control of an output inserter in a cold run (not ported)"));
        }
        if let Some(c) = clocks.iter().find(|c| c.inserter == id) {
            let control = planning::unplanned_clock(c)?;
            out.push((id, control));
            continue;
        }
        let pa = b.inserters.iter().find(|p| p.key == id).ok_or(format!("{id}: not an inserter of the plan's build"))?;
        // a fuel-only inserter with no clock is always in TypeScript; none on the planner's control lacks one (only the
        // config's ALWAYS has none, and that one is configured), so it is refused by name
        if plan::fuel_only(b, pa) {
            return Err(format!("{id}: a fuel-only inserter with no clock of its own on the planner's control (always in TypeScript; no run reaches it)"));
        }
        return Err(format!("{id}: a planner's control in a cold run (not ported)"));
    }
    Ok(out)
}

/// `heldOffByTheClock` (unclocked-run.ts 1060-1073), by the World's inserter: the inserters of a loop of machines
/// (`loopInserters`), and an inserter of the config on a CLOCKED override but one on a clock of its own (`own_clock`, of
/// `unplannedInserterClocks` with no crafting shares: `own`, its ids).
/// In a run of the copies (`all`: the config with its later copies) the loop inserters are those of every copy, and an
/// inserter is held off where the set holds its twin (`twinOf`, BackpressureFillStep 113-116). Returns the flags by the
/// World's inserter and the set's size (the report's `held_off`).
fn held_off(config: &Config, all: &Config, labels: &config::Labels, own: &[String]) -> (Vec<bool>, usize) {
    let id_of = |k: usize, c: &config::InserterConfig| format!("inserter:{}", c.id.unwrap_or(k as u64 + 1));
    let mut held: Vec<String> = config
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_some_and(|e| e.mode == "CLOCKED"))
        .map(|(k, c)| id_of(k, c))
        .filter(|id| !own.contains(id))
        .collect();
    // loopInserters (over the registry: every copy's): between two machines, its sink reaching its source by inserters
    // from machine to machine
    let between: Vec<(usize, u64, u64)> = all
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.source.kind == "machine" && c.sink.kind == "machine")
        .map(|(k, c)| (k, c.source.id, c.sink.id))
        .collect();
    let reaches = |from: u64, to: u64| -> bool {
        let (mut seen, mut queue) = (Vec::new(), vec![from]);
        while let Some(current) = queue.pop() {
            if current == to {
                return true;
            }
            if seen.contains(&current) {
                continue;
            }
            seen.push(current);
            queue.extend(between.iter().filter(|(_, s, _)| *s == current).map(|(_, _, t)| *t));
        }
        false
    };
    for &(k, source, sink) in &between {
        let id = id_of(k, &all.inserters[k]);
        if reaches(sink, source) && !held.contains(&id) {
            held.push(id);
        }
    }
    // the drills of the config on a CLOCKED override (unclocked-run.ts 1053-1055)
    for d in config.drills.iter().flat_map(|d| &d.configs) {
        let id = format!("drill:{}", d.id);
        if d.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_some_and(|e| e.mode == "CLOCKED") && !held.contains(&id) {
            held.push(id);
        }
    }
    // by the World's inserter, then by its drill
    let flags = labels.inserters.iter().map(|(id, _)| id).chain(&labels.drills).map(|id| held.contains(&crate::copies::twin_of(id))).collect();
    (flags, held.len())
}

/// `lanePhaseTicks` (backpressure-fill-step.ts 75-85): the lcm of the phase ticks of every moving stock a hand reaches
pub(crate) fn lane_phase_ticks(world: &World) -> i64 {
    let mut ticks = 1;
    for ins in &world.inserters {
        let Pickup::Belt { stocks, .. } = &ins.pickup else { continue };
        for &s in stocks {
            if let Stock::Moving { speed, .. } = world.belts.stocks[s] {
                let phase = 64 / gcd(64, speed as i64);
                ticks = ticks / gcd(ticks, phase) * phase;
            }
        }
    }
    ticks
}

/// `BackpressureFillStep.fill` (backpressure-fill-step.ts 110-155): every inserter never (held off) or always, as a swap
/// before the first World; Brent's cycle search on the fill key; then on to the lane phase (and `aligned_to`). Returns
/// (ticks, period, phase ticks).
pub(crate) fn fill(world: &mut World, labels: &Labels, held: &[bool], aligned_to: i64) -> Res<BackpressureFill> {
    let n = world.inserters.len();
    for (ins, &h) in world.inserters.iter_mut().zip(held) {
        use_control(ins, if h { Control::never() } else { Control::always() }, true);
    }
    for (drill, &h) in world.drills.iter_mut().zip(&held[n..]) {
        drill.use_control(if h { Control::never() } else { Control::always() });
    }
    world.controls_changed();
    let (mut tortoise, mut hare) = (Vec::new(), Vec::new());
    keys::key_into(world, true, &mut tortoise)?;
    let (mut power, mut lambda, mut ticks) = (1u64, 0u64, 0u64);
    let mut final_checkpoint = None;
    let period = loop {
        if ticks >= FILL_MAX_TICKS {
            let last = keys::fill_components(world)?;
            let previous = final_checkpoint.ok_or("fill cap without its Brent checkpoint")?;
            let ids = labels.belts.iter().map(String::as_str)
                .chain(labels.containers.iter().map(|(id, _)| id.as_str()))
                .chain(labels.machines.iter().map(String::as_str))
                .chain(labels.inserters.iter().map(|(id, _)| id.as_str()))
                .chain(labels.drills.iter().map(String::as_str)).chain(["scheduling"]);
            let changing = ids.zip(last.iter().zip(&previous))
                .filter_map(|(id, (now, then))| (now != then).then(|| id.to_owned())).collect();
            return Ok(BackpressureFill::Cap { ticks, changing });
        }
        crate::step(world);
        ticks += 1;
        lambda += 1;
        let same = {
            keys::key_into(world, true, &mut hare)?;
            hare == tortoise
        };
        if same {
            break lambda;
        }
        if lambda == power {
            std::mem::swap(&mut tortoise, &mut hare);
            power *= 2;
            lambda = 0;
            if ticks + power >= FILL_MAX_TICKS {
                final_checkpoint = Some(keys::fill_components(world)?);
            }
        }
    };
    let lanes = lane_phase_ticks(world);
    let every = lanes / gcd(lanes, aligned_to) * aligned_to;
    let mut phase_ticks = 0;
    while world.tick % every != 0 {
        crate::step(world);
        ticks += 1;
        phase_ticks += 1;
    }
    Ok(BackpressureFill::Repeat { ticks, period, phase_ticks })
}

/// `provenRepeatBin` (unclocked-run.ts 2773-2807): the bin in ticks and the window cycles in it, where every config
/// inserter is ALWAYS or CLOCKED with a stated window cycle; none where one is not. The bin is a whole-tick window cycle
/// (one a bin), or the p of a p/q-tick one (q a bin); none where the float has no small p/q. With clocks of other window
/// cycles, the bin is merged with them (`mergedClockTicks`, blueprint.ts 316-329: whole ticks only, the lcm at most
/// 2^31 - 1) and must stay under the simulation budget.
pub fn proven_repeat_bin(config: &Config, window_cycle_ticks: f64) -> Res<Option<(f64, f64)>> {
    repeat_bin_on_period(config, window_cycle_ticks, None)
}

fn repeat_bin_on_period(config: &Config, window_cycle_ticks: f64, exact: Option<crate::fraction::Fraction>) -> Res<Option<(f64, f64)>> {
    let mut own_moduli: Vec<f64> = Vec::new();
    for control in overrides_of(config) {
        match control {
            Some(e) if e.mode == "ALWAYS" => {}
            Some(e) if e.mode == "CLOCKED" && e.window_cycle_ticks.is_some() => {
                let m = e.window_cycle_ticks.expect("stated");
                if m != window_cycle_ticks && !own_moduli.contains(&m) {
                    own_moduli.push(m);
                }
            }
            _ => return Ok(None),
        }
    }
    let base = if window_cycle_ticks.fract() == 0.0 {
        (window_cycle_ticks, 1.0)
    } else {
        match subtick_period(window_cycle_ticks, exact) {
            Some((p, q)) => (p as f64, q as f64),
            None => return Ok(None),
        }
    };
    if own_moduli.is_empty() {
        return Ok(Some(base));
    }
    // mergedClockTicks
    if base.0.fract() != 0.0 || own_moduli.iter().any(|&m| m.fract() != 0.0 || m < 1.0) {
        return Ok(None);
    }
    fn gcd(a: f64, b: f64) -> f64 {
        if b == 0.0 { a } else { gcd(b, a % b) }
    }
    let mut merged = base.0;
    for m in own_moduli {
        merged = merged / gcd(merged, m) * m;
        if merged > 2f64.powi(31) - 1.0 {
            return Ok(None);
        }
    }
    if merged >= SIMULATION_BUDGET_TICKS {
        return Ok(None);
    }
    Ok(Some((merged, (merged / base.0) * base.1)))
}

/// Each config inserter's override, then each drill's (`isClockedThroughout`, `provenRepeatBin`)
fn overrides_of(config: &Config) -> impl Iterator<Item = Option<&config::EnableControl>> {
    let inserters = config.inserters.iter().map(|c| c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()));
    let drills = config.drills.iter().flat_map(|d| &d.configs).map(|d| d.overrides.as_ref().and_then(|o| o.enable_control.as_ref()));
    inserters.chain(drills)
}

/// Each drill's override mode, in the config's order (the World's)
fn drill_overrides(config: &Config) -> impl Iterator<Item = Option<&str>> {
    config.drills.iter().flat_map(|d| &d.configs).map(|d| d.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).map(|c| c.mode.as_str()))
}

/// `isPurelyClocked` (unclocked-run.ts 2762-2774): a whole-tick window cycle, and every inserter and drill ALWAYS or
/// CLOCKED on it
fn purely_clocked(config: &Config, window_cycle_ticks: f64) -> bool {
    window_cycle_ticks.fract() == 0.0 && overrides_of(config).all(|c| match c {
        Some(e) => e.mode == "ALWAYS" || (e.mode == "CLOCKED" && e.window_cycle_ticks == Some(window_cycle_ticks)),
        None => false,
    })
}

/// A whole clock run (`simulateBuild`, unclocked-run.ts 780-890) from a cold start, with the fill where the run asks
/// for it: the planned build is prepared and planned, the cold build fills, warms up until its state repeats, runs its
/// span, and the output is checked. What is not ported is refused by name.
/// The refusals the config and the options decide before any tick, of the run or of a member asked for (the caller then
/// makes the run elsewhere, so the core does not simulate a run whose answer it would refuse): a copies run's options;
/// a stock detail that is not ported; the final history of a destroyed target with an inserter left always enabled.
/// `build` is the run's config's, where the caller has it.
/// Called by `clock_run` before its prepare, and by a caller that prepares first (`codec::Session::run`)
/// before that.
/// The start a run names (`setUpTheStart` after the output machines are emptied, unclocked-run.ts 1160-1198), on the planned
/// build: each named machine's items (where it keeps each ingredient), its bars where given and nothing pending, then every
/// hand emptied; each named container's items taken or put in to the count; each named hand filled. A machine or inserter
/// the build does not have is passed over, as TypeScript does; a container it does not have, or an item it has no index for,
/// is refused.
fn set_up_the_named_start(world: &mut World, labels: &config::Labels, o: &RunOptions) -> Res<()> {
    fn object<'a>(v: &'a Value, at: &str) -> Res<&'a serde_json::Map<String, Value>> {
        v.as_object().ok_or(format!("{at}: not an object"))
    }
    fn number(v: &Value, at: &str) -> Res<f64> {
        let n = v.as_f64().ok_or(format!("{at}: not a number"))?;
        if n < 0.0 {
            return Err(format!("{at}: {n}, a negative amount (TypeScript throws)"));
        }
        Ok(n)
    }
    let item_of = |world: &World, name: &str, at: &str| world.items.iter().position(|i| i == name).ok_or(format!("{at}: {name}, an item the World has no index for"));
    if let Some(stock) = &o.start_stock {
        for (id, start) in object(stock, "start_stock")? {
            let Some(m) = labels.machines.iter().position(|l| l == id) else { continue };
            let at = format!("start_stock.{id}");
            let start = object(start, &at)?;
            for key in start.keys() {
                if !matches!(key.as_str(), "items" | "crafting_progress" | "bonus_progress") {
                    return Err(format!("{at}.{key}: not a member of a machine's start"));
                }
            }
            let items = object(start.get("items").ok_or(format!("{at}: no items"))?, &at)?;
            for (name, quantity) in items {
                let item = item_of(world, name, &at)?;
                let quantity = number(quantity, &format!("{at}.items.{name}"))?;
                let machine = &mut world.machines[m];
                match machine.ingredient_inventory(item) {
                    crate::world::InvKind::SelfIngredients => machine.self_inventory.set(item, quantity),
                    crate::world::InvKind::Inventory => machine.inventory.set(item, quantity),
                }
            }
            let machine = &mut world.machines[m];
            if let Some(v) = start.get("crafting_progress") {
                // `craftingProgress.progress`'s setter: the recipe seconds times the fraction
                machine.seconds = v.as_f64().ok_or(format!("{at}.crafting_progress: not a number"))? * machine.recipe_seconds;
            }
            if let Some(v) = start.get("bonus_progress") {
                machine.bonus_progress = v.as_f64().ok_or(format!("{at}.bonus_progress: not a number"))?;
            }
            machine.pending_output = 0.0;
        }
        for inserter in world.inserters.iter_mut() {
            if let Some((item, quantity)) = inserter.held.take() {
                inserter.inventory.remove(item, quantity);
            }
        }
    }
    if let Some(containers) = &o.start_containers {
        for (id, items) in object(containers, "start_containers")? {
            let at = format!("start_containers.{id}");
            let c = labels.containers.iter().position(|(c, _)| c == id).ok_or(format!("{id} is not a container of the build (TypeScript asserts)"))?;
            for (name, quantity) in object(items, &at)? {
                let item = item_of(world, name, &at)?;
                let quantity = number(quantity, &format!("{at}.{name}"))?;
                let container = &mut world.containers[c];
                let held = container.current_quantity(item);
                if held > quantity {
                    container.take(item, held - quantity);
                } else if held < quantity {
                    container.insert(item, quantity - held);
                }
            }
        }
    }
    if let Some(hands) = &o.start_hands {
        for (id, hand) in object(hands, "start_hands")? {
            let Some(k) = labels.inserters.iter().position(|(l, _)| l == id) else { continue };
            let at = format!("start_hands.{id}");
            let hand = object(hand, &at)?;
            // a hand of no items (or fewer) is passed over, as TypeScript does
            let quantity = hand.get("quantity").and_then(Value::as_f64).ok_or(format!("{at}: no quantity"))?;
            if quantity <= 0.0 {
                continue;
            }
            let name = hand.get("item_name").and_then(Value::as_str).ok_or(format!("{at}: no item_name"))?;
            let item = item_of(world, name, &at)?;
            let inserter = &mut world.inserters[k];
            inserter.held = Some((item, quantity));
            inserter.inventory.add(item, quantity);
        }
    }
    Ok(())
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
    // the timeline (timeline.rs): a run of one copy; its settle options as `recordSimulationTimeline` gives them
    if let Some(t) = o.timeline()? {
        if input.copies.is_some() {
            return Err("a run of the copies with timeline_recording (not ported)".into());
        }
        if o.window_cycle_ticks.is_some_and(|w| w != t.window_cycle_ticks) {
            return Err("a timeline_recording window cycle other than the window_cycle_ticks (not ported)".into());
        }
        if o.exact_window_cycle.is_some() {
            return Err("timeline_recording with an exact_window_cycle (not ported)".into());
        }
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
    // a fuel-only inserter and one that takes only by-products (their clocks); the rest, decided by the config, here
    if !planning && input.config.inserters.iter().any(on_the_planner) {
        if input.copies.is_some() {
            return Err("a run of the copies with an inserter on the planner's control (not ported)".into());
        }
        let (setpoint, _) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
        if setpoint.destroyed {
            return Err("a cold run with an inserter on the planner's control under a target that counts an item destroyed (not ported)".into());
        }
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
            if !(plan::fuel_only(&b, pa) || plan::by_product_only(&b, pa)) {
                return Err(format!("{id}: a planner's control in a cold run (not ported)"));
            }
        }
    }
    // the output belt (output_belt_config.rs): the kinds not yet ported, refused by name before any tick
    if input.config.output_belt.is_some() {
        // a run of the copies puts the belt in with its shared lanes (`installOutputBelt`); a planning run of one copy puts
        // it into its planned build (below)
        if o.output_belt == Some(true) && planning && input.copies.is_some() {
            return Err("a planning run of the copies with the output belt (withTheOutputBelt on the planned build)".into());
        }
        // a one-copy loss trial with the belt shuts its end (loss.rs)
    }
    // an export lane (export.rs): its fillers in a run of the copies are every copy's (not read); its check reads the
    // final history, refused below as the member is
    let exports = input.config.belts.iter().flat_map(|b| &b.lanes).any(|l| l.consumption_per_second.is_some());
    if exports && input.copies.is_some() {
        return Err("a run of the copies with an export lane (exportedItemsOf over every copy, not ported)".into());
    }
    // the loss trials' options, read before any tick; a run of the copies keys its trials with the lanes, which only a
    // trial of the copies (`copies`, as `runOnSharedLanes` gives it) does
    if let Some(v) = &o.disturbance_trial {
        let trial = crate::loss::TrialOptions::parse(v)?;
        if input.copies.is_some() && trial.copies.is_none() {
            return Err("a loss trial of a run of the copies without its copies (stateKeyWithLanes with no lanes)".into());
        }
        // the trial's bin: `subtickClockForWindowCycle(w, exact_window_cycle)` gives no p/q from a whole ratio, where the
        // core searches the float (unclocked-run.ts 1868-1871)
        if o.exact_window_cycle.is_some() && trial.window_cycle_ticks.fract() != 0.0 {
            return Err("a loss trial on a window cycle that is not whole under an exact_window_cycle (not ported)".into());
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
    }
    match o.stock_detail.as_deref() {
        None | Some("full" | "loop-windows" | "wake-ups" | "hands") => {}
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
    // the configurable factory's controls in a planning run (unclocked-run.ts 1292-1300): proven where every inserter's
    // override is a clock of its own window cycle, part-tick or whole (a whole-tick one counts the context's ticks through
    // the steps of the run, `runThroughTicks`, as in a cold run: `reset_clocks`); the rest is refused by name until a run
    // reaches it
    if planning {
        let modes: Vec<Option<&config::EnableControl>> = input.config.inserters.iter().map(|c| c.overrides.as_ref().and_then(|o| o.enable_control.as_ref())).collect();
        let configured = |m: &Option<&config::EnableControl>| m.is_some_and(|e| e.mode != "AUTO");
        if modes.iter().any(configured) {
            if !modes.iter().all(configured) {
                return Err("a planning run with a configured control beside a planner's control (ConfigurableEnableControlFactory beside EnableControlFactory, not ported)".into());
            }
            for e in modes.iter().flatten() {
                match (e.mode.as_str(), e.window_cycle_ticks) {
                    ("CLOCKED", Some(_)) => {}
                    (mode, _) => return Err(format!("a planning run with a configured {mode} control (ConfigurableEnableControlFactory, not ported)")),
                }
            }
        }
    }
    Ok(())
}

pub enum ClockResult {
    Run(RunOutcome),
    PhaseCrossings(Value),
}

pub fn clock_run(input: &RunInput, mut read: Option<Reader>) -> Res<ClockResult> {
    let o = input.options;
    // a planning run goes on from the prepared planned build, on the planner's controls (planning.rs)
    let planning = o.cold_start != Some(true);
    if planning {
        if o.fill_start == Some(true) {
            return Err("a planning run with the fill".into());
        }
        // a drill's override: AUTO goes to the planner's factory, ALWAYS is always; any other is not ported
        if drill_overrides(input.config).any(|mode| !matches!(mode, None | Some("AUTO" | "ALWAYS"))) {
            return Err("a planning run with a configured drill control other than ALWAYS (ConfigurableEnableControlFactory)".into());
        }
    }
    let mut tell = |at: &str, w: &World| {
        if let Some(r) = read.as_mut() {
            r(at, w);
        }
    };
    let build = config::build_for_run(input.config, input.data)?;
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
    let inserter_clocks = {
        let b = &cold_plan_build;
        let shares = if b.inserters.iter().any(|a| plan::fuel_only(b, a)) { plan::crafting_shares(b, plan)? } else { Vec::new() };
        plan::unplanned_inserter_clocks(b, plan.window_cycle_ticks()?, Some(&shares))?
    };

    // the cold build with its counters (recordedBuildOf), on its controls (`withEnableControls`); for a planning run the
    // prepared planned build
    let (mut world, labels) = if planning {
        prep.planned.clone().ok_or("a planning run with no planned build")?
    } else {
        // an AUTO inserter's control, the planner's factory's, made where the World is built (no write after it)
        let auto = cold_planner_controls(cold_build, &cold_plan_build, plan, &inserter_clocks)?;
        let (mut world, mut labels) = o.world_of(cold_build, input.data, input.radius, true, &auto)?;
        world.leads = if o.pickup_leads()? { Some(Leads::of(&world)) } else { None };
        world.transfers = Some(Transfers::of(&world));
        // the config's output belt in a one-copy run (`withTheOutputBelt`): at tick 0, as both its places put it in
        if copies.is_none() && o.output_belt == Some(true) {
            crate::output_belt_config::install_one_copy(&mut world, &mut labels, input.config)?;
        }
        // the rows' lanes, before the first tick (`on_context`: installSharedLanes)
        if let Some(c) = copies {
            // `installSharedLanes` ends with the config's output belt; both read the copies record's config where given
            crate::copies::install(&mut world, &mut labels, input.config, c)?;
            // what the lanes verdict reads (`copyLaneTakes`'s recorders), where asked, and where a run asked at ends reads
            // what the copies made at each (`go_on_at`)
            if input.members.copies || o.go_on_at.is_some() {
                let (setpoint, _) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
                let ends = plan::output_ends(&build.plan_build(), &setpoint);
                let mut record = crate::copies_record::CopiesRecord::of(&world, &labels, c.install_config(input.config), &c.rows, ends.as_ref())?;
                if let Some(request) = &c.trace { record.trace = Some(crate::copies_trace::Trace::new(request, &world, &labels)?); }
                world.copies_record = Some(Box::new(if input.members.copies { record } else { record.made_only() }));
            }
        }
        // `runAlone`'s recorders (`recordInserters`, on_context), where asked: before the fill, as the copies record
        if o.record_timetable == Some(true) {
            world.timetable = Some(crate::timetable::Record::of(&world, &labels));
        }
        if input.members.drops {
            world.drops_record = Some(Box::new(crate::drops_record::DropsRecord::of(&world, &labels)?));
        }
        (world, labels)
    };
    // a planning run puts the output belt into its planned build after `setUpTheStart` (below)
    let mut labels = labels;
    // the state transitions, where asked: on the run's build from here (a planning run's from its warm-up, whose first
    // tick replaces whatever its prepare left in the trackers' memory; checked below)
    if input.members.transitions && world.states.is_none() {
        world.states = Some(crate::states::States::of(world.inserters.len(), world.machines.len(), world.drills.len(), o.factorio_states != Some(false)));
    }
    let counter_runs_through = o.counter_runs_through == Some(true);
    // `fill_late_output_hands`: only `true` is asked (`=== true` in TypeScript); false stands as not asked
    let fill_late = o.fill_late_output_hands == Some(true);
    if fill_late && !planning {
        return Err("run option fill_late_output_hands outside a planning run".into());
    }
    let outputs: Vec<usize> = plan
        .all_output_inserters
        .iter()
        .map(|id| labels.inserters.iter().position(|(l, _)| l == id).ok_or(format!("output inserter {id} not in the build")))
        .collect::<Res<_>>()?;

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
    let over_budget = match exact_period {
        Some(p) => p.numerator() as i128 >= p.denominator() as i128 * SIMULATION_BUDGET_TICKS as i128,
        None => w >= SIMULATION_BUDGET_TICKS,
    };
    if over_budget {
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
    let asked_cycles = js_max(o.warmup_window_cycles.unwrap_or(DEFAULT_WARMUP_WINDOW_CYCLES), timeline.as_ref().and_then(|t| t.settle_window_cycles).unwrap_or(0.0));
    let budget_cycles = ((SIMULATION_BUDGET_TICKS - 1.0) / w).floor();
    let cycles = js_min(asked_cycles, budget_cycles);
    let warm_up_ticks = match timeline.as_ref().and_then(|t| t.settle_ticks) {
        None => w * cycles,
        Some(t) if t <= w * budget_cycles => t,
        Some(_) => return Err("The exact timeline start exceeds the warm-up tick budget (TypeScript asserts)".into()),
    };

    // the fill (backpressureBuildOf, unclocked-run.ts 1000-1026), its ticks the run's preparation
    let (mut fill_report, mut fill_ticks, mut relative_start) = (None, None, 0);
    // the kick start of the cold build (`withTheColdStart`), or after the fill (backpressureBuildOf): once
    let looping = looping_of(&world);
    let asked = kick_start_items(cold_config)?;
    kick_start_allowed(&looping, asked)?;
    let mut kicked = false;
    // `EnableControlFactory.late_output_hands`: filled where the planner's controls are made, else empty
    let mut late_output_hands = Vec::new();
    if planning {
        // the relative ticks count from the prepare's end; `setUpTheStart` empties the output machines' main product, unless
        // the run keeps it (unclocked-run.ts 1112)
        relative_start = world.tick;
        set_origin(&mut world, relative_start);
        let emptied: &[String] = if o.keep_output_buffers == Some(true) { &[] } else { &plan.output_machines };
        for id in emptied {
            let m = labels.machines.iter().position(|l| l == id).ok_or(format!("output machine {id} not in the build"))?;
            let item = world.machines[m].output_item;
            if world.machines[m].inventory.get(item) > 0.0 {
                world.machines[m].inventory.set(item, 0.0);
            }
        }
        // the start the run names (what a recording of the game held), in `setUpTheStart`'s order
        set_up_the_named_start(&mut world, &labels, o)?;
        // `withTheOutputBelt` on the planned build (unclocked-run.ts): the one-copy install at the tick the prepared build
        // stands at, before its controls; the swap's `controls_changed` below makes every inserter due, wakes every machine
        // and drops every kept lean-step seal, so no wake mark or seal kept from the prepare outlives the install
        if copies.is_none() && o.output_belt == Some(true) {
            crate::output_belt_config::install_one_copy(&mut world, &mut labels, input.config)?;
        }
        // useControls on a live list, in the context's order: the swap, then `controlSwapped` alarms the member
        let drill_always: Vec<bool> = drill_overrides(input.config).map(|mode| mode == Some("ALWAYS")).collect();
        // the configurable factory's control where the run's config overrides an inserter (not AUTO), by the World's ids
        let by_id = build.configured_inserter_controls(exact_period.filter(|_| o.exact_window_cycle.is_some()))?;
        let configured: Vec<Option<Control>> = labels
            .inserters
            .iter()
            .map(|(id, _)| by_id.iter().find(|(k, _)| k == id).and_then(|(_, c)| c.clone()))
            .collect();
        let planned = planning::controls_of(&world, &labels, &build.plan_build(), plan, &inserter_clocks, relative_start, &drill_always, fill_late, &configured)?;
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
    if o.fill_start == Some(true) {
        // the inserters on a clock of their own, of the clocks made with no crafting shares (an error there is the run's)
        let own: Vec<String> = plan::unplanned_inserter_clocks(&cold_plan_build, plan.window_cycle_ticks()?, None)?
            .into_iter()
            .filter(|c| c.own_clock)
            .map(|c| c.inserter)
            .collect();
        let (held, held_count) = held_off(input.config, cold_config, &labels, &own);
        let mut report = FillReport { window_cycle_ticks: w, held_off: held_count, fill: None, kept_cold: "nothing_clocked" };
        // a run with a reader or of copies fills to a whole number of window cycles (`aligned_to`); on a part-tick window
        // cycle it keeps the cold start
        let read = o.align_fill == Some(true) || o.build_copies.is_some() || o.record_timetable == Some(true);
        if held_count > 0 && read && w.fract() != 0.0 {
            report.kept_cold = "fractional_window_cycle";
        } else if held_count > 0 {
            // the clocks `withEnableControls` puts on after the fill
            let kept: Vec<Control> = world.inserters.iter().map(|a| a.control.clone()).collect();
            let kept_drills: Vec<Control> = world.drills.iter().map(|d| d.control.clone()).collect();
            let aligned_to = if read { w as i64 } else { 1 };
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

    // each clock's latency, which a reset that starts it leaves dark (config.rs builds `dark_until` at it): read from the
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
    let full_warmup = copies.and_then(|c| c.lane_observation.as_ref()).is_some_and(|read| read.full_warmup);
    let bin = if full_warmup { None } else { warm_up_bin(installed(&world), whole_period, warm_up_ticks)? };
    tell("warmup_start", &world);
    let start = world.tick;
    // the warm-up's end as a double (a part-tick window cycle's is not whole), and the whole ticks the full one runs
    let end = start as f64 + warm_up_ticks;
    let full = ticks_until(start as f64, end);
    let mut boundaries = WarmupBoundaries::default();
    let mut key = Vec::new();
    let mut probe_count = 0;
    // the shadow, where asked: the outputs in the context's order, read at the warm-up's start and where each whole
    // window cycle of it ends (WarmupStep's loop top, before its stop)
    let mut shadow = input.members.shadow.then(|| {
        let mut in_context_order = outputs.clone();
        in_context_order.sort_unstable();
        crate::shadow::Shadow::begin(&world, in_context_order, w, (warm_up_ticks / w).floor())
    });
    let mut next_cycle_end = shadow.as_ref().and_then(|s| s.first_cycle_end(start));
    // `outputDropsOf`, with `fill_late_output_hands`: what the output inserters had dropped at the warm-up's start and where
    // each of its whole window cycles ends, read where the shadow reads (its watch: a whole-tick window cycle only)
    let dropped_now = |world: &World| outputs.iter().map(|&k| world.inserters[k].items_dropped).sum::<f64>();
    let mut at_cycle_starts = if fill_late { vec![dropped_now(&world)] } else { Vec::new() };
    let mut next_late_end = (fill_late && w.fract() == 0.0 && w > 0.0).then(|| start + w as i64);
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
            if o.growing_control_key == Some(true) {
                key.push(probe_count);
                probe_count += 1;
            }
            boundaries.observe(ticks, full, &mut key);
            if boundaries.stop_at == Some(ticks) { break; }
        }
        crate::step(&mut world);
    }
    let warm_up_ran = (world.tick - start) as u64;
    tell("warmup_end", &world);
    // a stop left out whole repeats: what the controls count in spans of the run moves on by them (`skipRepeatedTicks`,
    // after WarmupStep.execute returns)
    let repeat_ticks = boundaries.repeat;
    if repeat_ticks.is_some() {
        planning::skip_repeated_ticks(&mut world, warm_up_ticks.ceil() as i64 - warm_up_ran as i64)?;
    }
    let repeat_window_cycles = repeat_ticks.filter(|_| purely_clocked(input.config, w)).map(|r| r as f64 / w);

    // the span (simulate, SimulateStep): the history cleared, recording unless the run asks for no histories
    let ticks_before_run = world.tick - relative_start;
    let transfers = world.transfers.as_mut().expect("the run's transfer counter");
    // a log per entity: every inserter, then every drill
    let n_entities = transfers.entities();
    // the export belts the output check holds to their consumption (`exportedItemsOf`, export.rs): they read the final history
    let exported = crate::export::exported_items(&build.plan_build(), &plan.all_output_inserters);
    transfers.log = (input.members.transfers || input.members.final_history || !exported.is_empty()).then(|| vec![Vec::new(); n_entities]);
    transfers.clear();
    transfers.recording = o.record_histories != Some(false);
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
    let dropped = |world: &World| outputs.iter().map(|&k| world.inserters[k].items_dropped).sum::<f64>();
    let dropped_before = dropped(&world);
    // the stock recorder (`StockRecorder`): what it makes is not compared; what it asks of the lanes is made
    let stock = o.machine_stock == Some(true);
    let asks_room = match o.stock_detail.as_deref() {
        None | Some("full" | "loop-windows" | "wake-ups") => stock,
        Some("hands") => false,
        Some(d) => return Err(format!("the stock detail {d}")),
    };
    // the stop at a repeated state: keyed at the span's tick 0 and at every bin boundary after a tick
    let repeat_bin = if o.detect_repeat == Some(true) && o.simulate_window_cycles.unwrap_or(1.0) > 1.0 { repeat_bin_on_period(input.config, w, exact_period)? } else { None };
    let stop_bin = repeat_bin.filter(|&(b, _)| b < recorded).map(|(b, cycles)| (b as i64, cycles));
    let mut boundary_by_key: HashMap<Vec<u64>, i64> = HashMap::new();
    if stop_bin.is_some() {
        keys::key_into(&mut world, false, &mut key)?;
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
        (Some(t), true) => Some(crate::timeline::Timeline::of(&world, &labels, &cold_build.inserters_listed(), t)),
        _ => None,
    };
    let (mut output_dropped_at_first_tick, mut state_repeat) = (None, None);
    tell("simulate_start", &world);
    let span_start = world.tick;
    let span_end = span_start as f64 + recorded;
    // the ends a run of the copies is asked at (`goOnStopOf`): each where a run made for that many window cycles has run
    // its last tick, the repeat of its stability check (`repeatCheckOf`) included; each rounded up on its own
    let repeat_check = repeat_window_cycles.filter(|&n| n > 1.0 && w * n < SIMULATION_BUDGET_TICKS).map(|n| w * (n - 1.0));
    let go_on = match &o.go_on_at {
        None => None,
        Some(g) => {
            let ends: Vec<f64> = g
                .window_cycles
                .iter()
                .map(|&n| {
                    let recorded_end = (span_start as f64 + w * n).ceil();
                    repeat_check.map_or(recorded_end, |c| (recorded_end + c).ceil())
                })
                .collect();
            if !ends.iter().all(|&e| e < span_end) {
                return Err("go_on_at: The ends to stop at must come before the run's recorded end (TypeScript asserts)".into());
            }
            Some((ends, g.stop_index()?))
        }
    };
    let mut next_end = 0;
    let mut copies_at_ends: Option<Vec<Value>> = go_on.as_ref().map(|_| Vec::new());
    if let Some(s) = shadow.as_mut() {
        s.judged_starts(&world);
    }
    // the update list observed over the span, where asked: its Activations kept by the span's tick they were made in
    let mut wake_activations: Option<Vec<Value>> = input.members.wake_activations.then(Vec::new);
    if wake_activations.is_some() {
        world.sched.events = Some(Vec::new());
    }
    while (world.tick as f64) < span_end {
        crate::step(&mut world);
        let ticks = world.tick - span_start;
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
        if let Some((bin, window_cycles)) = stop_bin.filter(|&(b, _)| ticks % b == 0) {
            keys::key_into(&mut world, false, &mut key)?;
            let boundary = ticks / bin;
            if let Some(&earlier) = boundary_by_key.get(&key) {
                state_repeat = Some(StateRepeat {
                    bin_ticks: bin as f64,
                    window_cycles_per_bin: window_cycles,
                    from_bin: earlier as f64,
                    cycle_bins: (boundary - earlier) as f64,
                });
                break;
            }
            boundary_by_key.insert(std::mem::take(&mut key), boundary);
        }
        // the go-on stop, after the repeat stop (`repeat() || go_on_stop()`): at the first end reached and not yet asked,
        // what the copies made so far and the tick; the answer the request gives
        if let Some((ends, stop)) = &go_on {
            if next_end < ends.len() && world.tick as f64 >= ends[next_end] {
                let made = world.copies_record.as_ref().map_or(Value::Null, |r| r.made_flat());
                let count = o.go_on_at.as_ref().map_or(0.0, |g| g.window_cycles[next_end]);
                if let Some(at) = copies_at_ends.as_mut() {
                    at.push(serde_json::json!({"count": count, "made": made, "last_tick": world.tick}));
                }
                let goes_on = *stop != Some(next_end);
                next_end += 1;
                if !goes_on {
                    break;
                }
            }
        }
    }
    // nobody observes after the span
    world.sched.events = None;
    let span_ran = (world.tick - span_start) as u64;
    let recorded = recorded.min(span_ran as f64);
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
    // the recorded run is over: its state transitions sealed, the history records nothing after it
    let transitions = world.states.take().map(|states| {
        if planning && warm_up_ran == 0 && states.game_states && !tracks_prepare_states(o, &input.members) {
            return Err("a planning run's game states from its prepare (no warm-up tick)".to_string());
        }
        states.seal(&labels, &world.items, recorded)
    });
    // the history as `finalHistoryOf` takes it: before the output check's second span
    let transfer_history = match world.transfers.as_ref().and_then(|t| Some((t.history()?, t.from_an_empty_pickup.contains(&true)))) {
        Some((_, true)) => return Err("a transfer from a pickup left with an empty hand (handSizeFor of no item)".into()),
        Some((h, false)) => Some(TransferHistory {
            ticks_before_run,
            items: world.items.clone(),
            // inserter k, then drill d as n + d
            entities: h
                .into_iter()
                .map(|(k, records)| (labels.inserters.get(k).map_or_else(|| labels.drills[k - labels.inserters.len()].clone(), |l| l.0.clone()), records))
                .collect(),
        }),
        None => None,
    };
    let final_history = match (&transfer_history, input.members.final_history || !exported.is_empty()) {
        (Some(raw), true) => Some(crate::history::final_history(raw, &world, &labels, &build.plan_build(), plan, w, o.cold_start != Some(true))),
        _ => None,
    };
    // `exportedLanesShortOfConsumption` over the final history, by inserter and item
    let export_shortfalls = match &final_history {
        Some(Err(e)) if !exported.is_empty() => return Err(format!("the export check's final history: {e}")),
        Some(Ok(history)) if !exported.is_empty() => {
            let moved = |id: &str, item: &str| -> f64 {
                history.iter().filter(|(e, _)| e == id).flat_map(|(_, windows)| windows).filter(|t| t.item == item).fold(0.0, |sum, t| sum + t.amount)
            };
            crate::export::shortfalls_of_window_cycle(input.data, &exported, moved, w)
        }
        _ => vec![],
    };
    let final_history = final_history.filter(|_| input.members.final_history);
    let transfer_history = transfer_history.filter(|_| input.members.transfers);

    // checkOutput; what the output inserters had dropped when the recorded window cycle ended, before anything counts on
    // from it, gives the late output hands check
    let late_output_hands_check = fill_late.then(|| late_output_hands_check_of(w, repeat_ticks, warm_up_ran, &at_cycle_starts, dropped(&world), plan.expected_output()));
    let actual = dropped(&world) - dropped_before;
    let expected = plan.total_expected_output();
    let full_output_stocks = full_output_chests(&world, &outputs, &labels);
    // over the window cycles the state repeats in, where they are more than one: one more span, its transfers counted
    let (mut extra_span, mut repeat_output_items) = (None, None);
    if let Some(n) = repeat_window_cycles.filter(|&n| n > 1.0 && w * n < SIMULATION_BUDGET_TICKS) {
        // the TypeScript's second SimulateStep: its own start and end points
        tell("simulate_start", &world);
        let extra_start = world.tick;
        while world.tick < extra_start + (w * (n - 1.0)) as i64 {
            crate::step(&mut world);
        }
        extra_span = Some((world.tick - extra_start) as u64);
        tell("simulate_end", &world);
        let t = world.transfers.as_ref().expect("the run's transfer counter");
        if outputs.iter().any(|&k| t.from_an_empty_pickup[k]) {
            return Err("a transfer from a pickup left with an empty hand (handSizeFor of no item)".into());
        }
        repeat_output_items = Some(t.first_recorded.iter().filter(|k| outputs.contains(k)).fold(0.0, |sum, &k| sum + t.recorded[k]));
    }
    // a drill's run closed into a machine with no input of its item: `miningDrillMaxInsertion`'s getOrThrow threw there
    if world.transfers.as_ref().is_some_and(|t| t.drill_threw) {
        return Err("a drill's transfer into a machine with no input of its item (miningDrillMaxInsertion threw)".into());
    }
    let repeats_at_expected = match (repeat_window_cycles, repeat_output_items) {
        (Some(n), Some(items)) => (items - plan.expected_output() * n).abs() <= LCM_STABILITY_TOLERANCE * n,
        _ => true,
    };
    let stability_check = Stability {
        holds: (actual - expected).abs() <= LCM_STABILITY_TOLERANCE && export_shortfalls.is_empty() && full_output_stocks.is_empty() && repeats_at_expected,
        actual_output_items: actual,
        expected_output_items: expected,
        used_lcm: plan.recipe_lcm,
        repeat_window_cycles,
        repeat_output_items,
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
            let mut args = crate::loss::args_of(&world, input.config, plan, &plan_build, &labels, &trial, &inserter_clocks, &in_context_order)?;
            // `watched_exports` (unclocked-run.ts 1876-1879): the export belts the output inserters do not fill
            args.watched_exports = crate::export::watched(input.data, exported.clone(), &labels);
            // a trial of the copies holds the rows' lanes (none in a run of one copy)
            let lanes = match (&trial.copies, copies) {
                (None, _) => None,
                (Some(_), Some(c)) => Some(crate::copies::trial_lanes(&c.rows, c.install_config(input.config))?),
                (Some(_), None) => Some(vec![]),
            };
            // the switch reads the context's inserters: in a run of the copies, every copy's (the cold build's)
            let cold_plan_build = copies.map(|_| cold_build.plan_build());
            let switch_build = cold_plan_build.as_ref().unwrap_or(&plan_build);
            let (outcome, series) = crate::loss::loss_trials(&mut world, &labels, switch_build, &in_context_order, &trial, &args, lanes.as_deref(), input.loss_series, &mut tell)?;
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
    let fields = Fields {
        disturbance_trial,
        stability_check,
        state_repeat,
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
        span: span_ran,
        extra_span,
        loss: loss_ticks,
    };
    // the copies record goes in for `go_on_at` too; the member only where asked
    let mut copies_made = world.copies_record.as_ref().filter(|_| input.members.copies).map(|r| r.value(&world.items));
    if let (Some(Value::Object(member)), Some(belt)) = (copies_made.as_mut(), world.belts.output_belt.as_ref()) {
        member.insert("output_belt".into(), belt.hands.value());
    }
    if let (Some(Value::Object(member)), Some(_)) = (copies_made.as_mut(), copies.filter(|c| c.read_output_key)) {
        let belt = world.belts.output_belt.as_mut().ok_or("output key requested without an output belt")?;
        let mut belt_key = vec![];
        belt.key_into(world.tick, &mut belt_key);
        let stacks: usize = belt.lines.iter().map(|line| line.stacks.len()).sum();
        let mut key = vec![];
        keys::key_into(&mut world, false, &mut key)?;
        let occurrences = key.windows(belt_key.len()).filter(|&words| words == belt_key).count();
        member.insert("output_key".into(), serde_json::json!({"stacks":stacks, "occurrences":occurrences}));
    }
    if let (Some(Value::Object(member)), Some(_)) = (copies_made.as_mut(), copies.and_then(|c| c.lane_observation.as_ref())) {
        let end = world.tick;
        let lanes: Vec<_> = world.belts.shared_lanes.iter_mut().map(|lane| {
            lane.advance_to(end);
            let mut key = vec![];
            lane.key_into(end, &mut key);
            serde_json::json!({"key": key.iter().map(u64::to_string).collect::<Vec<_>>(), "cuts": lane.cuts,
                "initial": lane.initial, "supplied": lane.supplied, "items": lane.items()})
        }).collect();
        member.insert("lanes".into(), serde_json::json!(lanes));
    }
    let reader_ticks = world.drops_record.as_ref()
        .filter(|_| o.read_tick_span == Some(true))
        .map(|r| (r.tick_count, r.last_tick));
    let drops = world.drops_record.take().map(|r| r.value(&world));
    // Freeze the ordinary answer at the run boundary before continuing a recorded game probe.
    if let (Some(Value::Object(member)), Some(c)) = (copies_made.as_mut(), copies.filter(|c| c.trace.is_some())) {
        let lanes = crate::copies::trial_lanes(&c.rows, c.install_config(input.config))?;
        let trace = crate::copies_trace::Trace::finish(&mut world, &labels, &cold_plan_build, &lanes)?;
        member.insert("trace".into(), trace);
    }
    let output_block_rows = o.output_block_trace.as_ref().map(|request|
        crate::output_block_trace::record(&mut world.clone(), &labels, &cold_plan_build, request)).transpose()?;
    let planning_key_counts = (o.planning_key_counts == Some(true)).then(|| {
        let controls_key = |world: &World| {
            let mut words = vec![];
            for hand in &world.inserters {
                if let ControlKind::Planned(nodes) = &hand.control.kind {
                    crate::planning::key_words(nodes, 0, world.tick, hand.items_picked_up, &f64::to_bits, &mut words);
                }
            }
            words
        };
        let mut observed = world.clone();
        let before = controls_key(&observed);
        for hand in &mut observed.inserters { hand.items_picked_up += 1.0; }
        let changed = controls_key(&observed) != before;
        for hand in &mut observed.inserters { hand.items_picked_up -= 1.0; }
        serde_json::json!({"armed": bin.is_some(), "changed": changed, "restored": controls_key(&observed) == before})
    });
    let final_hand_drops = o.final_hand_drops.as_ref().map(|name| labels.inserters.iter().position(|(id, _)| id == name)
        .map(|index| world.inserters[index].items_dropped).ok_or_else(|| format!("no final hand named {name}"))).transpose()?;
    Ok(ClockResult::Run(RunOutcome { final_hand_drops, planning_key_counts, growing_control_key: (o.growing_control_key == Some(true)).then_some(warm_up_ran), timetable: world.timetable.take(), reader_ticks, output_block_rows, fields, loops, loss_args, fill: fill_report, loss_series, transfers: transfer_history, final_history, transitions, stock: recording.map(|r| r.map(|r| r.named(&labels, &world.items))),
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
        copies_at_ends }))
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

/// `withTheStartOf` (unclocked-run.ts 775-778): a run from a cold start is made from the fill where the config's
/// `judged_start` is backpressure (the default) and no window-making purpose runs (`runsThatMakeWindows`). No caller
/// passes `fill_start` itself.
pub fn fill_start_of(cold_start: bool, judged_start_backpressure: bool, windows_making: bool) -> bool {
    cold_start && judged_start_backpressure && !windows_making
}

/// `InserterArchetype.useControl`: the control, the phase IDLE, the hand's scratch set back (`HandScratch.reset`,
/// `after_swap` = the hand's notification scheduling, which a hand has only once a World bound it:
/// `Hand.useNotificationScheduling`; `first_world` is a swap before the context's first World)
pub fn use_control(ins: &mut Inserter, control: Control, first_world: bool) {
    ins.control = control;
    ins.phase = IDLE;
    ins.pickup_ticks = 0;
    ins.window_opened = false;
    ins.ticks_in_pickup = 0;
    ins.belt_grab_decided = true;
    ins.drop_ticks = 0;
    ins.saw_sink_blocked = false;
    ins.window_opens = false;
    ins.swing_entered_tick = None;
    ins.swing_from = None;
    ins.after_swap = ins.notification_scheduling && !first_world;
}

/// `PrepareStep.build`'s control of one inserter (prepare-step.ts 107-160, inserter-interceptor.ts)
fn prepare_control_of(world: &World, k: usize) -> Res<Control> {
    let ins = &world.inserters[k];
    let is_source = |c: usize| world.inserters.iter().any(|o| matches!(o.pickup, Pickup::Container { container, .. } if container == c));
    let intercepted = match ins.drop {
        Drop::Machine { .. } => true,
        Drop::Container { container } => is_source(container),
        Drop::Belt { .. } => false,
    };
    if intercepted {
        // WaitUntilSourceIsOutputBlockedInterceptor
        return Ok(match (&ins.pickup, &ins.drop) {
            (Pickup::Machine { machine, .. }, Drop::Machine { .. } | Drop::Container { .. }) => Control::latch(Base::OutputFull(*machine)),
            (Pickup::Container { container, .. }, Drop::Machine { machine, .. }) => match &world.containers[*container].kind {
                ContainerKind::Constant => Control::always(),
                ContainerKind::Single { .. } => Control::latch(Base::Full(*container)),
                // a mixed chest nothing fills gives what it starts with
                ContainerKind::Slots { put_in, .. } if put_in.is_empty() => Control::always(),
                // full of each item taken: the hand's carried items (`filtered_items`), else the chest's items the sink
                // machine takes
                ContainerKind::Slots { gives, .. } => {
                    let items = if !ins.items.is_empty() {
                        ins.items.clone()
                    } else {
                        let inputs = &world.machines[*machine].inputs;
                        gives.iter().copied().filter(|item| inputs.iter().any(|v| v.item == *item)).collect()
                    };
                    Control::latch(Base::FullOf { container: *container, items })
                }
                // a rocket silo is a chest of mixed items (`ContainerStorage.isMixed`), as the slot chest above
                ContainerKind::Weight(w) if w.put_in.is_empty() => Control::always(),
                ContainerKind::Weight(w) => {
                    let items = if !ins.items.is_empty() {
                        ins.items.clone()
                    } else {
                        let inputs = &world.machines[*machine].inputs;
                        w.gives.iter().copied().filter(|item| inputs.iter().any(|v| v.item == *item)).collect()
                    };
                    Control::latch(Base::FullOf { container: *container, items })
                }
            },
            _ => Control::always(),
        });
    }
    // a direct placer's results its target does not take leave while the target fills
    if let Pickup::Machine { machine, .. } = ins.pickup {
        if let Some(Target::Machine { machine: target, .. }) = &world.machines[machine].target {
            let inputs = &world.machines[*target].inputs;
            if !ins.items.is_empty() && ins.items.iter().all(|item| !inputs.iter().any(|v| v.item == *item)) {
                return Ok(Control::always());
            }
        }
    }
    Ok(Control::never())
}

/// The ticks `PrepareStep.execute` runs past this
const PREPARE_TICK_LIMIT: i64 = 1_000_000;

/// `PrepareStep` (prepare-step.ts): every inserter on the preparation's control (drills keep theirs), then ticks until
/// every machine is output full and every buffer chest that a hand fills and a hand empties is full. Returns the ticks
/// run. Made on a World before its first tick (`SimulationContext.fromConfig`).
pub fn prepare(world: &mut World) -> Res<u64> {
    prepare_controls(world)?;
    prepare_ticks(world, |_| {})
}

/// `PrepareStep.build`: the control swap of the preparation (`useControls`, before the first World)
pub fn prepare_controls(world: &mut World) -> Res<()> {
    let controls = (0..world.inserters.len()).map(|k| prepare_control_of(world, k)).collect::<Res<Vec<_>>>()?;
    for (ins, control) in world.inserters.iter_mut().zip(controls) {
        use_control(ins, control, true);
    }
    world.controls_changed();
    Ok(())
}

/// The looping ingredients of each machine (machine.looping_ingredients): (machine, item, its automated insertion limit,
/// its stack). Read on a world before its first tick, where `forMachine` has seeded exactly these in the self inventory
pub fn looping_of(world: &World) -> Vec<(usize, Item, f64, f64)> {
    let mut looping = Vec::new();
    for (mi, m) in world.machines.iter().enumerate() {
        for &(item, _) in &m.self_inventory.records {
            let limit = m.inputs.iter().find(|v| v.item == item).map_or(0.0, |v| v.limit);
            let stack = m.results.iter().find(|(i, _)| *i == item).map_or(0.0, |(_, s)| *s);
            looping.push((mi, item, limit, stack));
        }
    }
    looping
}

/// `kickStartLoopingRecipes` (cold-start.ts 24-31): every looping ingredient set to `kickStartTaken`, the asked items
/// at most the larger of its stack and its limit, + 64 (`directMachineStop`)
fn kick_start(world: &mut World, looping: &[(usize, Item, f64, f64)], asked: f64) {
    for &(mi, item, limit, stack) in looping {
        world.machines[mi].self_inventory.set(item, js_min(asked, js_max(stack, limit) + 64.0));
    }
}

/// The cold start's kick start on a world before its first tick (`withTheColdStart`)
pub fn kick_start_cold(world: &mut World, config: &Config) -> Res<()> {
    let looping = looping_of(world);
    let asked = kick_start_items(config)?;
    kick_start_allowed(&looping, asked)?;
    kick_start(world, &looping, asked);
    Ok(())
}

/// `DEFAULT_KICK_START_ITEMS`, else the config's `overrides.kick_start_items`
fn kick_start_items(config: &Config) -> Res<f64> {
    match config.overrides.as_ref().and_then(|o| o.get("kick_start_items")) {
        None => Ok(200.0),
        Some(v) => v.as_f64().ok_or(format!("overrides.kick_start_items {v}")),
    }
}

/// A negative kick start where a recipe loops: TypeScript's inventory throws (Cannot set negative amount); refused by name
fn kick_start_allowed(looping: &[(usize, Item, f64, f64)], asked: f64) -> Res<()> {
    if !looping.is_empty() && !(asked >= 0.0) {
        return Err(format!("overrides.kick_start_items {asked}: a negative kick start (Cannot set negative amount)"));
    }
    Ok(())
}

/// `PrepareStep.execute`, `after_tick` told after every tick (a reader: the proof's record). Before each tick a
/// machine low on a looping ingredient is topped up to its limit (`kickStartLoopingRecipes` of prepare-step.ts)
pub fn prepare_ticks(world: &mut World, mut after_tick: impl FnMut(&World)) -> Res<u64> {
    let looping = looping_of(world);
    // ContainerStorage.isFinite, with an inserter taking from it and one dropping into it
    let buffers: Vec<usize> = (0..world.containers.len())
        .filter(|&c| !matches!(world.containers[c].kind, ContainerKind::Constant))
        .filter(|&c| world.inserters.iter().any(|o| matches!(o.pickup, Pickup::Container { container, .. } if container == c)))
        .filter(|&c| world.inserters.iter().any(|o| matches!(o.drop, Drop::Container { container } if container == c)))
        .collect();
    let start = world.tick;
    loop {
        for &(mi, item, limit, _) in &looping {
            if world.machines[mi].self_inventory.get(item) < limit {
                world.machines[mi].self_inventory.set(item, limit);
            }
        }
        crate::step(world);
        after_tick(world);
        if world.tick > PREPARE_TICK_LIMIT {
            return Err("Simulation exceeded 1,000,000 ticks without reaching ready state".into());
        }
        if world.machines.iter().any(|m| m.status != FULL_OUTPUT) {
            continue;
        }
        if buffers.iter().any(|&c| !world.containers[c].is_full()) {
            continue;
        }
        return Ok((world.tick - start) as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recording_continues_a_whole_tick_clock_and_resets_a_fractional_one_unless_requested() {
        // 128 whole ticks versus 12672/23 ticks: ten cycles of the second run 5510 ticks.
        assert!(runs_through(1, false));
        assert!(!runs_through(23, false));
        assert!(runs_through(23, true));
    }

    #[test]
    fn floating_clock_cannot_arm_an_empty_or_installed_warmup() {
        use crate::fraction::Fraction;
        let small = Fraction::of(640.0, 3.0).unwrap();
        let large = Fraction::of(10499999999.0, 100000000.0).unwrap();
        let control = |p: Fraction| Control {
            kind: config::clock_kind(p.to_decimal(), &[(0.0, 1.0)], Some(p), 0).unwrap(),
            ..Control::always()
        };
        let clock = control(small);
        let small_bin = whole_ticks_of(small.to_decimal(), Some(small));
        assert_eq!(warm_up_bin([&clock].into_iter(), small_bin, 6400.0 / 3.0), Ok(Some((640, 0))));
        let float = control(large);
        let no_bin = whole_ticks_of(large.to_decimal(), Some(large));
        assert_eq!(warm_up_bin(std::iter::empty(), no_bin, 1050.0), Ok(None));
        assert_eq!(warm_up_bin([&float].into_iter(), no_bin, 1050.0), Ok(None));
        assert_eq!(warm_up_bin([&float].into_iter(), Some(105), 1050.0), Ok(None));
        let ControlKind::FloatClock(c) = float.kind else { panic!("the exact pair selected a subtick clock") };
        let nested = Control { kind: ControlKind::Planned(vec![crate::world::Node::FloatClock(c)]), ..Control::always() };
        assert_eq!(warm_up_bin([&nested].into_iter(), Some(105), 1050.0), Ok(None));
        assert_eq!(config::exact_subtick_clock(Fraction::of(1073741825.0, 2.0).unwrap()), None);
        assert_eq!(config::exact_subtick_clock(Fraction::of(1073741823.0, 2.0).unwrap()), Some((1073741823, 2)));
    }

    #[test]
    fn a_window_cycle_with_p_0_is_refused_not_divided_by() {
        // under 1e-6 ticks the p/q search of subtickClockForWindowCycle gives p = 0
        assert_eq!(whole_ticks_of(1e-7, None), Some(0));
        assert_eq!(whole_ticks_of(0.5, None), Some(1));
        assert!(config::clock_windows(1e-7, &[(0.0, 1e-7)]).is_err_and(|e| e.contains("p = 0")));
        assert!(config::clock_windows(0.5, &[(0.0, 0.25)]).is_ok());
    }

    /// After `enable-control.test.ts`, "answers a window with fractional bounds at its whole ticks": a planner clock's
    /// window between ticks on a whole-tick window cycle is the whole ticks inside it (`wholeBounds`), the exported
    /// decider's; a window with no whole tick inside is dropped
    #[test]
    fn a_clock_window_between_ticks_on_a_whole_tick_cycle_is_rounded_inward() {
        let (w, scale, starts, ends) = config::clock_windows(20.0, &[(3.5, 10.2), (14.2, 14.8)]).expect("answered");
        assert_eq!((w, scale, starts.clone(), ends.clone()), (20, 1, vec![4], vec![10]));
        let open = |t: i64| (4..=10).contains(&(t % 20));
        assert!((0..60).all(|t| crate::world::clock_ask(w, scale, &starts, &ends, t) == open(t)));
        assert!([11, 31, 51].iter().all(|&t| !crate::world::clock_ask(w, scale, &starts, &ends, t)));
    }

    #[test]
    fn the_warmup_bin_merges_installed_clock_and_planner_periods_and_respects_dark_start() {
        use crate::world::{ClockMemo, Node};
        let mut w = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let clock = |period, dark_until| ControlKind::Clock {window_cycle_ticks: period, scale: 1,
            starts: vec![0], ends: vec![1], offset: 0, dark_until, memo: ClockMemo::default()};
        let plan = |node| ControlKind::Planned(vec![node]);
        let count = |span_ticks| Node::SpanBudget {items: 4.0, span_ticks, slack: 0.0, span: None, allowed: 0.0, start: 0};
        let bin = |w: &World| warm_up_bin(installed(w), Some(60), 600.0).unwrap();
        w.inserters[0].control.kind = clock(60, 2);
        w.inserters[1].control.kind = ControlKind::Always;
        assert_eq!(bin(&w), Some((60,2)));
        w.inserters[0].control.kind = clock(60, 0);
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[1].control.kind = clock(90, 0);
        assert_eq!(bin(&w), Some((180,0)));
        w.inserters[1].control.kind = plan(Node::Fixed(true));
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[1].control.kind = ControlKind::Planned(vec![Node::Latched {latched:false, base:1, release:2},
            Node::Fixed(true), Node::Fixed(false)]);
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[0].control.kind = clock(90, 3);
        assert_eq!(bin(&w), Some((180,3)));
        w.inserters[0].control.kind = clock(60, 0);
        w.inserters[1].control.kind = plan(count(120.0));
        assert_eq!(bin(&w), Some((120,0)));
        w.inserters[1].control.kind = plan(count(640.0/3.0));
        assert_eq!(bin(&w), None);
        w.inserters[1].control.kind = plan(count(1001.0));
        assert_eq!(bin(&w), None);
        w.inserters[1].control.kind = clock(1001, 0);
        assert_eq!(bin(&w), None);
    }

    #[test]
    fn warmup_stops_on_the_same_phase_as_the_full_span() {
        fn run(asked: f64, period: i64, from: i64, key: fn(i64) -> u64) -> (i64, Option<i64>, Vec<i64>) {
            let full = ticks_until(0.0, asked);
            let mut boundaries = WarmupBoundaries::default();
            let mut keys = Vec::new();
            for tick in 0..full {
                if boundaries.should_key(tick, Some((period, from))) {
                    keys.push(tick);
                    boundaries.observe(tick, full, &mut vec![key(tick)]);
                }
                if boundaries.stop_at == Some(tick) { return (tick, boundaries.repeat, keys); }
            }
            (full, boundaries.repeat, keys)
        }
        let settled = |t| u64::from(t != 0);
        assert_eq!(run(600.0, 60, 0, settled), (120, Some(60), vec![0,60,120]));
        assert_eq!(run(600.0, 60, 0, |t| if t == 0 {2} else {(t / 60 % 2) as u64}),
            (240, Some(120), vec![0,60,120,180]));
        assert_eq!(run(6400.0 / 3.0, 640, 0, settled), (1494, Some(640), vec![0,640,1280]));
        let alternating = |t| u64::from(t % 120 == 0);
        assert_eq!(run(600.0, 60, 0, alternating), (120, Some(120), vec![0,60,120]));
        assert_eq!(run(600.0, 60, 2, alternating), (240, Some(120), vec![60,120,180]));
        assert_eq!(run(600.0, 60, 0, |t| t as u64), (600, None, vec![0,60,120,180,240,300,360,420,480,540]));
    }

    #[test]
    fn a_negative_kick_start_is_refused_only_where_a_recipe_loops() {
        assert!(kick_start_allowed(&[], -1.0).is_ok());
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], 200.0).is_ok());
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], -1.0).is_err_and(|e| e.contains("Cannot set negative amount")));
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], f64::NAN).is_err());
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
