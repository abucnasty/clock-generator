//! Options decoded from run and prepare requests.
pub(crate) mod output_block;
pub(crate) mod phase_crossings;

use crate::serialization::OrderedJsonValue;
use crate::ItemRef;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

type Res<T> = Result<T, String>;

#[cfg(test)]
#[test]
fn accepts_the_opt_in_orbit_judging_option() {
    assert!(serde_json::from_str::<RunOptions>(r#"{"orbit_judging":true}"#).is_ok());
}

/// The run options the core reads (`RunOptions`, unclocked-run.ts 504-654), as the corpus records them at the seam. A
/// member not named here is refused by its name.
#[derive(Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
pub struct RunOptions {
    pub cold_start: Option<bool>,
    pub output_block_trace: Option<crate::output_block_trace::Request>,
    pub phase_crossings: Option<crate::phase_crossings::Request>,
    /// Record every inserter's timetable. It changes nothing in the run: the fill ends where it ends without one
    /// (`align_fill` aligns it)
    pub record_timetable: Option<bool>,
    /// Attach the timetable for the recorded span only.
    pub timetable_span_only: Option<bool>,
    /// With `record_timetable`: the timetable is the maker log's. A session counts the answer toward its bounds as the
    /// same run without the timetable (session/mod.rs `Answers`), so a logged generation keeps and drops the answers a
    /// quiet one does
    pub log_timetable: Option<bool>,
    /// Judge a one-cycle endpoint inside a longer, whole-cycle solid run.
    pub first_cycle_stability: Option<bool>,
    pub final_hand_drops: Option<String>,
    pub fill_start: Option<bool>,
    /// Installs the config's output belt in a one-copy run (build/output_belt.rs)
    pub output_belt: Option<bool>,
    pub window_cycle_ticks: Option<f64>,
    /// Whether the observers work out the game's states: they read only
    pub factorio_states: Option<bool>,
    /// The plan's swings a cycle are the fraction the machines make (`createMadePlan`'s fractional branch)
    pub fractional_swings: Option<bool>,
    /// The checked Takt fallback and the trials of its windows use equal terminal hands.
    pub equal_output_shares: Option<bool>,
    /// In what order the takers of one machine are updated, on both builds of the run (`config::TakerOrder`)
    pub competing_takers_order: Option<OrderedJsonValue>,
    /// End the fill on a complete window cycle for a run observed from its cold start.
    pub align_fill: Option<bool>,
    /// The span is this many window cycles (default 1)
    pub simulate_window_cycles: Option<f64>,
    /// The span is this many ticks, where it is set
    pub observation_ticks: Option<f64>,
    /// Whether the span's transfers are recorded (default true)
    pub record_histories: Option<bool>,
    /// The stock recorder is told after each tick of the span: its series are not kept (not compared), its lane asks are made
    pub machine_stock: Option<bool>,
    /// Which series the stock recorder keeps (`StockDetail`): hand-only and hand/input details make no lane ask
    pub stock_detail: Option<String>,
    /// The fuel each burner machine held over the span (`FuelLevelRecorder`, recording/fuel.rs): recorded where the member
    /// `fuel_levels` is asked too; it only reads, so the run is the same without it
    pub fuel_levels: Option<bool>,
    /// The span stops at a repeated state at a bin boundary (`provenRepeatBin`), with more than one window cycle
    pub detect_repeat: Option<bool>,
    /// With `detect_repeat` and `machine_stock`: where the span stops at its repeat, the stock and the timetable go on for
    /// the repeat after it and one tick more, as a run made for that long records them. A copy of the world makes these
    /// ticks, so every other member is the run's without this option; the stock's `ticks` past `recorded_ticks` are theirs.
    /// Not read with `prove_repeat_cycles`, whose stock ends at the proof
    pub record_next_repeat: Option<bool>,
    /// Count the wake-ups and the inserter counters of the recorded stock (recording/wake_count.rs): the member `wake_count`
    /// of the answer, absent where the recording does not hold what the count reads. Counting only reads the recording
    pub wake_count: Option<crate::recording::wake_count::Request>,
    /// End the span at the first of these bins whose output is off, for a caller that reads only whether the build keeps up.
    /// A span that repeats before that, or at the same tick, ends at its repeat
    pub stop_off_output: Option<StopOffOutput>,
    /// Record exact equality at the existing rounded repeat boundaries.
    pub observe_repeat_proof: Option<bool>,
    /// Certify the span from its ordinary end, up to this many window cycles from its origin.
    pub prove_repeat_cycles: Option<f64>,
    /// Judge whole repeats, stop warm-up on the matching boundary, and size loss holds by the undisturbed orbit.
    pub orbit_judging: Option<bool>,
    /// Skip whole, exact repeats in an unobserved loss cut (default true).
    pub cut_wait_jump: Option<bool>,
    /// A clock of a p/q-tick window cycle runs through the steps of the run too (`runThroughTicks`)
    pub counter_runs_through: Option<bool>,
    /// The lanes' start phases by inserter id (`MovingPickupPhases`), the codec's `{"~map": [[id, [phase, ...]], ...]}`,
    /// seeded on both builds of the run (`config::seed_moving_phases`)
    pub moving_pickup_phases: Option<OrderedJsonValue>,
    /// The loss trials after the run (`disturbanceTrialOf`, execution/loss.rs), as the codec gave them: read by `TrialOptions::parse`
    pub disturbance_trial: Option<OrderedJsonValue>,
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
    /// is asked. Refused by name in a run that is not a planning run
    pub fill_late_output_hands: Option<bool>,
    /// With `fill_late_output_hands`, also run the belt-fed inputs that one window cannot feed on their latch alone
    /// (`RunOptions.belt_inputs_on_latch`): only `true` is asked. Refused by name without `fill_late_output_hands`
    pub belt_inputs_on_latch: Option<bool>,
    /// Hold each output inserter to its planned hands with no slack, and refill the ingredients of the output machines from
    /// below their insertion limit (`RunOptions.exact_output_hands`): only `true` is asked. Refused by name in a run that
    /// is not a planning run
    pub exact_output_hands: Option<bool>,
    /// With `exact_output_hands`, give no machine an output cycle of its own (`RunOptions.one_output_cycle`): only `true`
    /// is asked. Refused by name without `exact_output_hands`
    pub one_output_cycle: Option<bool>,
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
    pub start_stock: Option<BTreeMap<String, MachineStart>>,
    /// What hands hold when the run starts (`RunOptions.start_hands`): by inserter id, item and quantity
    pub start_hands: Option<BTreeMap<String, ItemQuantity>>,
    /// What containers hold when the run starts (`RunOptions.start_containers`): by container id and item
    pub start_containers: Option<BTreeMap<String, Vec<ItemQuantity>>>,
    /// A timeline of the span (`TimelineRecordingOptions`, recording/timeline.rs `Options`): its window cycle where the run states
    /// none, a warm-up of its settle window cycles where more, or of its settle ticks; recorded where the member
    /// `timeline_recording` is asked too
    pub timeline_recording: Option<OrderedJsonValue>,
    /// Pruning is enabled only in a pass that supplies a wait tolerance.
    pub output_swing_wait: Option<u64>,
    pub internal_terminal_swing_count: Option<bool>,
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct ItemQuantity {
    pub item: ItemRef,
    pub quantity: f64,
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct MachineStart {
    pub items: Vec<ItemQuantity>,
    pub crafting_progress: Option<f64>,
    pub bonus_progress: Option<f64>,
}

/// The bins of `RunOptions.stop_off_output`: each of `bin_ticks`, the first from `from_tick` of the span on. One is off where the
/// output inserters drop more than `tolerance` items over or under `expected` in it
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct StopOffOutput {
    pub from_tick: u32,
    pub bin_ticks: std::num::NonZeroU32,
    pub expected: f64,
    pub tolerance: f64,
}

/// `go_on_at` on the wire: the window cycles at whose ends the run is asked (`window_cycles`, as TypeScript's), and
/// `stop_at`, required: the index of the end whose answer is false (every earlier answer true), or null (every answer
/// true)
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct GoOnAt {
    pub window_cycles: Vec<f64>,
    pub stop_at: OrderedJsonValue,
}

/// A ratio on the wire (`Ratio`, entities/traits/ratio.ts): numerator over denominator
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Ratio {
    pub numerator: f64,
    pub denominator: f64,
}

impl RunOptions {
    /// The options' codec text: the undefined marker is an absent member, any other marker is refused
    pub fn parse(text: &str) -> Res<RunOptions> {
        let mut value = OrderedJsonValue::options(text)?;
        if let OrderedJsonValue::Object(o) = &mut value {
            if o.remove("on_context").is_some_and(|v| !matches!(v,OrderedJsonValue::Scalar(Value::Null))) {
                o.insert("align_fill",OrderedJsonValue::Scalar(Value::Bool(true)));
            }
        }
        value.decode().map_err(|e| format!("run option: {}", e.split(", expected").next().unwrap_or_default()))
    }
}

/// The options of a prepare-only request (`Session::prepare_only`), as its codec text gives them; a member not named here
/// is refused by its name
#[derive(serde::Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
pub struct PrepareOptions {
    /// The config with every lane without a consumption a dead end (`withEveryLaneEnd(config, "dead_end")`)
    pub every_lane_dead_end: Option<bool>,
    /// Read with `plan` or `controls` only: the plan's swings a cycle are the fraction the machines make
    pub fractional_swings: Option<bool>,
    /// The core's own plan on the prepare's crafts, as `validateConfig` returns it (`plan_facts`)
    pub plan: Option<bool>,
    /// Adds why a planning run is refused by its controls or before them, where it is (`run::prepare_with_controls`)
    pub controls: Option<bool>,
}

impl PrepareOptions {
    /// The options' codec text: the undefined marker is an absent member
    pub fn parse(text: &str) -> Result<PrepareOptions, String> {
        let value = OrderedJsonValue::options(text)?;
        value.decode().map_err(|e| format!("prepare_only option: {}", e.split(", expected").next().unwrap_or_default()))
    }
}
