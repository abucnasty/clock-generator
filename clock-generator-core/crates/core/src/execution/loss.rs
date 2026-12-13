//! The loss trials of a run (crafting/disturbance-trial.ts `runLossTrials` 808-1127 and the verdict 630-765,
//! crafting/terminal-rate.ts, plan/unclocked-run.ts `disturbanceTrialOf`).
//! A disturbance is data: a switch of gate entries the cut sets and the restore clears, or placements of an
//! excess. The verdict reads the engine's counters. What is not ported is refused by name.
#![forbid(unsafe_code)]

use crate::serialization::json_numbers::{serialize_number, serialize_numbers, serialize_optional_number, serialize_optional_numbers};
use crate::config::{Config, Labels};
#[cfg(test)]
use crate::config;
use crate::copies::LaneRow;
use crate::keys::{self, StateKey};
use crate::plan::{InserterClock, Plan, PlanBuild, PlanInserter};
use crate::world::repeat_key::ExactGuard;
use crate::world::{ContainerKind, ControlKind, Target, World};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

type Res<T> = Result<T, String>;

/// `MAX_LOSS_WINDOW_CYCLES`, `MAX_RECOVERY_WINDOW_CYCLES`, `RECOVERY_HOLD_WINDOW_CYCLES`, `RUN_ON_EXACT_WINDOW_CYCLES`,
/// `MAX_RUN_ON_WINDOW_CYCLES`, `MULTI_CYCLE_HOLD_BINS` (disturbance-trial.ts 215-286)
const MAX_LOSS_WINDOW_CYCLES: f64 = 200.0;
const MAX_RECOVERY_WINDOW_CYCLES: f64 = 40.0;
const RECOVERY_HOLD_WINDOW_CYCLES: f64 = 8.0;
const RUN_ON_EXACT_WINDOW_CYCLES: f64 = 40.0;
const MAX_RUN_ON_WINDOW_CYCLES: f64 = 200.0;
const MULTI_CYCLE_HOLD_BINS: f64 = 2.0;
const QUIET_TICKS_FLOOR: f64 = 3_600.0;
const RECOVERY_TRANSIENT_TICKS: f64 = 48_000.0;
const RECOVERY_HOLD_TICKS: f64 = 24_000.0;
const MIN_TRANSIENT_BINS: usize = 3;
const MIN_HOLD_BINS: usize = 2;
const ORBIT_SEED_MAX_BINS: usize = 64;
const ORBIT_SEED_MAX_TICKS: i64 = 640_000;
pub(crate) const ORBIT_SEED_MIN_BIN_TICKS: i64 = 1_201;
/// `LOSS_PLACES`, `LOSS_SHARES`
const LOSS_PLACES: [f64; 4] = [0.0, 0.25, 0.5, 0.75];
const LOSS_SHARES: [f64; 4] = [0.25, 0.5, 0.75, 1.0];
/// terminal-rate.ts `EPSILON`
const EPSILON: f64 = 1e-9;

/// A place of an excess (`ExcessAt`)
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Place {
    pub machine_id: String,
    pub item: String,
    pub count: f64,
}

/// `DisturbanceTrial`: what is cut (its other members are not read, as in the TypeScript)
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Loss {
    None,
    Supply { item: String },
    Output { item: String },
    Excess { at: Vec<Place> },
}

/// A trial left out by the caller, and the ticks it took to stop
#[derive(Debug, Clone, Deserialize)]
pub struct Skipped {
    pub plan_index: usize,
    pub stopped_after_ticks: Option<f64>,
}

/// `DisturbanceTrialOptions` as a run records them; a member not read is refused by name
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrialOptions {
    /// The option's `loss` as it was given (the outcome echoes it)
    #[serde(skip)]
    pub loss_value: Value,
    pub loss: Loss,
    pub window_cycle_ticks: f64,
    pub expected_output_items: f64,
    pub loss_limit_ticks: Option<f64>,
    #[serde(default)]
    pub skipped_trials: Vec<Skipped>,
    /// The places in the window cycle to cut at, in place of `LOSS_PLACES` (disturbance-trial.ts 853)
    pub places: Option<Vec<f64>>,
    /// Durations as fractions of the measured stop, in caller order. A full share runs until stopped.
    pub shares: Option<Vec<f64>>,
    /// `CopiesOnSharedLanes`: a trial of the copies, its lanes filled by the run (the World's shared lanes)
    pub copies: Option<CopiesOption>,
}

/// The trial's `copies` as a run records it: `{lanes: []}`, the lanes being put in by `runOnSharedLanes` after the seam
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CopiesOption {
    lanes: Vec<Value>,
    output_belt: Option<Value>,
}

/// A lane the copies share, as the trial of the copies holds it: the belt of its row ("belt:<id>") and its item
#[derive(Debug, Clone, PartialEq)]
pub struct SharedEntry {
    pub belt: String,
    pub item: String,
}

/// The lanes a trial of the copies holds (`runOnSharedLanes`' `copies.lanes`, shared-lane-model.ts 458-459): per row in
/// order, its belt and the item of the config belt's lane, beside the shared lane `install_shared_lanes` made of it
pub fn trial_lanes(rows: &[LaneRow], config: &Config) -> Res<Vec<crate::loss::SharedEntry>> {
    rows.iter()
        .map(|row| {
            let belt = config.belts.iter().find(|b| b.id == row.belt_id).ok_or(format!("a row of belt {}, which the config has not", row.belt_id))?;
            let lane = (row.lane as usize).checked_sub(1).and_then(|k| belt.lanes.get(k)).ok_or(format!("Lane {} of belt {} is not in the config", row.lane, row.belt_id))?;
            Ok(crate::loss::SharedEntry { belt: format!("belt:{}", row.belt_id), item: lane.ingredient.clone() })
        })
        .collect()
}

impl TrialOptions {
    pub fn parse(value: &crate::serialization::OrderedJsonValue) -> Res<TrialOptions> {
        let mut v = value.clone();
        v.strip_undefined()?;
        // a null limit is a number to the TypeScript (Math.ceil(null)): refused, not read as absent
        if matches!(v.get("loss_limit_ticks"),Some(crate::serialization::OrderedJsonValue::Scalar(Value::Null))) {
            return Err("disturbance_trial loss_limit_ticks: not a number".into());
        }
        let mut options: TrialOptions =
            v.decode().map_err(|e| format!("disturbance_trial: {}", e.to_string().split(", expected").next().unwrap_or_default()))?;
        options.loss_value = value.get("loss").cloned().map(crate::serialization::OrderedJsonValue::value).ok_or("disturbance_trial: no loss")?;
        if let Some(c) = &options.copies {
            if !c.lanes.is_empty() {
                return Err("disturbance_trial copies: lanes given by the caller (the core takes the run's shared lanes)".into());
            }
            if c.output_belt.is_some() {
                return Err("disturbance_trial copies: an output belt (not ported)".into());
            }
        }
        Ok(options)
    }
}

/// A terminal branch (`TerminalBranch`): the outputs that take from one source and their share
#[derive(Debug, Clone, PartialEq)]
pub struct Branch {
    pub source_id: String,
    pub inserter_ids: Vec<String>,
    pub share_per_window_cycle: f64,
    pub hand: f64,
}

/// What `disturbanceTrialOf` gives `runLossTrials`
#[derive(Debug, Clone, PartialEq)]
pub struct Args {
    pub bin_ticks: i64,
    pub window_cycles: i64,
    pub quiet_ticks: f64,
    pub proof_stride: Option<u64>,
    /// `neverBlockingBranchesOf`: empty where the output is judged exactly
    pub terminal_branches: Vec<Branch>,
    pub clock_counts_one_at: Option<i64>,
    pub start_tick: i64,
    /// The ids of the output inserters or fluid producers the trials count
    pub output_ids: Vec<String>,
    pub fluid_output: bool,
    /// `watched_exports`: the export belts held to their consumption in the bins the output is judged on (execution/exports.rs; the
    /// run puts them in, as they need the game data's item names)
    pub watched_exports: Vec<crate::export::Watched>,
}

/// What a trial's output is judged to have done (`JudgedRecovery`)
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Judged {
    pub recovers: bool,
    #[serde(serialize_with = "serialize_optional_number")]
    pub recovered_after_bins: Option<f64>,
    pub proven: bool,
    #[serde(serialize_with = "serialize_numbers")]
    pub ends_in: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_numbers")]
    pub ends_in_on_the_clock: Option<Vec<f64>>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CopyAfterLoss {
    #[serde(serialize_with = "serialize_number")]
    pub copy: f64,
    pub recovers: bool,
    #[serde(serialize_with = "serialize_numbers")]
    pub ends_in: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_numbers")]
    pub ends_in_on_the_clock: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_number")]
    pub recovered_after_bins: Option<f64>,
}

/// `LossTrial` (one copy)
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Trial {
    #[serde(serialize_with = "serialize_number")]
    pub plan_index: f64,
    #[serde(serialize_with = "serialize_number")]
    pub cut_at: f64,
    #[serde(serialize_with = "serialize_number")]
    pub restore_at: f64,
    pub until_stopped: bool,
    #[serde(serialize_with = "serialize_number")]
    pub loss_ticks: f64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ended_at_limit: bool,
    #[serde(serialize_with = "serialize_number")]
    pub output_during_loss: f64,
    #[serde(serialize_with = "serialize_optional_number")]
    pub stopped_after_ticks: Option<f64>,
    #[serde(serialize_with = "serialize_numbers")]
    pub output_per_bin: Vec<f64>,
    #[serde(flatten)]
    pub judged: Judged,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_optional_number")]
    pub ran_on_bins: Option<f64>,
    /// In a trial of the copies, each copy judged (`CopyAfterLoss`: copy from 1, recovers, ends_in)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copies: Option<Vec<CopyAfterLoss>>,
    /// In a trial of the copies, the part copies whose output is not judged (from 1); empty: absent
    #[serde(skip_serializing_if = "Vec::is_empty", serialize_with = "serialize_numbers")]
    pub copies_not_judged: Vec<f64>,
    /// `judgedWithExports`: the watched exports short in the judged bins (then `recovers` false); empty: absent
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub export_shortfalls: Vec<crate::export::Shortfall>,
}

/// `LossOutcome`
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Outcome {
    pub loss: Value,
    #[serde(serialize_with = "serialize_number")]
    pub bin_ticks: f64,
    #[serde(serialize_with = "serialize_number")]
    pub window_cycles_per_bin: f64,
    #[serde(serialize_with = "serialize_number")]
    pub expected_per_bin: f64,
    pub trials: Vec<Trial>,
    #[serde(serialize_with = "serialize_number")]
    pub planned_trials: f64,
    pub recovers: bool,
    /// None is null; -Infinity where no trial ran and every one recovers (Math.max of none)
    #[serde(serialize_with = "serialize_optional_number")]
    pub recovered_after_bins: Option<f64>,
    #[serde(serialize_with = "serialize_optional_number")]
    pub stopped_after_ticks: Option<f64>,
    #[serde(serialize_with = "serialize_number")]
    pub ticks: f64,
}

/// One gate entry of the switch (`switchOf`): a set a cut puts the item into
#[derive(Debug, Clone, Copy)]
pub(crate) enum Gate {
    ContainerWithheld(usize),
    ContainerRefused(usize),
    BeltWithheld(usize),
    BeltRefused(usize),
    /// A shared lane's entry, closed by the cut (a supply loss in a trial of the copies)
    LaneEntry(usize),
    /// The output belt's infinite end, shut by the cut (an output loss of the item it takes away)
    OutputBeltEnd,
}

/// `itemsCarried` (disturbance-trial.ts 540-546): its `filtered_items` (inserter.ts `carriedItems`: the config's filters,
/// else what its sink takes of what its source gives, the plan's `items`), or without any, what the machine it takes from
/// makes
fn items_carried(b: &PlanBuild, a: &PlanInserter) -> Vec<String> {
    if !a.items.is_empty() {
        return a.items.clone();
    }
    b.machines.iter().find(|m| m.key == a.source).map_or(vec![], |m| m.outputs.iter().map(|o| o.item.clone()).collect())
}

/// `switchOf` (disturbance-trial.ts 559-599; the output belt of one copy: an output loss of
/// the item it takes away shuts its end last, and no belt with a lane of that item refuses it): every belt withholds a supply's
/// item and refuses an output's; every infinity chest withholds a supply's item; the chests the output ends in (some hand
/// drops it there, none takes from them) refuse it. In a trial of the copies a supply loss closes the entry of each shared
/// lane of its item instead, and the belts of those lanes (and their twins) neither withhold nor refuse; the entries
/// close after the sets, as the TypeScript's cut orders them. `b` is the run's cold build (every copy's inserters).
pub(crate) fn switch_of(world: &World, labels: &Labels, b: &PlanBuild, loss: &Loss, copies: Option<&[SharedEntry]>) -> Vec<crate::loss::Gate> {
    let (supply, item) = match loss {
        Loss::Supply { item } => (true, item),
        Loss::Output { item } => (false, item),
        Loss::None | Loss::Excess { .. } => return vec![],
    };
    let entries: Vec<usize> = if supply { copies.unwrap_or_default().iter().enumerate().filter(|(_, e)| e.item == *item).map(|(k, _)| k).collect() } else { vec![] };
    let entry_belt = |k: usize| entries.iter().any(|&e| copies.unwrap_or_default()[e].belt == crate::copies::twin_of(&labels.belts[k]));
    // an output loss of the item the output belt takes away shuts its end; no belt with a lane of the item refuses it
    let index = world.items.iter().position(|i| i == item);
    let output_belt = !supply && index.is_some() && world.belts.output_belt.as_ref().is_some_and(|o| o.ends.item == index);
    let on_output_belt = |k: usize| output_belt && world.belts.belts[k].lanes.iter().any(|&l| Some(world.belts.lanes[l].item) == index);
    let mut gates: Vec<Gate> =
        (0..world.belts.belts.len()).filter(|&k| !entry_belt(k) && !on_output_belt(k)).map(|k| if supply { Gate::BeltWithheld(k) } else { Gate::BeltRefused(k) }).collect();
    for (c, container) in world.containers.iter().enumerate() {
        if supply && matches!(container.kind, ContainerKind::Constant) {
            gates.push(Gate::ContainerWithheld(c));
        }
        let id = &labels.containers[c].0;
        let emptied = b.inserters.iter().any(|a| a.source == *id);
        if !supply && !emptied && b.inserters.iter().any(|a| a.sink == *id && items_carried(b, a).contains(item)) {
            gates.push(Gate::ContainerRefused(c));
        }
    }
    gates.extend(entries.into_iter().map(Gate::LaneEntry));
    if output_belt {
        gates.push(Gate::OutputBeltEnd);
    }
    gates
}

pub(crate) fn set_gates(world: &mut World, gates: &[Gate], item: usize, on: bool) {
    let tick = world.tick;
    for &g in gates {
        let list = match g {
            Gate::LaneEntry(lane) => {
                let lane = &mut world.belts.shared_lanes[lane];
                if on { lane.close_entry(tick) } else { lane.open_entry(tick) }
                continue;
            }
            Gate::OutputBeltEnd => {
                let belt = world.belts.output_belt.as_mut().expect("a gate on the output belt without one");
                if on { belt.shut_infinite_end(tick) } else { belt.open_infinite_end(tick) }
                continue;
            }
            Gate::BeltWithheld(k) => {
                world.belts.belts[k].withheld[item] = on;
                if on {
                    for drill in world.drills.iter().filter(|drill| drill.item == item) {
                        if let crate::world::Target::Belt { belt, lane, .. } = drill.target {
                            if belt == k {
                                world.belts.shared_lanes[lane].clear_produced_stock(tick);
                            }
                        }
                    }
                }
                continue;
            }
            Gate::BeltRefused(k) => {
                world.belts.belts[k].refused[item] = on;
                continue;
            }
            Gate::ContainerWithheld(c) => &mut world.containers[c].withheld,
            Gate::ContainerRefused(c) => &mut world.containers[c].refused,
        };
        if !on {
            list.retain(|&i| i != item);
        } else if !list.contains(&item) {
            list.push(item);
        }
    }
    // a container's gate changes what it takes from a placer: every machine wakes (the wake list);
    // the output belt's end is read by no visit the table skips, told here all the same
    world.machines_changed();
}

/// `localeCompare(b, undefined, { numeric: true })` on ids `<kind>:<number>`: the kind by character, then the number by
/// value (the branch order reaches no result; the argument compare reads it)
fn numeric_order(a: &str, b: &str) -> std::cmp::Ordering {
    let split = |s: &str| s.find(':').and_then(|i| Some((s[..=i].to_string(), s[i + 1..].parse::<u128>().ok()?)));
    match (split(a), split(b)) {
        (Some(x), Some(y)) => x.cmp(&y),
        _ => a.cmp(b),
    }
}

fn matching_counter(control: &ControlKind, window_ticks: f64) -> Option<(i64, i64)> {
    match control {
        ControlKind::Clock { window_cycle_ticks, scale, offset, .. }
            if ((*window_cycle_ticks as f64 / *scale as f64) - window_ticks).abs() < 1e-9 => Some((*window_cycle_ticks, *offset)),
        _ => None,
    }
}

/// Each output of this copy has to be on the trial's clock and count from the same zero.
fn output_counter_zero<'a>(controls: impl Iterator<Item = &'a ControlKind>, window_ticks: f64, bin_ticks: i64) -> Option<i64> {
    let mut starts = controls.map(|control| {
        let (period, offset) = matching_counter(control, window_ticks)?;
        (period == bin_ticks).then(|| (-offset).rem_euclid(bin_ticks))
    });
    let first = starts.next()??;
    starts.all(|start| start == Some(first)).then_some(first)
}

fn max_clock_closed_gap(world: &World) -> f64 {
    let controls = world.inserters.iter().map(|a| &a.control.kind)
        .chain(world.drills.iter().map(|d| &d.control.kind));
    controls.map(|control| match control {
        ControlKind::Clock { window_cycle_ticks, scale, starts, ends, .. } if !starts.is_empty() && *scale > 0 => {
            let last_end = ends[ends.len() - 1].min(window_cycle_ticks - 1);
            let wrap = (window_cycle_ticks - last_end + starts[0] - 1).max(0);
            let gap = starts.iter().skip(1).zip(ends).fold(wrap, |gap, (start, end)| gap.max(start - end - 1));
            let scale = *scale as f64;
            (((gap + 1) as f64 / scale).ceil() + 1.0).min((*window_cycle_ticks as f64 / scale).ceil())
        }
        ControlKind::FloatClock(clock) => clock.period.ceil(),
        _ => 0.0,
    }).fold(0.0, libm::fmaximum)
}

fn quiet_ticks_of(world: &World, window_ticks: f64, clocks: &[InserterClock]) -> f64 {
    let max_own = clocks.iter().filter(|c| c.own_clock).fold(0.0, |m, c| libm::fmaximum(m, c.modulus));
    let mut quiet = window_ticks.ceil();
    if quiet > QUIET_TICKS_FLOOR {
        quiet = libm::fminimum(quiet, libm::fmaximum(QUIET_TICKS_FLOOR, max_clock_closed_gap(world)));
    }
    libm::fmaximum(quiet, max_own)
}

/// `disturbanceTrialOf`'s arguments (unclocked-run.ts 1785-1825) and `neverBlockingBranchesOf` (terminal-rate.ts 53-82)
#[allow(clippy::too_many_arguments)]
pub fn args_of(
    world: &World, config: &Config, plan: &Plan, b: &PlanBuild, labels: &Labels, opts: &TrialOptions,
    exact_window_cycle: Option<crate::fraction::Fraction>, clocks: &[InserterClock], outputs: &[usize],
) -> Res<Args> {
    let w = opts.window_cycle_ticks;
    let (bin_ticks, window_cycles) = if w.fract() == 0.0 {
        (w as i64, 1)
    } else {
        crate::run::subtick_period(w, exact_window_cycle).ok_or(format!("threw: a clock of {w} ticks does not repeat in whole ticks"))?
    };
    let quiet_ticks = quiet_ticks_of(world, w, clocks);
    let proof_stride = crate::run::repeat_bin_on_period(config, w, exact_window_cycle)?.and_then(|(ticks, _)| {
        let s = ticks / bin_ticks as f64;
        (s.fract() == 0.0).then_some(s as u64)
    });
    if world.inserters.iter().any(|a| matches!(a.control.kind, ControlKind::Planned(_) | ControlKind::Latch { .. })) {
        return Err("a loss trial over a latched or planner's control (its key would hold a controls part)".into());
    }
    // clockCountsOneAt (disturbance-trial.ts 685-690): the inserters' clocks of the loss's window cycle
    // (`windowCycleDuration.ticks`: p/q ticks for a clock of q window cycles in p whole ticks, within 1e-9 as the
    // TypeScript compares them), those of the game where there are any; their counts must agree
    let of_the_cycle: Vec<(bool, i64)> = world
        .inserters
        .iter()
        .filter_map(|ins| matching_counter(&ins.control.kind, w).map(|(_, offset)| (ins.control.is_game_clock, offset)))
        .collect();
    let game = of_the_cycle.iter().any(|(g, _)| *g);
    let mut starts: Vec<i64> = of_the_cycle.iter().filter(|(g, _)| *g || !game).map(|(_, offset)| ((-offset) % bin_ticks + bin_ticks) % bin_ticks).collect();
    starts.sort_unstable();
    starts.dedup();
    let clock_counts_one_at = (starts.len() == 1).then(|| starts[0]);
    // neverBlockingBranchesOf: every output inserter drops into an infinity chest (`neverRefuses`) and has a planned share
    let planned = |id: &str| plan.transfers.iter().rev().find(|t| t.entity == id).map(|t| (t.total.to_decimal() * t.stack * plan.recipe_lcm, t.stack));
    let fluid_output = plan.fluid_per_cycle.is_some();
    let output_ids: Vec<String> = if fluid_output { plan.output_machines.clone() }
        else { outputs.iter().map(|&k| labels.inserters[k].0.clone()).collect() };
    let registry_outputs: Vec<&PlanInserter> = b.inserters.iter().filter(|a| output_ids.contains(&a.key)).collect();
    let never_refuses = |sink: &str| labels.containers.iter().position(|(id, _)| id == sink).is_some_and(|c| matches!(world.containers[c].kind, ContainerKind::Constant));
    let mut terminal_branches: Vec<Branch> = Vec::new();
    if !registry_outputs.is_empty() && registry_outputs.iter().all(|a| never_refuses(&a.sink) && planned(&a.key).is_some()) {
        for a in registry_outputs {
            let (share, hand) = planned(&a.key).expect("planned");
            match terminal_branches.iter_mut().find(|br| br.source_id == a.source) {
                Some(br) => {
                    br.inserter_ids.push(a.key.clone());
                    br.share_per_window_cycle += share;
                    br.hand += hand;
                }
                None => terminal_branches.push(Branch { source_id: a.source.clone(), inserter_ids: vec![a.key.clone()], share_per_window_cycle: share, hand }),
            }
        }
        terminal_branches.sort_by(|x, y| numeric_order(&x.source_id, &y.source_id));
    }
    Ok(Args { bin_ticks, window_cycles, quiet_ticks, proof_stride, terminal_branches, clock_counts_one_at, start_tick: world.tick, output_ids, fluid_output, watched_exports: vec![] })
}

/// A branch's rate (`BranchBins` without its bins): its share a bin, the hand it may fall behind by, and whether its sink
/// takes a surplus
#[derive(Debug, Clone, Copy)]
struct Rate {
    share: f64,
    hand: f64,
    surplus: bool,
}

impl Rate {
    /// `aheadLimit`
    fn ahead_limit(self) -> f64 {
        if self.surplus { f64::INFINITY } else { self.hand }
    }

    /// `branchAtRateFrom` (terminal-rate.ts 103-112) over the bins given
    fn holds<'a>(self, bins: impl Iterator<Item = &'a f64>) -> bool {
        let (mut ahead, mut best) = (0.0, 0.0);
        for items in bins {
            ahead += items - self.share;
            if self.surplus {
                best = libm::fmaximum(best, ahead);
            }
            if ahead < best - self.hand - EPSILON || ahead > self.ahead_limit() + EPSILON {
                return false;
            }
        }
        true
    }
}

/// The bins from `from` on (none past the end, as `slice` gives)
fn tail(bins: &[f64], from: usize) -> &[f64] {
    bins.get(from..).unwrap_or(&[])
}

/// `atRateFrom`
fn at_rate_from<B: AsRef<[f64]>>(rates: &[Rate], bins: &[B], from: usize) -> bool {
    rates.iter().zip(bins).all(|(r, b)| r.holds(tail(b.as_ref(), from).iter()))
}

/// `firstBinAtRate` (terminal-rate.ts 123-146)
fn first_bin_at_rate<B: AsRef<[f64]>>(rates: &[Rate], bins: &[B]) -> usize {
    let n = bins.iter().map(|b| b.as_ref().len()).max().unwrap_or(0);
    let mut valid = vec![true; n];
    for (r, b) in rates.iter().zip(bins) {
        let mut prefix = vec![0.0f64; n + 1];
        for index in 0..n {
            prefix[index + 1] = prefix[index] + b.as_ref().get(index).copied().unwrap_or(0.0) - r.share;
        }
        let (mut lowest_after, mut highest_after, mut deepest_fall) = (f64::INFINITY, f64::NEG_INFINITY, 0.0);
        for from in (0..n).rev() {
            lowest_after = libm::fminimum(lowest_after, prefix[from + 1]);
            highest_after = libm::fmaximum(highest_after, prefix[from + 1]);
            deepest_fall = libm::fmaximum(deepest_fall, prefix[from] - lowest_after);
            let off = if r.surplus {
                deepest_fall > r.hand + EPSILON
            } else {
                prefix[from] > lowest_after + r.hand + EPSILON || prefix[from] < highest_after - r.ahead_limit() - EPSILON
            };
            if off {
                valid[from] = false;
            }
        }
    }
    valid.iter().position(|&v| v).unwrap_or(n)
}

/// `cycleAtRate` (terminal-rate.ts 154-161): into a sink that takes a surplus, the cycle judged twice over
fn cycle_at_rate<B: AsRef<[f64]>>(rates: &[Rate], bins: &[B]) -> bool {
    rates.iter().zip(bins).all(|(r, b)| {
        let b = b.as_ref();
        let over = b.iter().fold(0.0, |sum, &items| sum + items) - r.share * b.len() as f64;
        let again = if r.surplus { b } else { &[] };
        r.holds(b.iter().chain(again)) && over > -1.0 && (r.surplus || over < 1.0)
    })
}

/// `judgeRecovery` (disturbance-trial.ts 630-645)
fn judge_recovery(output_per_bin: &[f64], repeats_from: Option<usize>, hold_bins: usize, rates: &[Rate], bins: &[Vec<f64>]) -> Judged {
    let len = output_per_bin.len();
    let ends_in = match repeats_from {
        Some(r) => tail(output_per_bin, r.min(len)).to_vec(),
        None => output_per_bin[len.saturating_sub(hold_bins)..].to_vec(),
    };
    let from = first_bin_at_rate(rates, bins);
    let recovers = !ends_in.is_empty()
        && match repeats_from {
            Some(r) => cycle_at_rate(rates, &bins.iter().map(|b| tail(b, r)).collect::<Vec<_>>()) && from <= r,
            None => len >= hold_bins && from <= len - hold_bins && at_rate_from(rates, bins, len - hold_bins),
        };
    Judged { recovers, recovered_after_bins: recovers.then_some(from as f64), proven: repeats_from.is_some(), ends_in, ends_in_on_the_clock: None }
}

/// `judgedTogether` (disturbance-trial.ts 756-765): one copy as it is judged; more, back where every copy is, after the
/// most bins a copy took, ending in the copies' summed bins of the repeat or the last `hold`
fn judged_together(each: &[Judged], output_per_bin: &[f64], repeats_from: Option<usize>, hold: usize) -> Judged {
    if each.len() == 1 {
        return each[0].clone();
    }
    let recovers = each.iter().all(|j| j.recovers);
    let ends_in = match repeats_from {
        Some(r) => tail(output_per_bin, r),
        None => &output_per_bin[output_per_bin.len().saturating_sub(hold)..],
    };
    Judged {
        recovers,
        recovered_after_bins: recovers.then(|| each.iter().map(|j| j.recovered_after_bins.unwrap_or(f64::NAN)).fold(f64::NEG_INFINITY, libm::fmaximum)),
        proven: repeats_from.is_some(),
        ends_in: ends_in.to_vec(),
        ends_in_on_the_clock: None,
    }
}

/// `repeatOnTheClock` (disturbance-trial.ts 698-704): a branch's repeat counted from the tick the clock counts 1
fn repeat_on_the_clock(starts: &[f64], marks: &[f64], repeats_from: usize) -> Vec<f64> {
    let bins = marks.len();
    let mut window_cycles: Vec<f64> = (repeats_from..bins.saturating_sub(1)).map(|bin| marks[bin + 1] - marks[bin]).collect();
    let last = if bins == 0 { f64::NAN } else { marks[bins - 1] };
    window_cycles.push(starts[bins] - last + marks.get(repeats_from).copied().unwrap_or(f64::NAN) - starts[repeats_from]);
    window_cycles
}

/// `runsOn` (disturbance-trial.ts 332-345)
fn runs_on(repeats_from: Option<usize>, late_after_bins: usize, back_bins: usize, rates: &[Rate], bins: &[Vec<f64>]) -> bool {
    if repeats_from.is_some() || late_after_bins < back_bins || back_bins < 1 {
        return false;
    }
    let before_the_mark: Vec<&[f64]> = bins.iter().map(|b| &b[(late_after_bins - back_bins).min(b.len())..late_after_bins.min(b.len())]).collect();
    first_bin_at_rate(rates, bins) >= late_after_bins && at_rate_from(rates, &before_the_mark, 0)
}

/// `recoveryBinsOf` (disturbance-trial.ts 295-307)
fn recovery_bins_of(window_cycles_per_bin: f64, hold_cycles: f64) -> (usize, usize) {
    let recovery = libm::fmaximum(1.0, (MAX_RECOVERY_WINDOW_CYCLES / window_cycles_per_bin).ceil());
    let hold = libm::fmaximum(1.0, (hold_cycles / window_cycles_per_bin).ceil());
    if window_cycles_per_bin <= 1.0 {
        return (recovery as usize, hold as usize);
    }
    let hold_bins = libm::fmaximum(hold, MULTI_CYCLE_HOLD_BINS);
    (libm::fmaximum(recovery, hold_bins + 1.0) as usize, hold_bins as usize)
}

fn recovery_horizons(window_cycles_per_bin: f64, hold_cycles: f64, bin_ticks: i64) -> (usize, usize, usize) {
    let (base_recovery, base_hold) = recovery_bins_of(window_cycles_per_bin, hold_cycles);
    let base_late = ((MAX_RECOVERY_WINDOW_CYCLES - hold_cycles) / window_cycles_per_bin).floor() as usize;
    if hold_cycles != RECOVERY_HOLD_WINDOW_CYCLES || bin_ticks < ORBIT_SEED_MIN_BIN_TICKS {
        return (base_recovery, base_hold, base_late);
    }
    let hold = base_hold.min(MIN_HOLD_BINS.max((RECOVERY_HOLD_TICKS / bin_ticks as f64).ceil() as usize));
    let transient = MIN_TRANSIENT_BINS.max((RECOVERY_TRANSIENT_TICKS / bin_ticks as f64).ceil() as usize);
    let recovery = base_recovery.min(transient.max(hold) + hold);
    let late = if recovery == base_recovery && hold == base_hold { base_late } else { recovery - hold };
    (recovery, hold, late)
}

#[cfg(test)]
#[test]
fn orbit_loss_hold_scales_with_proof_stride_and_leaves_eight_cycles() {
    assert_eq!(orbit_hold_cycles(1, 2, 2.0), 12.0);
    let (recovery, hold) = recovery_bins_of(2.0, orbit_hold_cycles(6, 2, 2.0));
    assert_eq!((recovery, hold), (20, 12));
    let (recovery, hold) = recovery_bins_of(1.0, orbit_hold_cycles(21, 2, 1.0));
    assert_eq!((recovery, hold), (40, 32));
    assert_eq!(recovery - hold, 8);
}

fn orbit_hold_cycles(cycle_bins: i64, proof_stride: u64, window_cycles_per_bin: f64) -> f64 {
    let proof_wc = proof_stride as f64 * window_cycles_per_bin;
    (cycle_bins as f64 * proof_wc).clamp(12.0, 32.0)
}

fn scout_loss_hold(world: &World, args: &Args) -> Res<(f64, i64)> {
    let Some(stride) = args.proof_stride else { return Ok((RECOVERY_HOLD_WINDOW_CYCLES, 0)); };
    let proof_bin = args.bin_ticks * stride as i64;
    let limit = super::repeat::orbit_seek_ticks(proof_bin, super::run::SIMULATION_BUDGET_TICKS as i64);
    if limit < proof_bin {
        return Ok((RECOVERY_HOLD_WINDOW_CYCLES, 0));
    }
    let mut world = world.clone();
    let mut seen = HashMap::new();
    let mut key = keys::StateKey::default();
    let start = world.tick;
    keys::loss_key_into(&mut world, &mut key)?;
    seen.insert(std::mem::take(&mut key), 0);
    for boundary in 1..=limit / proof_bin {
        for _ in 0..proof_bin {
            crate::step(&mut world)?;
        }
        keys::loss_key_into(&mut world, &mut key)?;
        if let Some(&earlier) = seen.get(&key) {
            return Ok((orbit_hold_cycles(boundary - earlier, stride, args.window_cycles as f64), world.tick - start));
        }
        seen.insert(std::mem::take(&mut key), boundary);
    }
    Ok((RECOVERY_HOLD_WINDOW_CYCLES, world.tick - start))
}

/// `wholeWindowCyclesAfter` (disturbance-trial.ts 314-321)
fn whole_window_cycles_after(elapsed: f64, bin_ticks: f64, window_cycles: f64) -> f64 {
    if elapsed <= 0.0 {
        return 0.0;
    }
    let cycles = (((elapsed - 1.0) * window_cycles) / bin_ticks).floor() + 1.0;
    ((cycles * bin_ticks) / window_cycles).ceil()
}

/// What a trial's recovery has counted so far: the output of the judged copies in every bin, each copy's, the bin of each
/// state keyed, the repeat
struct Recovery {
    output_per_bin: Vec<f64>,
    copies: Vec<CopyBins>,
    by_state: HashMap<keys::StateKey, usize>,
    repeats_from: Option<usize>,
    key: keys::StateKey,
    orbit_boundaries: Option<OrbitBoundaries>,
    seeded_offset: Option<usize>,
    /// `export_per_bin`: each watched export's fillers' drops in every bin
    exports: Vec<Vec<f64>>,
    /// The ticks within a restore bin at which each eligible copy starts a counter cycle.
    counter_order: Vec<(i64, usize)>,
}

/// One copy's count (`CopyBins`): its output and each branch's in every bin, the branches' running totals at each bin's
/// start and at the clock's count of 1 in it
#[derive(Clone, Default)]
struct CopyBins {
    bins: Vec<f64>,
    branches: Vec<Vec<f64>>,
    starts: Vec<Vec<f64>>,
    marks: Vec<Vec<f64>>,
    counter: Option<CounterSample>,
}

#[derive(Default)]
pub(crate) struct OrbitRun<'a> {
    pub seed: Option<&'a UndisturbedOrbit>,
    pub capture: bool,
    pub captured: Option<UndisturbedOrbit>,
}

pub(crate) struct UndisturbedOrbit {
    proof_bin: i64,
    phase_anchor: i64,
    expected_per_bin: f64,
    boundaries: OrbitBoundaries,
    copy_cycle_bins: Vec<Vec<f64>>,
    copy_cycle_branches: Vec<Vec<Vec<f64>>>,
    total_cycle_bins: Vec<f64>,
}

impl UndisturbedOrbit {
    pub(crate) fn heap_bytes(&self) -> usize {
        fn space<T>(items: &Vec<T>) -> usize {
            items.capacity() * std::mem::size_of::<T>()
        }
        self.boundaries.heap_bytes() + space(&self.total_cycle_bins)
            + space(&self.copy_cycle_bins) + self.copy_cycle_bins.iter().map(space).sum::<usize>()
            + space(&self.copy_cycle_branches) + self.copy_cycle_branches.iter().map(|branches| {
                space(branches) + branches.iter().map(space).sum::<usize>()
            }).sum::<usize>()
    }
}

struct OrbitBoundary {
    next_bin: usize,
    exact: ExactGuard,
}

#[derive(Default)]
struct OrbitBoundaries(HashMap<StateKey, Vec<OrbitBoundary>>);

impl OrbitBoundaries {
    fn matching_bin(&self, key: &StateKey, world: &World) -> Option<usize> {
        self.0.get(key)?.iter().find(|sample| sample.exact.matches(world)).map(|sample| sample.next_bin)
    }

    fn record(&mut self, key: &StateKey, world: &World, next_bin: usize) -> Option<usize> {
        let repeat = self.matching_bin(key, world);
        if repeat.is_none() {
            self.0.entry(key.clone()).or_default().push(OrbitBoundary { next_bin, exact: ExactGuard::read(world) });
        }
        repeat
    }

    fn keep_cycle(&mut self, from: usize) {
        self.0.retain(|_, samples| {
            samples.retain_mut(|sample| {
                if sample.next_bin < from {
                    return false;
                }
                sample.next_bin -= from;
                true
            });
            !samples.is_empty()
        });
    }

    fn heap_bytes(&self) -> usize {
        // Include empty buckets and control bytes in the table's footprint.
        let table = 2 * self.0.capacity() * (std::mem::size_of::<(StateKey, Vec<OrbitBoundary>)>() + 1);
        table + self.0.iter().map(|(key, samples)| {
            key.heap_bytes() + samples.capacity() * std::mem::size_of::<OrbitBoundary>()
                + samples.iter().map(|sample| sample.exact.heap_bytes()).sum::<usize>()
        }).sum::<usize>()
    }
}

fn seeded_recovery_start(rates: &[Rate], observed: &[Vec<f64>], cycle: &[Vec<f64>], next_cycle_idx: usize) -> usize {
    let joined: Vec<Vec<f64>> = observed.iter().zip(cycle).map(|(bins, cycle)| {
        let mut joined = Vec::with_capacity(bins.len() + cycle.len());
        joined.extend_from_slice(bins);
        joined.extend_from_slice(&cycle[next_cycle_idx..]);
        joined.extend_from_slice(&cycle[..next_cycle_idx]);
        joined
    }).collect();
    first_bin_at_rate(rates, &joined)
}

fn seeded_judgment(
    r: &Recovery, seed: &UndisturbedOrbit, next_cycle_idx: usize, restore_tick: i64, rates: &[Rate], takes_surplus: bool,
) -> (Vec<Judged>, Judged) {
    let aligned = restore_tick.rem_euclid(seed.proof_bin) == seed.phase_anchor;
    let each: Vec<Judged> = r.copies.iter().enumerate().map(|(g, copy)| {
        let from = if aligned {
            seeded_recovery_start(rates, &copy.branches, &seed.copy_cycle_branches[g], next_cycle_idx)
        } else {
            let mut from = copy.bins.len();
            // The confirmed cycle starts inside the observed bin. At a surplus
            // sink, cumulative ahead cannot carry across those two bin grids.
            if !takes_surplus {
                while from > 0 && rates.iter().zip(&copy.branches).all(|(rate, bins)| rate.holds(bins[from - 1..from].iter())) {
                    from -= 1;
                }
            }
            from
        };
        Judged {
            recovers: true, proven: true, recovered_after_bins: Some(from as f64),
            ends_in: seed.copy_cycle_bins[g].clone(), ends_in_on_the_clock: None,
        }
    }).collect();
    let recovered_after_bins = each.iter().filter_map(|copy| copy.recovered_after_bins).reduce(f64::max);
    let together = Judged {
        recovers: true, proven: true, recovered_after_bins,
        ends_in: seed.total_cycle_bins.clone(), ends_in_on_the_clock: None,
    };
    (each, together)
}

#[derive(Clone)]
struct CounterSample {
    first_boundary_after_ticks: i64,
    marks: Vec<f64>,
}

impl CounterSample {
    fn bins(&self, end: f64) -> Vec<f64> {
        let mut bins: Vec<f64> = self.marks.windows(2).map(|pair| pair[1] - pair[0]).collect();
        // The tick after the final observed tick is a boundary when the first observed tick was a boundary too.
        if self.first_boundary_after_ticks == 0 {
            bins.extend(self.marks.last().map(|last| end - last));
        }
        bins
    }

    fn judge(&self, judged: &mut Judged, end: f64, rate: Rate, hold: usize, bin_ticks: f64) {
        let bins = self.bins(end);
        let counted = judge_recovery(&bins, None, hold, &[rate], std::slice::from_ref(&bins));
        judged.recovers = counted.recovers;
        judged.recovered_after_bins = counted.recovered_after_bins.map(|from| (self.first_boundary_after_ticks as f64 + from * bin_ticks) / bin_ticks);
        judged.ends_in_on_the_clock = Some(counted.ends_in);
    }
}

/// A trial's plan (`LossTrialPlan`): its cut's place, and until the build stopped (restored at the cut's place) or for
/// some ticks
#[derive(Debug, Clone, Copy)]
struct PlanOf {
    cut_at: f64,
    until_stopped: bool,
    loss_ticks: f64,
}

/// The sums a comparison of the loss trials reads after each tick: drops and pickups over every inserter, finished crafts over every
/// machine
pub type TickSums = [f64; 3];

/// A tick of the trials (`SimulationTick.executeForTick`), its sums kept where the caller asked for them
fn step(world: &mut World, series: &mut Option<Vec<TickSums>>) -> Result<(), String> {
    crate::step(world)?;
    if let Some(s) = series {
        let (dropped, picked) = world.inserters.iter().fold((0.0, 0.0), |(d, p), a| (d + a.items_dropped, p + a.items_picked_up));
        s.push([dropped, picked, world.machines.iter().fold(0.0, |f, m| f + m.products_finished as f64)]);
    }
    Ok(())
}

/// `runLossTrials` (disturbance-trial.ts 808-1127), from where the run stands. `tell` is told the
/// points where a segment starts or ends: `loss_start`, `cut`, `quiet`, `restore`, `recovery_start`, `key`, `key_repeat`,
/// `loss_end`. With `record`, the sums after every tick come back beside the outcome. `copies`: the lanes of a trial of
/// the copies, one a shared lane of the World in its order (`CopiesOnSharedLanes.lanes`); None for a trial of one copy.
#[allow(clippy::too_many_arguments)]
pub fn loss_trials(
    world: &mut World,
    labels: &Labels,
    b: &PlanBuild,
    outputs: &[usize],
    opts: &TrialOptions,
    args: &Args,
    copies: Option<&[SharedEntry]>,
    orbit_judging: bool,
    record: bool,
    tell: &mut dyn FnMut(&str, &World),
) -> Res<(Outcome, Option<Vec<TickSums>>)> {
    loss_trials_with_orbit(world, labels, b, outputs, opts, args, copies, orbit_judging, record, tell, &mut OrbitRun::default())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn loss_trials_with_orbit(
    world: &mut World,
    labels: &Labels,
    b: &PlanBuild,
    outputs: &[usize],
    opts: &TrialOptions,
    args: &Args,
    copies: Option<&[SharedEntry]>,
    orbit_judging: bool,
    record: bool,
    tell: &mut dyn FnMut(&str, &World),
    orbit: &mut OrbitRun<'_>,
) -> Res<(Outcome, Option<Vec<TickSums>>)> {
    if copies.is_some_and(|lanes| lanes.len() != world.belts.shared_lanes.len()) {
        return Err("a trial of the copies whose lanes are not the World's shared lanes".into());
    }
    // with any drill, each machine's stock is watched too (`watch_stock`); a drill into a container adds its hold and
    // its chest (`chest_drills`, in the drills' order)
    let watch_stock = !world.drills.is_empty();
    let chest_drills: Vec<(usize, usize)> = world
        .drills
        .iter()
        .enumerate()
        .filter_map(|(d, drill)| match drill.target {
            crate::world::Target::Container { container } => Some((d, container)),
            _ => None,
        })
        .collect();
    let item_of = |name: &str| world.items.iter().position(|i| i == name).ok_or(format!("a loss of {name}, an item the World has no index for"));
    let item = match &opts.loss {
        Loss::Supply { item } | Loss::Output { item } => Some(item_of(item)?),
        _ => None,
    };
    let excess: Vec<(usize, usize, f64)> = match &opts.loss {
        Loss::Excess { at } => at
            .iter()
            .filter_map(|p| labels.machines.iter().position(|m| *m == p.machine_id).map(|m| Ok((m, item_of(&p.item)?, p.count))))
            .collect::<Res<_>>()?,
        _ => vec![],
    };
    let gates = switch_of(world, labels, b, &opts.loss, copies);
    let bin = args.bin_ticks;
    let (bin_f, wc) = (bin as f64, args.window_cycles as f64);
    // into sinks that never block each branch at its rate, its surplus taken; otherwise the output exactly in every bin
    let takes_surplus = !args.terminal_branches.is_empty();
    let (branch_ids, rates): (Vec<&[String]>, Vec<Rate>) = if !takes_surplus {
        (vec![&args.output_ids[..]], vec![Rate { share: opts.expected_output_items * wc, hand: 0.0, surplus: false }])
    } else {
        // branchesScaledTo
        let planned = args.terminal_branches.iter().fold(0.0, |sum, br| sum + br.share_per_window_cycle);
        let scale = planned > 0.0 && (planned - opts.expected_output_items).abs() >= EPSILON;
        args.terminal_branches
            .iter()
            .map(|br| {
                let share = if scale { br.share_per_window_cycle * opts.expected_output_items / planned } else { br.share_per_window_cycle };
                (&br.inserter_ids[..], Rate { share: share * wc, hand: br.hand, surplus: true })
            })
            .unzip()
    };
    // outputsOfCopies: the output inserters as one copy, or in a trial of the copies each copy's twins of them by its number
    // (World order, copies ascending); a copy that holds only some of them is left out and named
    let id_of = |k: usize| if args.fluid_output { &labels.machines[k] } else { &labels.inserters[k].0 };
    let mut groups: Vec<(u64, Vec<usize>)> = Vec::new();
    let mut add = |copy, k| match groups.iter_mut().find(|g| g.0 == copy) {
        Some(g) => g.1.push(k),
        None => groups.push((copy, vec![k])),
    };
    if args.fluid_output {
        for (k, id) in labels.machines.iter().enumerate() {
            let twin = crate::copies::twin_of(id);
            if args.output_ids.contains(&twin) {
                let number: u64 = id.strip_prefix("machine:").and_then(|n| n.parse().ok()).ok_or("a fluid producer without a number")?;
                add(number / crate::copies::COPY_NUMBER_STRIDE, k);
            }
        }
    } else if copies.is_some() {
        for (k, (id, number)) in labels.inserters.iter().enumerate() {
            if args.output_ids.contains(&crate::copies::twin_of(id)) {
                add(number / crate::copies::COPY_NUMBER_STRIDE, k);
            }
        }
    } else {
        groups.push((0, outputs.to_vec()));
    }
    if groups.is_empty() {
        return Err("a trial of the copies with no output inserter (judgedTogether of no copy)".into());
    }
    groups.sort_by_key(|g| g.0);
    let copies_not_judged: Vec<f64> = groups.iter().filter(|g| g.1.len() != args.output_ids.len()).map(|g| g.0 as f64 + 1.0).collect();
    groups.retain(|g| g.1.len() == args.output_ids.len());
    let counter_zeros: Vec<Option<i64>> = groups.iter().map(|(_, outputs)| {
        if takes_surplus || args.fluid_output || opts.loss == Loss::None {
            return None;
        }
        let controls = outputs.iter().map(|&k| &world.inserters[k].control.kind);
        output_counter_zero(controls, opts.window_cycle_ticks, bin)
    }).collect();
    // each copy's members of each branch: its twins of the branch's inserters
    let members: Vec<Vec<Vec<usize>>> =
        groups.iter().map(|g| branch_ids.iter().map(|ids| g.1.iter().copied().filter(|&k| ids.contains(&crate::copies::twin_of(id_of(k)))).collect()).collect()).collect();
    let dropped_of = |world: &World, ks: &[usize]| ks.iter().fold(0.0, |sum, &k| sum + if args.fluid_output {
        world.machines[k].fluid_produced().expect("a fluid target producer")
    } else { world.inserters[k].items_dropped });
    let group_dropped = |world: &World| -> Vec<f64> { groups.iter().map(|g| dropped_of(world, &g.1)).collect() };
    let dropped = |world: &World| group_dropped(world).iter().fold(0.0, |sum, d| sum + d);
    let branch_dropped = |world: &World, g: usize| -> Vec<f64> { members[g].iter().map(|ks| dropped_of(world, ks)).collect() };
    let limit_ticks = opts.loss_limit_ticks.map_or(f64::INFINITY, |l| libm::fmaximum(1.0, l.ceil() - 1.0));
    let max_loss_ticks = libm::fminimum(limit_ticks, (MAX_LOSS_WINDOW_CYCLES * opts.window_cycle_ticks).ceil());
    let (hold_cycles, scout_ticks) = if orbit_judging && opts.loss != Loss::None {
        scout_loss_hold(world, args)?
    } else {
        (RECOVERY_HOLD_WINDOW_CYCLES, 0)
    };
    let (max_recovery_bins, hold_bins, late_after_bins) = recovery_horizons(wc, hold_cycles, bin);
    let max_run_on_bins = (MAX_RUN_ON_WINDOW_CYCLES / wc).floor() as usize;
    let run_on_bins = libm::fmaximum(1.0, (RUN_ON_EXACT_WINDOW_CYCLES / wc).ceil()) as usize;
    let places: &[f64] = opts.places.as_deref().unwrap_or(&LOSS_PLACES);
    let shares = opts.shares.as_deref().unwrap_or(&LOSS_SHARES);
    let at_places = |until_stopped| places.iter().map(|p| PlanOf { cut_at: (p * bin_f).floor(), until_stopped, loss_ticks: 0.0 }).collect();
    let mut plans: Vec<PlanOf> = match &opts.loss {
        Loss::None => vec![PlanOf { cut_at: 0.0, until_stopped: false, loss_ticks: 0.0 }],
        Loss::Excess { .. } => at_places(false),
        _ if shares.contains(&1.0) => at_places(true),
        _ => vec![PlanOf { cut_at: 0.0, until_stopped: true, loss_ticks: 0.0 }],
    };
    let mut part_of_the_way_planned = matches!(opts.loss, Loss::None | Loss::Excess { .. });
    let partial_shares = shares.iter().copied().filter(|&s| s < 1.0);
    let planned_trials = plans.len() as f64 + if part_of_the_way_planned { 0.0 } else { places.len() as f64 * partial_shares.clone().count() as f64 };
    // planPartOfTheWay: the trials that end part of the way, once the last that runs its course is done or left out
    let plan_part_of_the_way = |plans: &mut Vec<PlanOf>, planned: &mut bool, trials: &[Trial], index: usize| {
        if *planned || index != plans.len() - 1 {
            return;
        }
        *planned = true;
        let stops = trials.iter().map(|t| t.stopped_after_ticks).chain(opts.skipped_trials.iter().filter(|s| s.plan_index <= index).map(|s| s.stopped_after_ticks));
        let stops_after_ticks = stops.map(|s| s.unwrap_or(max_loss_ticks)).fold(f64::NEG_INFINITY, libm::fmaximum);
        for share in partial_shares.clone() {
            for &place in places {
                plans.push(PlanOf { cut_at: (place * bin_f).floor(), until_stopped: false, loss_ticks: libm::fmaximum(1.0, (share * stops_after_ticks).ceil()) });
            }
        }
    };

    let start_tick = world.tick;
    let proof_bin = args.proof_stride.filter(|_| bin >= ORBIT_SEED_MIN_BIN_TICKS)
        .and_then(|stride| bin.checked_mul(i64::try_from(stride).ok()?)).filter(|&ticks| ticks > 0);
    let seed = orbit.seed.filter(|seed| {
        matches!(opts.loss, Loss::Supply { .. } | Loss::Output { .. })
            && proof_bin == Some(seed.proof_bin)
            && seed.phase_anchor == start_tick.rem_euclid(seed.proof_bin)
            && seed.copy_cycle_bins.len() == groups.len()
            && seed.expected_per_bin == opts.expected_output_items * wc
    });
    let capture = orbit.capture && opts.loss == Loss::None && proof_bin.is_some();
    let mut series = record.then(Vec::new);
    tell("loss_start", world);
    let run_until_phase = |world: &mut World, series: &mut Option<Vec<TickSums>>, phase: i64| -> Res<()> {
        let wanted = ((phase % bin) + bin) % bin;
        while (world.tick - start_tick) % bin != wanted {
            step(world, series)?;
        }
        Ok(())
    };
    // didSomething (disturbance-trial.ts 902-936): what every inserter moved, every machine finished and progressed, against
    // the last tick asked; the two buffers are swapped
    let (mut current, mut last_seen) = (Vec::new(), Vec::new());
    let mut seen_before = false;
    let mut did_something = |world: &World| -> bool {
        current.clear();
        for a in &world.inserters {
            current.extend([a.items_picked_up, a.items_dropped]);
        }
        for m in &world.machines {
            current.extend([m.products_finished as f64, m.seconds / m.recipe_seconds, m.bonus_progress]);
            if watch_stock {
                // `inventoryState.getTotalQuantity()`: its records summed in their order
                current.push(m.inventory.records.iter().fold(0.0, |sum, r| sum + r.1));
            }
        }
        for &(d, container) in &chest_drills {
            // the drill's held total, then the chest's getCurrentQuantity()
            current.push(world.drills[d].held.records.iter().fold(0.0, |sum, r| sum + r.1));
            current.push(world.containers[container].current_total());
        }
        let changed = !seen_before || current.iter().zip(&last_seen).any(|(a, b)| a != b);
        seen_before = true;
        std::mem::swap(&mut current, &mut last_seen);
        changed
    };
    // countedOnTheClock: the run with nothing cut is judged in its bins only
    let on_the_clock = args.clock_counts_one_at.filter(|_| opts.loss != Loss::None);
    let run_bin = |world: &mut World, series: &mut Option<Vec<TickSums>>, tell: &mut dyn FnMut(&str, &World), r: &mut Recovery| -> Res<()> {
        let before = group_dropped(world);
        let branch_before: Vec<Vec<f64>> = (0..groups.len()).map(|g| branch_dropped(world, g)).collect();
        let exported_before: Vec<f64> = args.watched_exports.iter().map(|w| dropped_of(world, &w.fillers)).collect();
        // a step from tick t runs tick t + 1: the clock counts 1 in the step `mark` of the bin
        let mark = on_the_clock.map_or(-1, |at| ((at - world.tick - 1) % bin + bin) % bin);
        let seed_probe = seed.map(|seed| (seed, (seed.phase_anchor - world.tick - 1).rem_euclid(seed.proof_bin)));
        let mut counter_marks = r.counter_order.iter().peekable();
        for tick in 0..bin {
            if tick == mark {
                for (g, c) in r.copies.iter_mut().enumerate() {
                    c.marks.push(branch_dropped(world, g));
                }
            }
            while let Some(&(_, g)) = counter_marks.next_if(|(at, _)| *at == tick) {
                let counter = r.copies[g].counter.as_mut().expect("a copy with an output counter");
                counter.marks.push(dropped_of(world, &groups[g].1));
            }
            step(world, series)?;
            if let Some((seed, _)) = seed_probe.filter(|&(_, at)| at == tick) {
                keys::loss_key_into(world, &mut r.key)?;
                r.seeded_offset = seed.boundaries.matching_bin(&r.key, world);
                if r.seeded_offset.is_some() {
                    tell("seeded_repeat", world);
                }
            }
        }
        let items: Vec<f64> = group_dropped(world).iter().zip(&before).map(|(after, before)| after - before).collect();
        r.output_per_bin.push(items.iter().fold(0.0, |sum, it| sum + it));
        for (g, (c, before)) in r.copies.iter_mut().zip(branch_before).enumerate() {
            c.bins.push(items[g]);
            for ((bins, after), before) in c.branches.iter_mut().zip(branch_dropped(world, g)).zip(&before) {
                bins.push(after - before);
            }
            if on_the_clock.is_some() {
                c.starts.push(before);
            }
        }
        for ((bins, w), before) in r.exports.iter_mut().zip(&args.watched_exports).zip(&exported_before) {
            bins.push(dropped_of(world, &w.fillers) - before);
        }
        // only boundaries a whole stride apart have every clock standing at the same place
        if let Some(stride) = args.proof_stride {
            let len = r.output_per_bin.len();
            if len as u64 % stride == 0 && r.seeded_offset.is_none() {
                keys::loss_key_into(world, &mut r.key)?;
                r.repeats_from = if let Some(boundaries) = &mut r.orbit_boundaries {
                    boundaries.record(&r.key, world, len)
                } else {
                    r.by_state.insert(r.key.clone(), len)
                };
                tell(if r.repeats_from.is_some() { "key_repeat" } else { "key" }, world);
            }
        }
        Ok(())
    };
    // judgedCopies: each copy judged in its bins, its repeat counted again on the clock (judgedOnTheClock) where its bins
    // are not at the rate; the trial judged together (one copy: as that copy is)
    let judged_run = |world: &World, r: &Recovery, hold: usize| -> (Vec<Judged>, Judged) {
        let each: Vec<Judged> = r
            .copies
            .iter()
            .enumerate()
            .map(|(g, c)| {
                let judged = judge_recovery(&c.bins, r.repeats_from, hold, &rates, &c.branches);
                let (Some(from), Some(_), false) = (r.repeats_from, on_the_clock, judged.recovers) else { return judged };
                let end = branch_dropped(world, g);
                let counted: Vec<Vec<f64>> = (0..rates.len())
                    .map(|k| {
                        let starts: Vec<f64> = c.starts.iter().map(|it| it[k]).chain([end[k]]).collect();
                        repeat_on_the_clock(&starts, &c.marks.iter().map(|it| it[k]).collect::<Vec<_>>(), from)
                    })
                    .collect();
                let window_cycles = (0..counted[0].len()).map(|at| counted.iter().fold(0.0, |sum, b| sum + b[at])).collect();
                let recovers = cycle_at_rate(&rates, &counted);
                Judged { recovers, recovered_after_bins: recovers.then_some(from as f64), ends_in_on_the_clock: Some(window_cycles), ..judged }
            })
            .collect();
        let together = judged_together(&each, &r.output_per_bin, r.repeats_from, hold);
        (each, together)
    };
    let judged_recovery = |world: &World, r: &Recovery, hold: usize, restore_tick: i64| {
        match (seed, r.seeded_offset) {
            (Some(seed), Some(offset)) => seeded_judgment(r, seed, offset, restore_tick, &rates, takes_surplus),
            _ => judged_run(world, r, hold),
        }
    };
    // The exports share the same bins as the output. A seeded cycle has
    // already been checked for this build's exports.
    let export_shortfalls_of = |r: &Recovery, hold: usize, proven: bool| {
        if r.seeded_offset.is_some() {
            return vec![];
        }
        args.watched_exports.iter().zip(&r.exports).filter_map(|(watch, bins)| {
            let from = r.repeats_from.unwrap_or_else(|| bins.len().saturating_sub(hold));
            let judged_bins = tail(bins, from);
            if judged_bins.is_empty() {
                return None;
            }
            crate::export::shortfall_of_bins(watch, judged_bins, bin_f, proven)
        }).collect::<Vec<_>>()
    };
    // binsAtRate: the bins at the rate at the end of the trial so far, of the copy with the fewest
    let bins_at_rate = |r: &Recovery| r.output_per_bin.len() - r.copies.iter().map(|c| first_bin_at_rate(&rates, &c.branches)).max().unwrap_or(0);

    let mut trials: Vec<Trial> = Vec::new();
    let mut index = 0;
    while index < plans.len() {
        if opts.skipped_trials.iter().any(|s| s.plan_index == index) {
            plan_part_of_the_way(&mut plans, &mut part_of_the_way_planned, &trials, index);
            index += 1;
            continue;
        }
        let plan = plans[index];
        let (mut loss_ticks, mut output_during_loss, mut stopped_after_ticks, mut ended_at_limit) = (0.0, 0.0, None, false);
        if let Loss::Excess { .. } = opts.loss {
            run_until_phase(world, &mut series, plan.cut_at as i64)?;
            // placeExcess (disturbance-trial.ts 771-789)
            for &(m, item, count) in excess.iter().filter(|e| !(e.2 <= 0.0)) {
                match world.machines[m].target {
                    Some(Target::Container { container }) => {
                        let room = world.containers[container].accepts_item(item, count);
                        if room > 0.0 {
                            world.containers[container].insert(item, room)?;
                        }
                    }
                    _ => {
                        let inventory = &mut world.machines[m].inventory;
                        inventory.set(item, inventory.get(item) + count);
                    }
                }
            }
        } else if let Some(item) = item {
            run_until_phase(world, &mut series, plan.cut_at as i64)?;
            set_gates(world, &gates, item, true);
            tell("cut", world);
            let cut_tick = world.tick;
            let dropped_at_cut = dropped(world);
            let lasts_ticks = if plan.until_stopped { max_loss_ticks } else { plan.loss_ticks };
            let mut last_done_tick = cut_tick;
            did_something(world);
            while ((world.tick - cut_tick) as f64) < lasts_ticks {
                step(world, &mut series)?;
                if did_something(world) {
                    last_done_tick = world.tick;
                } else if (world.tick - last_done_tick) as f64 >= args.quiet_ticks {
                    if stopped_after_ticks.is_none() {
                        tell("quiet", world);
                    }
                    stopped_after_ticks = Some((last_done_tick - cut_tick) as f64);
                    if plan.until_stopped {
                        break;
                    }
                }
            }
            if plan.until_stopped {
                // back at the cut's place in the window cycle: whole window cycles after the cut, or at the limit first
                let restore_tick = cut_tick as f64 + whole_window_cycles_after((world.tick - cut_tick) as f64, bin_f, wc);
                while (world.tick as f64) < restore_tick && ((world.tick - cut_tick) as f64) < limit_ticks {
                    step(world, &mut series)?;
                }
                ended_at_limit = stopped_after_ticks.is_none() && ((world.tick - cut_tick) as f64) >= limit_ticks;
            }
            loss_ticks = (world.tick - cut_tick) as f64;
            output_during_loss = dropped(world) - dropped_at_cut;
            set_gates(world, &gates, item, false);
            tell("restore", world);
        }
        let restore_tick = world.tick;
        let restore_at = ((restore_tick - start_tick) % bin) as f64;

        let first_observed_tick = world.tick + 1;
        let mut counter_order = Vec::new();
        let copy_bins = counter_zeros.iter().enumerate().map(|(g, zero)| {
            let counter = zero.map(|zero| {
                let first_boundary_after_ticks = (zero - first_observed_tick).rem_euclid(bin);
                counter_order.push((first_boundary_after_ticks, g));
                CounterSample { first_boundary_after_ticks, marks: vec![] }
            });
            CopyBins { branches: vec![vec![]; rates.len()], counter, ..CopyBins::default() }
        }).collect();
        counter_order.sort_unstable();
        let mut r = Recovery {
            output_per_bin: vec![],
            copies: copy_bins,
            by_state: HashMap::new(),
            repeats_from: None,
            key: keys::StateKey::default(),
            orbit_boundaries: capture.then(OrbitBoundaries::default),
            seeded_offset: None,
            exports: vec![vec![]; args.watched_exports.len()],
            counter_order,
        };
        if args.proof_stride.is_some() {
            keys::loss_key_into(world, &mut r.key)?;
            tell("recovery_start", world);
            if let Some(boundaries) = &mut r.orbit_boundaries {
                boundaries.record(&r.key, world, 0);
            } else {
                r.by_state.insert(std::mem::take(&mut r.key), 0);
            }
        }
        while r.output_per_bin.len() < max_recovery_bins && r.repeats_from.is_none() && r.seeded_offset.is_none() {
            run_bin(world, &mut series, tell, &mut r)?;
        }
        let (mut each, mut judged) = judged_recovery(world, &r, hold_bins, restore_tick);
        let window_bins = r.output_per_bin.len();
        let mut judged_hold_bins = hold_bins;
        // a trial short late in its window runs on where every copy not back is short late
        if !judged.recovers
            && window_bins < max_run_on_bins
            && each.iter().zip(&r.copies).all(|(j, c)| j.recovers || runs_on(r.repeats_from, late_after_bins, hold_bins, &rates, &c.branches))
        {
            while r.output_per_bin.len() < max_run_on_bins && r.repeats_from.is_none() && r.seeded_offset.is_none()
                && bins_at_rate(&r) < run_on_bins
            {
                run_bin(world, &mut series, tell, &mut r)?;
            }
            judged_hold_bins = run_on_bins;
            (each, judged) = judged_recovery(world, &r, run_on_bins, restore_tick);
        }
        // in a trial of the copies, one not back runs on until the state, lanes included, repeats, or to the most bins
        if copies.is_some() && !judged.recovers && r.repeats_from.is_none() && r.output_per_bin.len() < max_run_on_bins {
            while r.output_per_bin.len() < max_run_on_bins && r.repeats_from.is_none() && r.seeded_offset.is_none() {
                run_bin(world, &mut series, tell, &mut r)?;
            }
            if r.repeats_from.is_none() {
                judged_hold_bins = run_on_bins;
            }
            (each, judged) = judged_recovery(world, &r, judged_hold_bins, restore_tick);
        }
        let ran_on_bins = r.output_per_bin.len() - window_bins;
        // Use adjacent observed counter boundaries only after the ordinary observation and judgment have finished.
        if !judged.proven && !judged.recovers && !r.counter_order.is_empty() {
            for (g, (copy, result)) in r.copies.iter().zip(&mut each).enumerate() {
                if result.recovers {
                    continue;
                }
                if let Some(counter) = &copy.counter {
                    counter.judge(result, dropped_of(world, &groups[g].1), rates[0], judged_hold_bins, bin_f);
                }
            }
            judged = judged_together(&each, &r.output_per_bin, r.repeats_from, judged_hold_bins);
        }
        // an excess has to cost the build nothing: at its expected output from the first window cycle on
        if matches!(opts.loss, Loss::Excess { .. }) && judged.recovers && judged.recovered_after_bins != Some(0.0) {
            judged = Judged { recovers: false, recovered_after_bins: None, ..judged };
        }
        let export_shortfalls = export_shortfalls_of(&r, judged_hold_bins, judged.proven);
        if !export_shortfalls.is_empty() {
            judged = Judged { recovers: false, recovered_after_bins: None, ..judged };
        }
        let recovers = judged.recovers;
        let reported_bins = r.output_per_bin.len();
        if let Some(proof_bin) = proof_bin.filter(|_| capture && recovers) {
            // Extending the undisturbed observation can prove a cycle for the
            // next request. The verdict and bins above belong to this trial.
            if reported_bins == max_recovery_bins && r.repeats_from.is_none() {
                let limit = ORBIT_SEED_MAX_BINS.min((ORBIT_SEED_MAX_TICKS / proof_bin) as usize);
                while r.output_per_bin.len() < limit && r.repeats_from.is_none() {
                    run_bin(world, &mut series, tell, &mut r)?;
                }
            }
            if let Some(from) = r.repeats_from.filter(|&from| {
                r.copies.iter().all(|c| cycle_at_rate(&rates, &c.branches.iter().map(|b| tail(b, from)).collect::<Vec<_>>()))
                    && export_shortfalls_of(&r, 0, true).is_empty()
            }) {
                let mut boundaries = r.orbit_boundaries.take().expect("captured boundaries");
                boundaries.keep_cycle(from);
                orbit.captured = Some(UndisturbedOrbit {
                    proof_bin, phase_anchor: start_tick.rem_euclid(proof_bin),
                    expected_per_bin: opts.expected_output_items * wc, boundaries,
                    copy_cycle_bins: r.copies.iter().map(|c| tail(&c.bins, from).to_vec()).collect(),
                    copy_cycle_branches: r.copies.iter().map(|c| c.branches.iter().map(|b| tail(b, from).to_vec()).collect()).collect(),
                    total_cycle_bins: tail(&r.output_per_bin, from).to_vec(),
                });
            }
            r.output_per_bin.truncate(reported_bins);
        }
        trials.push(Trial {
            plan_index: index as f64,
            cut_at: plan.cut_at,
            restore_at,
            until_stopped: plan.until_stopped,
            loss_ticks,
            ended_at_limit,
            output_during_loss,
            stopped_after_ticks,
            output_per_bin: r.output_per_bin,
            judged,
            ran_on_bins: (ran_on_bins > 0).then_some(ran_on_bins as f64),
            copies: copies.map(|_| groups.iter().zip(each).map(|(g, j)| {
                let sampled = !j.proven && j.ends_in_on_the_clock.is_some();
                CopyAfterLoss {
                    copy: g.0 as f64 + 1.0, recovers: j.recovers, ends_in: j.ends_in,
                    ends_in_on_the_clock: j.ends_in_on_the_clock.filter(|_| sampled),
                    recovered_after_bins: j.recovered_after_bins.filter(|_| sampled),
                }
            }).collect()),
            copies_not_judged: copies_not_judged.clone(),
            export_shortfalls,
        });
        if !recovers {
            break;
        }
        plan_part_of_the_way(&mut plans, &mut part_of_the_way_planned, &trials, index);
        index += 1;
    }
    tell("loss_end", world);

    let recovers = trials.iter().all(|t| t.judged.recovers);
    let ran_their_course: Vec<&Trial> = trials.iter().filter(|t| t.until_stopped).collect();
    let never_stopped = ran_their_course.iter().any(|t| t.stopped_after_ticks.is_none());
    let outcome = Outcome {
        loss: opts.loss_value.clone(),
        bin_ticks: bin_f,
        window_cycles_per_bin: wc,
        expected_per_bin: opts.expected_output_items * wc,
        recovered_after_bins: recovers.then(|| trials.iter().map(|t| t.judged.recovered_after_bins.unwrap_or(0.0)).fold(f64::NEG_INFINITY, libm::fmaximum)),
        stopped_after_ticks: (!never_stopped).then(|| ran_their_course.iter().map(|t| t.stopped_after_ticks.unwrap_or(0.0)).fold(0.0, libm::fmaximum)),
        trials,
        planned_trials,
        recovers,
        ticks: (world.tick - start_tick + scout_ticks) as f64,
    };
    Ok((outcome, series))
}

/// The ticks the loss trials ran and the pickups counted before them, for the run's fields; the counters that feed the
/// histories are taken off the World first (`detachHistoryObservers`)
pub fn detach_history(world: &mut World) -> u64 {
    world.transfers = None;
    world.leads.take().map_or(0, |l| l.given)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run::{ClockResult, Members, RunInput, RunOptions, clock_run};
    use serde_json::json;

    const EXACT: Rate = Rate { share: 10.0, hand: 0.0, surplus: false };

    #[test]
    fn phase_aligned_seed_uses_the_next_bin_of_a_two_bin_cycle() {
        let rates = [Rate { share: 15.0, hand: 5.0, surplus: true }];
        let observed = [vec![10.0]];
        let cycle = [vec![10.0, 20.0]];
        let next_cycle_idx = 1;
        // The step ended bin 0 just before the 20 bin. Skipping the 20
        // gives two consecutive 10 bins, making the first appear unrecovered.
        assert_eq!(seeded_recovery_start(&rates, &observed, &cycle, next_cycle_idx), 0);
    }

    #[test]
    fn long_quiet_wait_allows_wraparound_gaps_without_padding_dense_clocks() {
        gear_loss(|_| {}, &mut |name, world| {
            if name != "loss_start" {
                return;
            }
            let mut world = world.clone();
            let clock = |period, scale, starts, ends| ControlKind::Clock {
                window_cycle_ticks: period, scale, starts, ends, offset: 0, dark_until: 0, memo: Default::default(),
            };
            for a in &mut world.inserters {
                a.control.kind = clock(10648, 1, vec![0, 2662, 5324, 7986], vec![1330, 3992, 6654, 9316]);
            }
            assert_eq!(quiet_ticks_of(&world, 1200.0, &[]), 1200.0);
            assert_eq!(quiet_ticks_of(&world, 3599.25, &[]), 3600.0);
            let quiet = quiet_ticks_of(&world, 10648.0, &[]);
            assert_eq!(quiet, 3600.0);
            let cut_tick = 2662.0;
            let full = whole_window_cycles_after(1904.0 + quiet, 10648.0, 1.0);
            assert_eq!(full, 10648.0);
            assert_eq!((cut_tick + full) % 10648.0, cut_tick);
            assert!(LOSS_SHARES[..3].iter().all(|share| (share * 1904.0).ceil() < full));

            world.inserters[0].control.kind = clock(72000, 2, vec![2000], vec![4000]);
            assert_eq!(quiet_ticks_of(&world, 36000.0, &[]), 35001.0);
        }).unwrap();
    }

    #[test]
    fn tick_bounded_recovery_keeps_transient_headroom_and_runs_on_for_late_shortfalls() {
        for (wc, ticks, horizons) in [
            (1.0, 24, (40, 8, 32)),
            (1.0, 1500, (40, 8, 32)),
            (13.0, 11520, (4, 2, 2)),
            (23.0, 12672, (3, 2, 1)),
            (1.0, 10648, (8, 3, 5)),
            (1.0, 36000, (5, 2, 3)),
        ] {
            assert_eq!(recovery_horizons(wc, RECOVERY_HOLD_WINDOW_CYCLES, ticks), horizons);
        }
        let (max, hold, late) = recovery_horizons(1.0, RECOVERY_HOLD_WINDOW_CYCLES, 10648);
        let back = [0.0, 0.0, 0.0, 0.0, 10.0, 10.0, 10.0, 10.0];
        assert!(restore_judgment(&back[..max], hold).recovers);
        let late_drop = [0.0, 0.0, 10.0, 10.0, 10.0, 9.0, 9.0, 9.0];
        assert!(!restore_judgment(&late_drop[..max], hold).recovers);
        assert!(runs_on(None, late, hold, &[EXACT], &[late_drop[..max].to_vec()]));
        let ran_on = [late_drop.as_slice(), &[9.0; 192]].concat();
        assert!(!restore_judgment(&ran_on, RUN_ON_EXACT_WINDOW_CYCLES as usize).recovers);
    }

    #[test]
    fn orbit_rejects_rounded_bonus_payout_straddle() {
        gear_loss(|_| {}, &mut |name, world| {
            if name != "loss_start" {
                return;
            }
            let mut world = world.clone();
            world.machines[0].bonus_progress = 0.9999999989;
            let mut before = keys::StateKey::default();
            keys::loss_key_into(&mut world, &mut before).unwrap();
            let mut boundaries = OrbitBoundaries::default();
            boundaries.record(&before, &world, 0);
            world.machines[0].bonus_progress += 5e-16;
            assert_eq!(boundaries.matching_bin(&before, &world), Some(0));
            world.machines[0].bonus_progress = 0.9999999991;
            let mut after = keys::StateKey::default();
            keys::loss_key_into(&mut world, &mut after).unwrap();
            assert_eq!(before, after, "the rounded key alone cannot distinguish the next payout");
            assert_eq!(boundaries.matching_bin(&after, &world), None);
            world.machines[0].bonus_progress = 0.9999999989;
            let inventory = &mut world.machines[0].inventory;
            inventory.set(0, inventory.get(0) + 1.0);
            keys::loss_key_into(&mut world, &mut after).unwrap();
            assert_eq!(boundaries.matching_bin(&after, &world), None);
        }).unwrap();
    }

    #[test]
    fn exact_guard_accepts_measured_orbit_drift_and_rejects_a_nanounit_difference() {
        gear_loss(|_| {}, &mut |name, world| {
            if name != "loss_start" {
                return;
            }
            let mut world = world.clone();
            // Measured on 960/11: an undisturbed 55-bin repeat moved bonus progress by 3.908e-12.
            world.machines[0].bonus_progress = 0.9926800000007849;
            let guard = ExactGuard::read(&world);
            world.machines[0].bonus_progress = 0.9926800000046929;
            assert!(guard.matches(&world), "floating-point drift around one orbit is the same state");
            // Far from the payout threshold, so only the tolerance can reject it.
            world.machines[0].bonus_progress = 0.99268;
            let guard = ExactGuard::read(&world);
            world.machines[0].bonus_progress = 0.99268 + 1e-9;
            assert!(!guard.matches(&world), "a difference of 1e-9 is a different state");
        }).unwrap();
    }

    fn restore_judgment(bins: &[f64], hold: usize) -> Judged {
        judge_recovery(bins, None, hold, &[EXACT], &[bins.to_vec()])
    }

    #[test]
    fn a_sample_counts_consecutive_observed_boundaries_and_only_an_aligned_endpoint() {
        let sample = CounterSample { first_boundary_after_ticks: 2, marks: vec![2.0, 10.0, 20.0, 30.0] };
        assert_eq!(sample.bins(38.0), [8.0, 10.0, 10.0]);
        let aligned = CounterSample { first_boundary_after_ticks: 0, marks: vec![0.0, 8.0, 18.0, 28.0] };
        assert_eq!(aligned.bins(38.0), [8.0, 10.0, 10.0, 10.0]);

        let mut judged = restore_judgment(&[7.0, 11.0, 9.0, 11.0], 2);
        sample.judge(&mut judged, 38.0, EXACT, 2, 10.0);
        assert_eq!(judged.recovered_after_bins, Some(1.2));
        assert_eq!(judged.ends_in, [9.0, 11.0]);
        assert_eq!(judged.ends_in_on_the_clock, Some(vec![10.0, 10.0]));
        assert!(!judged.proven);

        sample.judge(&mut judged, 38.0, EXACT, 3, 10.0);
        assert!(!judged.recovers);
        sample.judge(&mut judged, 38.0, EXACT, 4, 10.0);
        assert!(!judged.recovers);
    }

    #[test]
    fn sampled_copies_can_recover_at_different_zeros_but_cannot_cancel_shortfalls() {
        let mut first = restore_judgment(&[7.0, 11.0, 9.0, 11.0], 3);
        let mut second = first.clone();
        let early = CounterSample { first_boundary_after_ticks: 2, marks: vec![2.0, 12.0, 22.0, 32.0] };
        let late = CounterSample { first_boundary_after_ticks: 6, marks: vec![4.0, 14.0, 24.0, 34.0] };
        early.judge(&mut first, 38.0, EXACT, 3, 10.0);
        late.judge(&mut second, 38.0, EXACT, 3, 10.0);
        let combined = judged_together(&[first, second], &[14.0, 22.0, 18.0, 22.0], None, 3);
        assert_eq!(combined.recovered_after_bins, Some(0.6));
        assert_eq!(combined.ends_in, [22.0, 18.0, 22.0]);

        let mut short = restore_judgment(&[7.0, 11.0, 9.0, 11.0], 3);
        let mut long = restore_judgment(&[13.0, 9.0, 11.0, 9.0], 3);
        let under = CounterSample { first_boundary_after_ticks: 2, marks: vec![2.0, 11.0, 20.0, 29.0] };
        let over = CounterSample { first_boundary_after_ticks: 2, marks: vec![2.0, 13.0, 24.0, 35.0] };
        under.judge(&mut short, 38.0, EXACT, 3, 10.0);
        over.judge(&mut long, 42.0, EXACT, 3, 10.0);
        assert!(!short.recovers && !long.recovers);
        assert!(!judged_together(&[short.clone(), long], &[20.0; 4], None, 3).recovers);

        let alternating = CounterSample { first_boundary_after_ticks: 2, marks: vec![2.0, 11.0, 22.0, 31.0, 42.0] };
        alternating.judge(&mut short, 48.0, EXACT, 4, 10.0);
        assert_eq!(short.ends_in_on_the_clock, Some(vec![9.0, 11.0, 9.0, 11.0]));
        assert!(!short.recovers);
    }

    #[test]
    fn each_output_must_agree_on_zero_over_the_verified_whole_tick_subtick_period() {
        let clock = |ticks, scale, offset| ControlKind::Clock {
            window_cycle_ticks: ticks, scale, offset, starts: vec![], ends: vec![], dark_until: 0, memo: Default::default(),
        };
        let first = clock(105, 4, -55);
        let next = clock(105, 4, -160);
        let other = clock(105, 4, -56);
        assert_eq!(output_counter_zero([&first, &next].into_iter(), 26.25, 105), Some(55));
        assert_eq!(output_counter_zero([&first, &other].into_iter(), 26.25, 105), None);
        assert_eq!(output_counter_zero([&first, &ControlKind::Always].into_iter(), 26.25, 105), None);
        assert_eq!(output_counter_zero([&first, &clock(210, 8, -55)].into_iter(), 26.25, 105), None);
        assert_eq!(output_counter_zero(std::iter::empty(), 26.25, 105), None);
    }

    fn gear_loss(change: impl FnOnce(&mut Value), observe: crate::run::Reader<'_>) -> Res<ClockResult> {
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        change(&mut request["options"]);
        let config = config::parse_config(&request["config"].to_string()).unwrap();
        let options = RunOptions::parse(&request["options"].to_string()).unwrap();
        let radius = config::RadiusTable::builtin();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None,
            loss_series: false, members: Members::default(), copies: None };
        clock_run(&input, Some(observe))
    }

    #[test]
    fn fractional_loss_uses_the_verified_bin_and_measures_partial_shares_at_phase_zero() {
        let run = gear_loss(|o| {
            o["disturbance_trial"]["places"] = json!([0.75, 0.25]);
            o["disturbance_trial"]["shares"] = json!([0.75, 0.25]);
        }, &mut |_, _| {}).unwrap();
        let ClockResult::Run(run) = run else {panic!("expected a clock run")};
        let args = run.loss_args.unwrap();
        assert_eq!((args.bin_ticks, args.window_cycles, args.quiet_ticks, args.proof_stride, args.clock_counts_one_at),
            (105, 4, 27.0, Some(1), Some(55)));
        let loss = run.fields.disturbance_trial.unwrap();
        assert_eq!(loss.planned_trials, 5.0);
        let directives: Vec<_> = loss.trials.iter().map(|t| (t.plan_index, t.cut_at, t.until_stopped, t.loss_ticks)).collect();
        assert_eq!(directives, [(0.0, 0.0, true, 53.0), (1.0, 78.0, false, 6.0), (2.0, 26.0, false, 6.0),
            (3.0, 78.0, false, 2.0), (4.0, 26.0, false, 2.0)]);
    }

    #[test]
    fn an_explicit_fractional_loss_must_match_the_nested_trial_period_before_preparing() {
        for outer in [None, Some(26.25)] {
            let result = gear_loss(|o| {
                if let Some(w) = outer { o["window_cycle_ticks"] = json!(w); }
                o["disturbance_trial"]["window_cycle_ticks"] = json!(26.5);
            }, &mut |stage, _| panic!("a mismatched trial reached {stage}"));
            assert_eq!(result.err().as_deref(), Some("a loss trial on a window cycle that is not whole under an exact_window_cycle (not ported)"));
        }
    }
}
