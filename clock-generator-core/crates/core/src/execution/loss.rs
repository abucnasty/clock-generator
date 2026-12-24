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
use crate::keys;
use crate::plan::{InserterClock, Plan, PlanBuild, PlanInserter};
use crate::world::{ContainerKind, ControlKind, Target, World};
use serde::Deserialize;
use serde_json::Value;
use crate::hash::FxHashMap;

use super::repeat_certificate::{ThresholdMargins, PairObservations, RepeatEvidence};
use super::repeat_ledger::{check_fork_step, ForkReason, RepeatProof};

#[path = "loss_continuation.rs"]
pub mod continuation;
#[path = "loss_failure.rs"]
mod failure;

type Res<T> = Result<T, String>;

/// `MAX_LOSS_WINDOW_CYCLES`, `MAX_RECOVERY_WINDOW_CYCLES`, `RECOVERY_HOLD_WINDOW_CYCLES`, `RUN_ON_EXACT_WINDOW_CYCLES`,
/// `MAX_RUN_ON_WINDOW_CYCLES`, `MULTI_CYCLE_HOLD_BINS` (disturbance-trial.ts 215-286)
const MAX_LOSS_WINDOW_CYCLES: f64 = 200.0;
/// A build that never stops without the item (a machine beside it goes on) has no more to dry out or fill up after this many
/// ticks, and `MIN_MAX_LOSS_WINDOW_CYCLES`
const MAX_LOSS_TICKS: f64 = 48_000.0;
const MIN_MAX_LOSS_WINDOW_CYCLES: f64 = 10.0;
const MAX_RECOVERY_WINDOW_CYCLES: f64 = 40.0;
const RECOVERY_HOLD_WINDOW_CYCLES: f64 = 8.0;
const RUN_ON_EXACT_WINDOW_CYCLES: f64 = 40.0;
const MAX_RUN_ON_WINDOW_CYCLES: f64 = 200.0;
const MULTI_CYCLE_HOLD_BINS: f64 = 2.0;
/// A trial whose state does not repeat ends once it has been at its expected output for this long without a break: the
/// ticks, in no fewer than the first and no more than the second count of window cycles. A build that falls short later
/// than this was seen on clocks of up to 1920 ticks, not on longer ones.
const SETTLED_TICKS: f64 = 48_000.0;
const SETTLED_WINDOW_CYCLES: (f64, f64) = (4.0, 40.0);
/// `LOSS_PLACES`, `LOSS_SHARES`
const LOSS_PLACES: [f64; 4] = [0.0, 0.25, 0.5, 0.75];
const LOSS_SHARES: [f64; 4] = [0.25, 0.5, 0.75, 1.0];
/// terminal-rate.ts `EPSILON`
const EPSILON: f64 = 1e-9;

/// A place of an excess (`ExcessAt`)
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Place {
    pub machine_id: String,
    pub item: crate::ItemRef,
    pub count: f64,
}

/// `DisturbanceTrial`: what is cut (its other members are not read, as in the TypeScript)
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Loss {
    None,
    Supply { item: crate::ItemRef },
    Output { item: crate::ItemRef },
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
    pub observe_repeat_proof: Option<bool>,
    pub recover_to_certificate: Option<RecoveryPrice>,
    #[serde(default)]
    pub skipped_trials: Vec<Skipped>,
    /// The places in the window cycle to cut at, in place of `LOSS_PLACES` (disturbance-trial.ts 853)
    pub places: Option<Vec<f64>>,
    /// Durations as fractions of the measured stop, in caller order. A full share runs until stopped.
    pub shares: Option<Vec<f64>>,
    /// `CopiesOnSharedLanes`: a trial of the copies, its lanes filled by the run (the World's shared lanes)
    pub copies: Option<CopiesOption>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecoveryPrice {
    cap_bins: usize,
    #[serde(default)]
    pilot: bool,
    trials: Option<Vec<usize>>,
}

/// The trial's `copies` as a run records it: `{lanes: []}`, the lanes being put in by `runOnSharedLanes` after the seam
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CopiesOption {
    lanes: Vec<Value>,
    output_belt: Option<Value>,
    /// The caller placed the takers of a shared lane by the config's array order: a partial copy is then not judged
    #[serde(default)]
    membership_assumed: Option<bool>,
}

/// A lane the copies share, as the trial of the copies holds it: the belt of its row ("belt:<id>"), belt_id, lane and its item
#[derive(Debug, Clone, PartialEq)]
pub struct SharedEntry {
    pub belt: String,
    pub belt_id: u64,
    pub lane: u8,
    pub item: crate::ItemRef,
}

/// The lanes a trial of the copies holds (`runOnSharedLanes`' `copies.lanes`, shared-lane-model.ts 458-459): per row in
/// order, its belt and the item of the config belt's lane, beside the shared lane `install_shared_lanes` made of it
pub fn trial_lanes(rows: &[LaneRow], config: &Config) -> Res<Vec<crate::loss::SharedEntry>> {
    rows.iter()
        .map(|row| {
            let belt = config.belts.iter().find(|b| b.id == row.belt_id).ok_or(format!("a row of belt {}, which the config has not", row.belt_id))?;
            let lane = (row.lane as usize).checked_sub(1).and_then(|k| belt.lanes.get(k)).ok_or(format!("Lane {} of belt {} is not in the config", row.lane, row.belt_id))?;
            Ok(crate::loss::SharedEntry {
                belt: format!("belt:{}", row.belt_id),
                belt_id: row.belt_id,
                lane: row.lane,
                item: lane.ingredient.clone().ok_or("shared lane has no item")?,
            })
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
    /// Each output inserter of `output_ids` as a partial copy's share is made from it; empty for a fluid output
    pub output_arms: Vec<OutputArm>,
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
    /// A partial copy (one that holds only some of the output inserters): what it was judged at; absent on a full copy
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part: Option<PartCopy>,
}

/// What a partial copy was judged at: its output inserters, and each part of a branch it holds at its share
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PartCopy {
    /// The output inserters it holds, by the ids of the config's own (copy 1's) twins, in the World's order
    pub outputs: Vec<String>,
    /// Its target a bin: its parts' summed
    #[serde(serialize_with = "serialize_number")]
    pub expected_per_bin: f64,
    pub shares: Vec<PartShare>,
    /// The branches (by source; "output" where the output is judged exactly) none of its arms belong to: not judged for it
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub absent_branches: Vec<String>,
}

impl PartCopy {
    /// Its heap, as a saved answer (`Outcome::clone_bytes`) counts it
    pub(crate) fn heap_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        let strings = |of: &[String]| slice_bytes(of) + of.iter().map(String::len).sum::<usize>();
        strings(&self.outputs) + strings(&self.absent_branches) + slice_bytes(&self.shares) + self.shares.iter()
            .map(|part| part.branch.len() + part.sink.len() + part.product.len() + strings(&part.arms)).sum::<usize>()
    }
}

/// One part of a partial copy: the arms of one branch that drop one product into one sink, held to their share of it
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PartShare {
    pub branch: String,
    pub sink: String,
    pub product: String,
    pub arms: Vec<String>,
    /// The planned items these arms carry over the branch's, frozen from the plan before the loss
    #[serde(serialize_with = "serialize_number")]
    pub share: f64,
    /// The branch's target a bin times `share`
    #[serde(serialize_with = "serialize_number")]
    pub per_bin: f64,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_proof: Option<super::repeat_ledger::RepeatProof>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_witness: Option<Box<super::return_witness::ReturnWitness>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priced_repeat: Option<PricedRecovery>,
    /// In a trial of the copies, each copy judged (`CopyAfterLoss`: copy from 1, recovers, ends_in)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copies: Option<Vec<CopyAfterLoss>>,
    /// In a trial of the copies, the part copies whose output is not judged (from 1); empty: absent
    #[serde(skip_serializing_if = "Vec::is_empty", serialize_with = "serialize_numbers")]
    pub copies_not_judged: Vec<f64>,
    /// Each of `copies_not_judged` with why; empty: absent
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub copies_not_judged_reasons: Vec<CopyNotJudged>,
    /// `judgedWithExports`: the watched exports short in the judged bins (then `recovers` false); empty: absent
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub export_shortfalls: Vec<crate::export::Shortfall>,
    /// What the build held where the trial does not recover; absent in a run that only counts or prices trials
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<Box<failure::Failure>>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PricedRecovery {
    bins: usize,
    ticks_added: i64,
    #[serde(flatten)]
    result: PricedRecoveryResult,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum PricedRecoveryResult {
    Proved {
        evidence: RepeatEvidence,
        judgment: Judged,
        copies: Option<Vec<CopyAfterLoss>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        return_witness: Option<Box<super::return_witness::ReturnWitness>>,
    },
    Sampled { reason: ForkReason },
}

/// `LossOutcome`
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Outcome {
    #[serde(skip)]
    pub(super) cut_work: super::repeat::CutWork,
    #[serde(skip)]
    pub(super) continuation_credited: u64,
    pub loss: Value,
    #[serde(serialize_with = "serialize_number")]
    pub bin_ticks: f64,
    #[serde(serialize_with = "serialize_number")]
    pub window_cycles_per_bin: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_proof_stride: Option<bool>,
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

impl Outcome {
    fn clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;

        fn value_bytes(value: &Value) -> usize {
            match value {
                Value::String(text) => text.len(),
                Value::Array(values) => slice_bytes(values) + values.iter().map(value_bytes).sum::<usize>(),
                // Bound each B-tree entry by a whole node, including its child pointers.
                Value::Object(values) => values.len() * (12 * (std::mem::size_of::<(String, Value)>() + std::mem::size_of::<usize>()) + 64)
                    + values.iter().map(|(name, value)| name.len() + value_bytes(value)).sum::<usize>(),
                Value::Null | Value::Bool(_) | Value::Number(_) => 0,
            }
        }

        let mut bytes = value_bytes(&self.loss) + slice_bytes(&self.trials);
        for trial in &self.trials {
            debug_assert!(trial.priced_repeat.is_none());
            debug_assert!(trial.return_witness.is_none());
            let copies = trial.copies.as_deref().unwrap_or_default();
            bytes += slice_bytes(&trial.output_per_bin) + slice_bytes(&trial.judged.ends_in)
                + trial.judged.ends_in_on_the_clock.as_deref().map_or(0, slice_bytes)
                + trial.return_witness.as_deref().map_or(0, super::return_witness::ReturnWitness::clone_bytes)
                + slice_bytes(&trial.copies_not_judged) + slice_bytes(&trial.copies_not_judged_reasons) + slice_bytes(&trial.export_shortfalls)
                + trial.export_shortfalls.iter().map(|export| {
                    export.item.name.len() + export.item_label.len() + slice_bytes(&export.inserter_ids)
                }).sum::<usize>()
                + slice_bytes(copies) + copies.iter().map(|copy| {
                    slice_bytes(&copy.ends_in) + copy.ends_in_on_the_clock.as_deref().map_or(0, slice_bytes)
                        + copy.part.as_ref().map_or(0, PartCopy::heap_bytes)
                }).sum::<usize>();
        }
        bytes
    }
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
fn items_carried(b: &PlanBuild, a: &PlanInserter) -> Vec<crate::ItemRef> {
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
    let on_output_belt = |k: usize| output_belt && world.belts.belts[k].lanes.iter().any(|&l| index.is_some() && world.belts.lanes[l].item == index);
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
    let quiet_ticks = clocks.iter().filter(|c| c.own_clock).fold(w.ceil(), |m, c| libm::fmaximum(m, c.modulus));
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
    let product_of = |a: &PlanInserter| a.items.iter()
        .map(|i| if i.quality == crate::Quality::Normal { i.name.clone() } else { format!("{}@{}", i.name, i.quality.as_str()) })
        .collect::<Vec<_>>().join(",");
    let output_arms: Vec<OutputArm> = if fluid_output { vec![] } else {
        output_ids.iter().filter_map(|id| b.inserters.iter().find(|a| &a.key == id)).map(|a| OutputArm {
            id: a.key.clone(), sink: a.sink.clone(), product: product_of(a),
            plan: plan.transfers.iter().rev().find(|t| t.entity == a.key).map(|t| (t.total.to_decimal() * plan.recipe_lcm, t.stack)),
        }).collect()
    };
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
    Ok(Args { bin_ticks, window_cycles, quiet_ticks, proof_stride, terminal_branches, clock_counts_one_at, start_tick: world.tick, output_ids, output_arms, fluid_output, watched_exports: vec![] })
}

/// A branch's rate (`BranchBins` without its bins): its share a bin, the hand it may fall behind by, and whether its sink
/// takes a surplus
#[derive(Debug, Clone, Copy, PartialEq)]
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

/// Why a copy of a trial of the copies is not judged
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NotJudgedReason {
    /// The caller placed the partial copy's takers by the config's array order (`copies.membership_assumed`)
    MembershipUnknown,
    /// A copy below the highest copy number has no output inserter
    MissingGroup,
    /// The arms present plan no output of any branch
    NoScorableOutput,
    /// An arm of a branch the copy holds has no planned amount, or the branch plans none
    IndeterminateShare,
}

/// A copy left out of the judgment and why (`copies_not_judged_reasons`)
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CopyNotJudged {
    #[serde(serialize_with = "serialize_number")]
    pub copy: f64,
    pub reason: NotJudgedReason,
}

/// An output inserter as a partial copy's share is made from it, one per `Args.output_ids`
#[derive(Debug, Clone, PartialEq)]
pub struct OutputArm {
    pub id: String,
    /// Where it drops and what it moves: arms with the same sink and product may trade work
    pub sink: String,
    pub product: String,
    /// Its planned hands a window cycle (`Transfer.total` × the recipe LCM) and its item-specific hand (`Transfer.stack`)
    pub plan: Option<(f64, f64)>,
}

/// One part of a partial copy's judgment: the arms present of one branch that drop the same product into the same sink,
/// held to the branch's rate times their planned share of it
#[derive(Debug, Clone, PartialEq)]
struct PartRate {
    branch: usize,
    sink: String,
    product: String,
    arms: Vec<String>,
    /// The planned items of these arms over the planned items of the whole branch
    share: f64,
    rate: Rate,
}

/// How a partial copy is judged: its parts, and the branches none of its arms belong to
#[derive(Debug, Clone, PartialEq)]
struct PartCopyPlan {
    parts: Vec<PartRate>,
    absent_branches: Vec<usize>,
}

/// A partial copy is judged per terminal branch at its share. `rates` and `branch_ids` are the full copy's branches
/// (as the trial judges a full copy), `arms` every output arm with its plan, `present` the ids of the arms this copy holds.
fn part_copy_plan(rates: &[Rate], branch_ids: &[&[String]], arms: &[OutputArm], present: &[String]) -> Result<PartCopyPlan, NotJudgedReason> {
    let items = |arm: &OutputArm| arm.plan.map(|(hands, stack)| hands * stack);
    let arm_of = |id: &String| arms.iter().find(|a| &a.id == id);
    let mut parts: Vec<PartRate> = Vec::new();
    let mut absent_branches = Vec::new();
    let mut held_any = false;
    for (b, (rate, members)) in rates.iter().zip(branch_ids).enumerate() {
        let here: Vec<&OutputArm> = members.iter().filter(|id| present.contains(id)).filter_map(arm_of).collect();
        if here.is_empty() {
            absent_branches.push(b);
            continue;
        }
        held_any = true;
        // the weights, frozen from the full copy's plan: every arm of the branch in items over one window cycle
        let planned: Option<Vec<f64>> = members.iter().map(|id| arm_of(id).and_then(items)).collect();
        let whole = planned.ok_or(NotJudgedReason::IndeterminateShare)?.iter().sum::<f64>();
        if !(whole > 0.0 && whole.is_finite()) {
            return Err(NotJudgedReason::IndeterminateShare);
        }
        let first = parts.len();
        for arm in here {
            let carried = items(arm).ok_or(NotJudgedReason::IndeterminateShare)?;
            let stack = arm.plan.map_or(0.0, |(_, stack)| stack);
            match parts[first..].iter_mut().find(|p| p.sink == arm.sink && p.product == arm.product) {
                Some(part) => {
                    part.arms.push(arm.id.clone());
                    part.share += carried;
                    part.rate.hand += stack;
                }
                None => parts.push(PartRate {
                    branch: b, sink: arm.sink.clone(), product: arm.product.clone(), arms: vec![arm.id.clone()], share: carried,
                    rate: Rate { share: 0.0, hand: if rate.surplus { stack } else { rate.hand }, surplus: rate.surplus },
                }),
            }
        }
        for part in &mut parts[first..] {
            if !rate.surplus {
                part.rate.hand = rate.hand;
            }
            let carried = part.share;
            part.share = carried / whole;
            part.rate.share = rate.share * carried / whole;
        }
        // a part planned to move nothing has nothing to recover
        parts.retain(|p| p.share > 0.0);
        // in the config's terms, not its array's order: the parts by sink and product, each one's arms by id
        let first = first.min(parts.len());
        for part in &mut parts[first..] {
            part.arms.sort_by(|x, y| numeric_order(x, y));
        }
        parts[first..].sort_by(|x, y| numeric_order(&x.sink, &y.sink).then_with(|| x.product.cmp(&y.product)));
    }
    if !held_any || parts.is_empty() {
        return Err(NotJudgedReason::NoScorableOutput);
    }
    Ok(PartCopyPlan { parts, absent_branches })
}

/// Each part's output inserters (world indices, in the copy's order): the copy's outputs whose twins are the part's arms
fn part_members(outputs: &[usize], twins: &[String], plan: &PartCopyPlan) -> Vec<Vec<usize>> {
    plan.parts.iter().map(|part| outputs.iter().zip(twins).filter(|(_, t)| part.arms.contains(t)).map(|(&k, _)| k).collect()).collect()
}

/// What a sampled counter counts of a copy it judges at one rate: the output inserters of its one part (a full copy of one
/// branch: all its output). An arm planned to move nothing is in no part, so what it drops is not held to the part's rate.
/// None where the copy has more than one part.
fn counted_outputs(members: &[Vec<usize>]) -> Option<&[usize]> {
    match members {
        [one] => Some(one),
        _ => None,
    }
}

/// The copies up to the highest copy number that hold no output inserter (from 0)
fn copies_without_a_group(group_copies: &[u64], highest_copy: u64) -> Vec<u64> {
    (0..=highest_copy).filter(|c| !group_copies.contains(c)).collect()
}

fn judge_excess(judged: Judged) -> Judged {
    if judged.recovers && judged.recovered_after_bins != Some(0.0) {
        Judged { recovers: false, recovered_after_bins: None, ..judged }
    } else {
        judged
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
    let mut seen = FxHashMap::default();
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
    by_state: FxHashMap<keys::StateKey, usize>,
    repeats_from: Option<usize>,
    exact: Option<super::repeat_ledger::ExactBoundaries>,
    key: keys::StateKey,
    /// `export_per_bin`: each watched export's fillers' drops in every bin
    exports: Vec<Vec<f64>>,
    /// The ticks within a restore bin at which each eligible copy starts a counter cycle.
    counter_order: Vec<(i64, usize)>,
}

impl Recovery {
    fn fork_bytes(&self) -> usize {
        use crate::world::clone_bytes::{nested_bytes, slice_bytes};
        slice_bytes(&self.output_per_bin) + slice_bytes(&self.copies) + nested_bytes(&self.exports)
            + slice_bytes(&self.counter_order) + self.copies.iter().map(|copy| {
                slice_bytes(&copy.bins) + nested_bytes(&copy.branches) + nested_bytes(&copy.starts)
                    + nested_bytes(&copy.marks) + copy.counter.as_ref().map_or(0, |counter| slice_bytes(&counter.marks))
            }).sum::<usize>()
    }

    fn fork(&self) -> Self {
        Self {
            output_per_bin: self.output_per_bin.clone(),
            copies: self.copies.clone(),
            by_state: FxHashMap::default(),
            repeats_from: None,
            exact: None,
            key: Default::default(),
            exports: self.exports.clone(),
            counter_order: self.counter_order.clone(),
        }
    }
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

fn judge_copy(copy: &CopyBins, repeat: Option<usize>, hold: usize, rates: &[Rate],
    clocked: bool, keep_counter_bins: bool, end: impl FnOnce() -> Vec<f64>) -> Judged
{
    let judged = judge_recovery(&copy.bins, repeat, hold, rates, &copy.branches);
    let (Some(from), true) = (repeat, clocked) else { return judged };
    if judged.recovers && !keep_counter_bins {
        return judged;
    }
    let end = end();
    let counted: Vec<Vec<f64>> = (0..rates.len()).map(|k| {
        let starts: Vec<f64> = copy.starts.iter().map(|it| it[k]).chain([end[k]]).collect();
        repeat_on_the_clock(&starts, &copy.marks.iter().map(|it| it[k]).collect::<Vec<_>>(), from)
    }).collect();
    let window_cycles = (0..counted[0].len()).map(|at| counted.iter().fold(0.0, |sum, b| sum + b[at])).collect();
    if judged.recovers {
        return Judged { ends_in_on_the_clock: Some(window_cycles), ..judged };
    }
    let recovers = cycle_at_rate(rates, &counted);
    Judged { recovers, recovered_after_bins: recovers.then_some(from as f64), ends_in_on_the_clock: Some(window_cycles), ..judged }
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

/// The cut of an item at one place in the window cycle, run until the build stopped, with the states it passed: a trial with a
/// part of that loss takes its World from there, and runs none of the ticks again
struct CutRun {
    /// The cut's place in the window cycle
    place: f64,
    ended_at_limit: bool,
    /// The World as the item went
    from: World,
    dropped_at_cut: f64,
    /// None where it did not stop
    stopped_after_ticks: Option<f64>,
    /// Worlds of the cut by the ticks since it, in order
    passed: Vec<(i64, World)>,
    /// The World that ran on to the end of the last loss taken
    at: Option<(i64, World)>,
    /// The ticks the loss lasted until the build stopped
    first_restored: i64,
}

/// A trial of the cuts taken before its turn
struct Ahead {
    index: usize,
    plan: PlanOf,
    /// Which of the cuts it is made of
    of: usize,
    /// The ticks run to reach the World it starts from, and the tick of that World
    ran: i64,
    taken_at: i64,
    world: World,
    lost: Option<Lost>,
    restored_tick: i64,
    recovered: Option<Recovered>,
}

/// What a loss gave up to the tick the item was back
struct Lost {
    ticks: f64,
    output: f64,
    stopped_after_ticks: Option<f64>,
    ended_at_limit: bool,
    /// The World as the item went, for a failure
    at_cut: Option<World>,
    cut: Option<CutRun>,
}

/// What the build moved and holds, as last asked
#[derive(Default)]
struct Seen {
    current: Vec<f64>,
    last: Vec<f64>,
    before: bool,
}

/// What a trial gave from the tick the item was back
struct Recovered {
    r: Recovery,
    observation: Option<PairObservations>,
    observation_cap: usize,
    priced_repeat: Option<PricedRecovery>,
    each: Vec<Judged>,
    judged: Judged,
    export_shortfalls: Vec<crate::export::Shortfall>,
    ran_on_bins: usize,
    repeat_proof: Option<RepeatProof>,
    return_witness: Option<Box<super::return_witness::ReturnWitness>>,
}

/// How many trials run at the same time: the outcome is the same with any number
fn trials_at_once() -> usize {
    if cfg!(target_arch = "wasm32") {
        return 1;
    }
    static THREADS: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *THREADS.get_or_init(|| {
        let asked = std::env::var("CLOCK_CORE_THREADS").ok().and_then(|n| n.parse().ok());
        asked.unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get().min(MAX_TRIALS_AT_ONCE))).max(1)
    })
}

const MAX_TRIALS_AT_ONCE: usize = 4;

/// The most Worlds kept on the way through a cut
const MAX_PASSED_WORLDS: usize = 12;

impl CutRun {
    /// Keeps the World of the cut at `elapsed`, one every `every` ticks, further apart the longer the cut
    fn pass(passed: &mut Vec<(i64, World)>, every: &mut i64, elapsed: i64, world: &World) {
        if elapsed % *every != 0 || elapsed == 0 {
            return;
        }
        if passed.len() == MAX_PASSED_WORLDS {
            *every *= 2;
            passed.retain(|(at, _)| at % *every == 0);
            if elapsed % *every != 0 {
                return;
            }
        }
        passed.push((elapsed, world.clone()));
    }

    /// The World as the item comes back `elapsed` ticks after it went, and the ticks run to reach it
    fn restored_after(&mut self, elapsed: i64) -> Res<(World, i64)> {
        let nearest = self.passed.iter().rposition(|(at, _)| *at <= elapsed);
        let near_tick = nearest.map_or(0, |k| self.passed[k].0);
        if self.at.as_ref().is_none_or(|(at, _)| *at > elapsed || *at < near_tick) {
            self.at = Some((near_tick, nearest.map_or(&self.from, |k| &self.passed[k].1).clone()));
        }
        let (at, world) = self.at.as_mut().expect("a World of the cut");
        let ran = elapsed - *at;
        while *at < elapsed {
            crate::step(world)?;
            *at += 1;
        }
        Ok((world.clone(), ran))
    }
}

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
    loss_trials_with_jump(world, labels, b, outputs, opts, args, copies, orbit_judging, record, tell, false, false)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn loss_trials_with_jump(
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
    jump: bool,
    // nobody listens to `tell`
    quiet_reader: bool,
) -> Res<(Outcome, Option<Vec<TickSums>>)> {
    use super::repeat::{CutBoundaries, CutWork};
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
    let item_of = |item: &crate::ItemRef| world.items.iter().position(|i| i == item)
        .ok_or_else(|| format!("a loss of {}, which the World does not hold", crate::export::item_label_in_error(&serde_json::Value::Null, item)));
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
    // a partial copy is judged at its share of each branch it holds, unless its membership was assumed; a copy
    // with no output inserter, or one whose share cannot be made, stays unjudged with its reason
    let membership_assumed = opts.copies.as_ref().is_some_and(|c| c.membership_assumed == Some(true));
    let branch_names: Vec<String> = if takes_surplus { args.terminal_branches.iter().map(|br| br.source_id.clone()).collect() } else { vec!["output".into()] };
    let mut not_judged: Vec<CopyNotJudged> = Vec::new();
    let mut group_rates: Vec<Vec<Rate>> = Vec::new();
    let mut members: Vec<Vec<Vec<usize>>> = Vec::new();
    let mut parts: Vec<Option<PartCopy>> = Vec::new();
    let mut judged_groups = Vec::with_capacity(groups.len());
    for (copy, outputs) in std::mem::take(&mut groups) {
        let twins: Vec<String> = outputs.iter().map(|&k| crate::copies::twin_of(id_of(k))).collect();
        if outputs.len() == args.output_ids.len() {
            // each copy's members of each branch: its twins of the branch's inserters
            members.push(branch_ids.iter().map(|ids| outputs.iter().zip(&twins).filter(|(_, t)| ids.contains(t)).map(|(&k, _)| k).collect()).collect());
            group_rates.push(rates.clone());
            parts.push(None);
            judged_groups.push((copy, outputs));
            continue;
        }
        let planned = if membership_assumed {
            Err(NotJudgedReason::MembershipUnknown)
        } else if args.fluid_output {
            Err(NotJudgedReason::IndeterminateShare)
        } else {
            part_copy_plan(&rates, &branch_ids, &args.output_arms, &twins)
        };
        match planned {
            Err(reason) => not_judged.push(CopyNotJudged { copy: copy as f64 + 1.0, reason }),
            Ok(plan) => {
                members.push(part_members(&outputs, &twins, &plan));
                group_rates.push(plan.parts.iter().map(|part| part.rate).collect());
                let mut held = twins.clone();
                held.sort_by(|x, y| numeric_order(x, y));
                parts.push(Some(PartCopy {
                    outputs: held,
                    expected_per_bin: plan.parts.iter().fold(0.0, |sum, part| sum + part.rate.share),
                    shares: plan.parts.iter().map(|part| PartShare {
                        branch: branch_names[part.branch].clone(), sink: part.sink.clone(), product: part.product.clone(),
                        arms: part.arms.clone(), share: part.share, per_bin: part.rate.share,
                    }).collect(),
                    absent_branches: plan.absent_branches.iter().map(|&b| branch_names[b].clone()).collect(),
                }));
                judged_groups.push((copy, outputs));
            }
        }
    }
    groups = judged_groups;
    // a copy below the highest copy number with no output inserter: its output cannot be judged (where the membership is
    // assumed, the trial keeps the verdict it had)
    if copies.is_some() && !membership_assumed {
        let number_of = |id: &str| id.rsplit(':').next().and_then(|n| n.parse::<u64>().ok());
        let highest = labels.inserters.iter().map(|(_, n)| *n).chain(labels.machines.iter().filter_map(|m| number_of(m)))
            .map(|n| n / crate::copies::COPY_NUMBER_STRIDE).max().unwrap_or(0);
        let held: Vec<u64> = groups.iter().map(|g| g.0).chain(not_judged.iter().map(|n| n.copy as u64 - 1)).collect();
        not_judged.extend(copies_without_a_group(&held, highest).into_iter().map(|c| CopyNotJudged { copy: c as f64 + 1.0, reason: NotJudgedReason::MissingGroup }));
    }
    not_judged.sort_by(|a, b| a.copy.total_cmp(&b.copy));
    let copies_not_judged: Vec<f64> = not_judged.iter().map(|n| n.copy).collect();
    // a sampled counter judges a copy's whole output at one rate: a full copy where the output is judged exactly, or a
    // partial copy of one part
    let counter_zeros: Vec<Option<i64>> = members.iter().zip(&group_rates).map(|(members, rates)| {
        let counted = counted_outputs(members).filter(|_| !takes_surplus && !args.fluid_output && opts.loss != Loss::None && rates.len() == 1)?;
        let controls = counted.iter().map(|&k| &world.inserters[k].control.kind);
        output_counter_zero(controls, opts.window_cycle_ticks, bin)
    }).collect();
    let dropped_of = |world: &World, ks: &[usize]| ks.iter().fold(0.0, |sum, &k| sum + if args.fluid_output {
        world.machines[k].fluid_produced().expect("a fluid target producer")
    } else { world.inserters[k].items_dropped });
    let group_dropped = |world: &World| -> Vec<f64> { groups.iter().map(|g| dropped_of(world, &g.1)).collect() };
    let dropped = |world: &World| group_dropped(world).iter().fold(0.0, |sum, d| sum + d);
    let branch_dropped = |world: &World, g: usize| -> Vec<f64> { members[g].iter().map(|ks| dropped_of(world, ks)).collect() };
    let limit_ticks = opts.loss_limit_ticks.map_or(f64::INFINITY, |l| libm::fmaximum(1.0, l.ceil() - 1.0));
    let max_loss_ticks = libm::fminimum(limit_ticks, (MAX_LOSS_TICKS / opts.window_cycle_ticks).clamp(MIN_MAX_LOSS_WINDOW_CYCLES, MAX_LOSS_WINDOW_CYCLES) * opts.window_cycle_ticks).ceil();
    let settled_cycles = (SETTLED_TICKS / opts.window_cycle_ticks).ceil().clamp(SETTLED_WINDOW_CYCLES.0, SETTLED_WINDOW_CYCLES.1);
    let (hold_cycles, scout_ticks) = if orbit_judging && opts.loss != Loss::None {
        scout_loss_hold(world, args)?
    } else if matches!(opts.loss, Loss::Supply { .. } | Loss::Output { .. }) {
        (libm::fmin(RECOVERY_HOLD_WINDOW_CYCLES, settled_cycles), 0)
    } else {
        (RECOVERY_HOLD_WINDOW_CYCLES, 0)
    };
    let (max_recovery_bins, hold_bins) = recovery_bins_of(wc, hold_cycles);
    let max_run_on_bins = (MAX_RUN_ON_WINDOW_CYCLES / wc).floor() as usize;
    let settled_bins = match opts.loss {
        Loss::None | Loss::Supply { .. } | Loss::Output { .. } => hold_bins.max((settled_cycles / wc).ceil() as usize),
        Loss::Excess { .. } => usize::MAX,
    };
    let run_on_bins = libm::fmaximum(1.0, (RUN_ON_EXACT_WINDOW_CYCLES / wc).ceil()) as usize;
    let late_after_bins = ((MAX_RECOVERY_WINDOW_CYCLES - hold_cycles) / wc).floor() as usize;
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
    let eligible = !record && !orbit_judging && scout_ticks == 0 && args.proof_stride.is_some()
        && opts.observe_repeat_proof == Some(true) && opts.loss != Loss::None && opts.skipped_trials.is_empty();
    let key = eligible.then(|| continuation::key_for(bin)).flatten();
    let mut capture = None;
    let saved = match &opts.recover_to_certificate {
        Some(price) => key.as_deref().and_then(|key| continuation::take(key, start_tick, price)),
        None => {
            capture = key.and_then(|key| continuation::Capture::new(key, start_tick));
            None
        }
    };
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
    let did_something = |world: &World, Seen { current, last: last_seen, before: seen_before }: &mut Seen| -> bool {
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
        let changed = !*seen_before || current.iter().zip(last_seen.iter()).any(|(a, b)| a != b);
        *seen_before = true;
        std::mem::swap(current, last_seen);
        changed
    };
    // countedOnTheClock: the run with nothing cut is judged in its bins only
    let on_the_clock = args.clock_counts_one_at.filter(|_| opts.loss != Loss::None);
    let run_bin = |world: &mut World, series: &mut Option<Vec<TickSums>>, r: &mut Recovery, fork: bool| -> Res<Option<&'static str>> {
        let before = group_dropped(world);
        let branch_before: Vec<Vec<f64>> = (0..groups.len()).map(|g| branch_dropped(world, g)).collect();
        let exported_before: Vec<f64> = args.watched_exports.iter().map(|w| dropped_of(world, &w.fillers)).collect();
        // a step from tick t runs tick t + 1: the clock counts 1 in the step `mark` of the bin
        let mark = on_the_clock.map_or(-1, |at| ((at - world.tick - 1) % bin + bin) % bin);
        let mut counter_marks = r.counter_order.iter().peekable();
        for tick in 0..bin {
            if tick == mark {
                for (g, c) in r.copies.iter_mut().enumerate() {
                    c.marks.push(branch_dropped(world, g));
                }
            }
            while let Some(&(_, g)) = counter_marks.next_if(|(at, _)| *at == tick) {
                let counter = r.copies[g].counter.as_mut().expect("a copy with an output counter");
                counter.marks.push(dropped_of(world, counted_outputs(&members[g]).expect("a sampled counter judges one part")));
            }
            if fork {
                check_fork_step()?;
            }
            step(world, series)?;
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
            if len as u64 % stride == 0 {
                keys::loss_key_into(world, &mut r.key)?;
                r.repeats_from = r.by_state.get(&r.key).copied();
                if let Some(exact) = &mut r.exact {
                    exact.capture_from_rounded(world, len as i64, true, Some(&r.key));
                }
                let event = if r.repeats_from.is_some() { "key_repeat" } else { "key" };
                r.by_state.insert(std::mem::take(&mut r.key), len);
                return Ok(Some(event));
            }
        }
        Ok(None)
    };
    // judgedCopies: each copy judged in its bins, its repeat counted again on the clock (judgedOnTheClock) where its bins
    // are not at the rate; the trial judged together (one copy: as that copy is)
    let judged_run = |world: &World, r: &Recovery, hold: usize, keep_counter_bins: bool| -> (Vec<Judged>, Judged) {
        let each: Vec<Judged> = r
            .copies
            .iter()
            .enumerate()
            .map(|(g, c)| judge_copy(c, r.repeats_from, hold, &group_rates[g], on_the_clock.is_some(), keep_counter_bins,
                || branch_dropped(world, g)))
            .collect();
        let together = judged_together(&each, &r.output_per_bin, r.repeats_from, hold);
        (each, together)
    };
    let final_judgment = |world: &World, r: &Recovery, hold: usize, mut each: Vec<Judged>, mut judged: Judged| {
        // Adjacent observed counter boundaries are tried only after ordinary judgment.
        if !judged.proven && !judged.recovers && !r.counter_order.is_empty() {
            for (g, (copy, result)) in r.copies.iter().zip(&mut each).enumerate() {
                if !result.recovers {
                    if let Some(counter) = &copy.counter {
                        counter.judge(result, dropped_of(world, counted_outputs(&members[g]).expect("a sampled counter judges one part")), group_rates[g][0], hold, bin_f);
                    }
                }
            }
            judged = judged_together(&each, &r.output_per_bin, r.repeats_from, hold);
        }
        if matches!(opts.loss, Loss::Excess { .. }) {
            judged = judge_excess(judged);
        }
        let export_shortfalls: Vec<_> = args.watched_exports.iter().zip(&r.exports).filter_map(|(watched, bins)| {
            let judged_bins = match r.repeats_from {
                Some(from) => tail(bins, from),
                None => &bins[bins.len().saturating_sub(hold)..],
            };
            if judged_bins.is_empty() {
                return None;
            }
            crate::export::shortfall_of_bins(watched, judged_bins, bin_f, judged.proven)
        }).collect();
        if !export_shortfalls.is_empty() {
            judged = Judged { recovers: false, recovered_after_bins: None, ..judged };
        }
        (each, judged, export_shortfalls)
    };
    let copies_of = |each: Vec<Judged>, keep_counter_bins: bool| {
        copies.map(|_| groups.iter().zip(each).zip(&parts).map(|((g, j), part)| {
            let keep = (keep_counter_bins || !j.proven) && j.ends_in_on_the_clock.is_some();
            CopyAfterLoss {
                copy: g.0 as f64 + 1.0, recovers: j.recovers, ends_in: j.ends_in,
                ends_in_on_the_clock: j.ends_in_on_the_clock.filter(|_| keep),
                recovered_after_bins: j.recovered_after_bins.filter(|_| keep),
                part: part.clone(),
            }
        }).collect())
    };
    let certified_recovery = |world: &World, r: &mut Recovery, evidence: RepeatEvidence,
        witness_key: keys::StateKey, witness_bonus: Vec<f64>, ticks_added| {
        let start = evidence.closing_bin - evidence.repeat_ticks / bin;
        let previous = r.repeats_from.replace(start as usize);
        let (each, judged) = judged_run(world, r, hold_bins, true);
        let (each, judgment, _) = final_judgment(world, r, hold_bins, each, judged);
        r.repeats_from = previous;
        let meta = super::return_witness::WitnessMeta::of(world, labels, copies);
        let return_witness = super::return_witness::ReturnWitness::from_key(
            &witness_key, &witness_bonus, &meta, evidence, bin,
        ).map(Box::new);
        #[cfg(test)]
        super::return_witness::live_check::record(world, labels, copies, super::return_witness::WitnessBins {
            from: start, to: evidence.closing_bin, bin_ticks: bin, period_ticks: evidence.repeat_ticks,
        }, return_witness.as_deref());
        PricedRecovery {
            bins: evidence.closing_bin as usize, ticks_added,
            result: PricedRecoveryResult::Proved { evidence, judgment, copies: copies_of(each, true), return_witness },
        }
    };
    let sampled_recovery = |r: &Recovery, ticks_added, reason| PricedRecovery {
        bins: r.output_per_bin.len(), ticks_added, result: PricedRecoveryResult::Sampled { reason },
    };
    let observed_bin = |world: &mut World, series: &mut Option<Vec<TickSums>>, r: &mut Recovery,
        observations: &mut PairObservations, fork: bool| {
        ThresholdMargins::start(world);
        let event = run_bin(world, series, r, fork);
        let margins = ThresholdMargins::take(world);
        let event = event?;
        observations.push_margin(margins);
        Ok::<_, String>(event)
    };
    let finish_fork = |fork_world: &mut World, fork: &mut Recovery, obs: &mut PairObservations, cap: usize| {
        let start = fork_world.tick;
        let mut result = || -> Res<PricedRecovery> {
            while fork.output_per_bin.len() < cap {
                observed_bin(fork_world, &mut None, fork, obs, true)?;
                if obs.at_boundary() {
                    if let Some((evidence, witness_key, witness_bonus)) = obs.capture(fork_world, true)? {
                        return Ok(certified_recovery(fork_world, fork, evidence, witness_key, witness_bonus, fork_world.tick - start));
                    }
                }
            }
            Ok(sampled_recovery(fork, fork_world.tick - start, ForkReason::Cap))
        };
        result().unwrap_or_else(|_| sampled_recovery(fork, fork_world.tick - start, ForkReason::ForkFailed))
    };
    if let Some(entry) = saved {
        let cap = opts.recover_to_certificate.as_ref().expect("a continuation answers a priced recovery").cap_bins;
        let mut answer = entry.answer;
        *world = entry.slots.last().expect("a saved request has trials").world.clone();
        for (mut slot, trial) in entry.slots.into_iter().zip(&mut answer.trials) {
            debug_assert_eq!(slot.index as f64, trial.plan_index);
            trial.priced_repeat = Some(finish_fork(&mut slot.world, &mut slot.recovery, &mut slot.observations, cap));
        }
        answer.continuation_credited = answer.ticks as u64 - answer.cut_work.left_out as u64;
        tell("loss_end", world);
        return Ok((answer, None));
    }
    let ordinary_bin = |world: &mut World, series: &mut Option<Vec<TickSums>>, tell: &mut dyn FnMut(&str, &World),
        r: &mut Recovery, observation: &mut Option<PairObservations>, priced: &mut Option<PricedRecovery>, cap: usize| -> Res<()> {
        let event = if let Some(obs) = observation.as_mut().filter(|_| r.output_per_bin.len() < cap) {
            let event = observed_bin(world, series, r, obs, false)?;
            if obs.at_boundary() {
                match obs.capture(world, true) {
                    Ok(Some((evidence, witness_key, witness_bonus))) => {
                        *priced = Some(certified_recovery(world, r, evidence, witness_key, witness_bonus, 0));
                    }
                    Ok(None) => (),
                    Err(_) => *priced = Some(sampled_recovery(r, 0, ForkReason::ForkFailed)),
                }
                if priced.is_some() {
                    *observation = None;
                }
            }
            event
        } else {
            run_bin(world, series, r, false)?
        };
        if let Some(event) = event {
            tell(event, world);
        }
        Ok(())
    };
    // binsAtRate: the bins at the rate at the end of the trial so far, of the copy with the fewest
    let bins_at_rate = |r: &Recovery| r.output_per_bin.len() - r.copies.iter().zip(&group_rates).map(|(c, rates)| first_bin_at_rate(rates, &c.branches)).max().unwrap_or(0);

    // a trial from where the item is back: its bins until it is back at the rate, judged
    let recover = |world: &mut World, series: &mut Option<Vec<TickSums>>, tell: &mut dyn FnMut(&str, &World), index: usize, captures: bool| -> Res<Recovered> {
        let first_observed_tick = world.tick + 1;
        let mut counter_order = Vec::new();
        let copy_bins = counter_zeros.iter().enumerate().map(|(g, zero)| {
            let counter = zero.map(|zero| {
                let first_boundary_after_ticks = (zero - first_observed_tick).rem_euclid(bin);
                counter_order.push((first_boundary_after_ticks, g));
                CounterSample { first_boundary_after_ticks, marks: vec![] }
            });
            CopyBins { branches: vec![vec![]; group_rates[g].len()], counter, ..CopyBins::default() }
        }).collect();
        counter_order.sort_unstable();
        let mut r = Recovery {
            output_per_bin: vec![],
            copies: copy_bins,
            by_state: FxHashMap::default(),
            repeats_from: None,
            exact: (opts.observe_repeat_proof == Some(true)).then(super::repeat_ledger::ExactBoundaries::default),
            key: keys::StateKey::default(),
            exports: vec![vec![]; args.watched_exports.len()],
            counter_order,
        };
        let price = opts.recover_to_certificate.as_ref()
            .filter(|price| price.trials.as_ref().is_none_or(|trials| trials.contains(&index)));
        let cap = price.map_or(0, |price| price.cap_bins);
        // Recoveries already run these bins. Observe them even if the pilot's budget is smaller.
        let observation_cap = if price.is_some_and(|price| price.pilot) { cap } else { usize::MAX };
        let mut observation = (price.is_some() || captures).then_some(args.proof_stride).flatten()
            .map(|stride| PairObservations::new(stride as usize, bin));
        let mut priced_repeat = None;
        if args.proof_stride.is_some() {
            keys::loss_key_into(world, &mut r.key)?;
            if let Some(exact) = &mut r.exact {
                exact.capture_from_rounded(world, 0, true, Some(&r.key));
            }
            tell("recovery_start", world);
            r.by_state.insert(std::mem::take(&mut r.key), 0);
            if let Some(obs) = &mut observation {
                if obs.capture(world, true).is_err() {
                    priced_repeat = Some(sampled_recovery(&r, 0, ForkReason::ForkFailed));
                    observation = None;
                }
            }
        }
        while r.output_per_bin.len() < max_recovery_bins && r.repeats_from.is_none() {
            ordinary_bin(world, series, tell, &mut r, &mut observation, &mut priced_repeat, observation_cap)?;
            if r.output_per_bin.len() >= settled_bins && bins_at_rate(&r) >= settled_bins {
                break;
            }
        }
        let (mut each, mut judged) = judged_run(world, &r, hold_bins, false);
        let window_bins = r.output_per_bin.len();
        let mut judged_hold_bins = hold_bins;
        // a trial short late in its window runs on where every copy not back is short late
        if !judged.recovers
            && window_bins < max_run_on_bins
            && each.iter().zip(&r.copies).zip(&group_rates).all(|((j, c), rates)| j.recovers || runs_on(r.repeats_from, late_after_bins, hold_bins, rates, &c.branches))
        {
            while r.output_per_bin.len() < max_run_on_bins && r.repeats_from.is_none() && bins_at_rate(&r) < run_on_bins {
                ordinary_bin(world, series, tell, &mut r, &mut observation, &mut priced_repeat, observation_cap)?;
            }
            judged_hold_bins = run_on_bins;
            (each, judged) = judged_run(world, &r, run_on_bins, false);
        }
        // in a trial of the copies, one not back runs on until the state, lanes included, repeats, or to the most bins
        if copies.is_some() && !judged.recovers && r.repeats_from.is_none() && r.output_per_bin.len() < max_run_on_bins {
            while r.output_per_bin.len() < max_run_on_bins && r.repeats_from.is_none() {
                ordinary_bin(world, series, tell, &mut r, &mut observation, &mut priced_repeat, observation_cap)?;
            }
            if r.repeats_from.is_none() {
                judged_hold_bins = run_on_bins;
            }
            (each, judged) = judged_run(world, &r, judged_hold_bins, false);
        }
        let ran_on_bins = r.output_per_bin.len() - window_bins;
        let (each, judged, export_shortfalls) = final_judgment(world, &r, judged_hold_bins, each, judged);
        let mut return_witness = None;
        let repeat_proof = r.exact.take().map(|exact| {
            let bins = r.output_per_bin.len();
            let proof = exact.proof(r.repeats_from.map(|first| first as i64), bins as i64, bin, bins as f64 * wc);
            if let RepeatProof::Proved { evidence } = proof {
                let meta = super::return_witness::WitnessMeta::of(world, labels, copies);
                return_witness = exact.witness(bins as i64, bin, evidence, &meta);
                #[cfg(test)]
                super::return_witness::live_check::record(world, labels, copies, super::return_witness::WitnessBins {
                    from: evidence.closing_bin - evidence.repeat_ticks / bin, to: evidence.closing_bin, bin_ticks: bin,
                    period_ticks: evidence.repeat_ticks,
                }, return_witness.as_deref());
            }
            proof
        });
        Ok(Recovered { r, observation, observation_cap, priced_repeat, each, judged, export_shortfalls, ran_on_bins, repeat_proof, return_witness })
    };

    let cut_stride = CutBoundaries::stride(world, bin, args.proof_stride,
        jump && !orbit_judging && !record && !args.fluid_output);
    let quiet = args.quiet_ticks.ceil() as i64;
    // the item goes at the plan's place, stays away as long as the plan says and comes back; with `keeps_cut` the states on the way are kept
    let lose = |world: &mut World, series: &mut Option<Vec<TickSums>>, tell: &mut dyn FnMut(&str, &World), cut_work: &mut CutWork,
        item: usize, plan: PlanOf, keeps_failure: bool, keeps_cut: bool| -> Res<Lost> {
        run_until_phase(world, series, plan.cut_at as i64)?;
        set_gates(world, &gates, item, true);
        let mut shared = keeps_cut.then(|| (world.clone(), Vec::new(), bin.max(256)));
        let at_cut = (keeps_failure && shared.is_none()).then(|| world.clone());
        tell("cut", world);
        let cut_tick = world.tick;
        let dropped_at_cut = dropped(world);
        let lasts_ticks = if plan.until_stopped { max_loss_ticks } else { plan.loss_ticks };
        let mut last_done_tick = cut_tick;
        let mut seen = Seen::default();
        did_something(world, &mut seen);
        let mut boundaries = CutBoundaries::default();
        // the trials with a part of the loss read the states on the way to its end
        let cut_stride = cut_stride.filter(|_| shared.is_none());
        let (mut left_out, mut output_credit) = (0, 0.0);
        let (mut stopped_after_ticks, mut ended_at_limit) = (None, false);
        while ((world.tick - cut_tick) as f64) < lasts_ticks {
            let elapsed = world.tick - cut_tick;
            if let Some((_, passed, every)) = &mut shared {
                CutRun::pass(passed, every, elapsed, world);
            }
            if boundaries.should_key(elapsed, cut_stride) {
                let output = dropped(world);
                boundaries.observe(world, elapsed, output)?;
            }
            if cut_stride.is_some() {
                if let Some(skip) = boundaries.jump(elapsed, lasts_ticks.ceil() as i64, quiet, || dropped(world)) {
                    (left_out, output_credit) = skip;
                    break;
                }
            }
            step(world, series)?;
            if did_something(world, &mut seen) {
                last_done_tick = world.tick;
            } else if (world.tick - last_done_tick) as f64 >= args.quiet_ticks {
                boundaries.record_quiet(world.tick - cut_tick);
                if stopped_after_ticks.is_none() {
                    tell("quiet", world);
                }
                stopped_after_ticks = Some((last_done_tick - cut_tick) as f64);
                if plan.until_stopped {
                    break;
                }
            }
        }
        boundaries.finish(cut_work, cut_stride, quiet, left_out);
        let elapsed = |world: &World| (world.tick - cut_tick + left_out) as f64;
        if plan.until_stopped {
            // Back at the cut's place in the window cycle, or at the limit first.
            // The cut's virtual ticks still count in this boundary calculation.
            let restore_tick = cut_tick as f64 + whole_window_cycles_after(elapsed(world), bin_f, wc);
            while ((world.tick + left_out) as f64) < restore_tick && elapsed(world) < limit_ticks {
                step(world, series)?;
            }
            ended_at_limit = stopped_after_ticks.is_none() && elapsed(world) >= limit_ticks;
        }
        let ticks = elapsed(world);
        let output = dropped(world) - dropped_at_cut + output_credit;
        let cut = shared.map(|(from, passed, _)| {
            let first_restored = ticks as i64;
            CutRun { place: plan.cut_at, ended_at_limit, from, dropped_at_cut, stopped_after_ticks, passed, at: Some((first_restored, world.clone())), first_restored }
        });
        set_gates(world, &gates, item, false);
        tell("restore", world);
        Ok(Lost { ticks, output, stopped_after_ticks, ended_at_limit, at_cut, cut })
    };
    let keeps_cuts = item.is_some() && !record && !orbit_judging && opts.places.is_none() && opts.shares.is_none();
    // the cut of each place, run once: the trials of the place with a part of its loss branch off on the way
    let mut cuts: Vec<CutRun> = Vec::new();
    let mut before_cuts: Option<World> = None;
    // the trials of the cut whose loss is over, run at the same time where nothing but their outcome is read
    let side_by_side = quiet_reader && opts.skipped_trials.is_empty() && opts.recover_to_certificate.is_none();
    let mut ahead: std::collections::VecDeque<Ahead> = Default::default();
    // the ticks run on Worlds the trials left, and the tick the one they stand on was taken at
    let (mut ran_before, mut taken_at) = (0, start_tick);
    let mut cut_work = CutWork::default();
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
        // one state for each loss: not again in the runs that count the trials after it (`withEveryTrialCounted`) or price them
        let keeps_failure = opts.skipped_trials.is_empty() && opts.recover_to_certificate.is_none();
        let mut at_cut = None;
        let (mut recovered, mut restored_at, mut cut_of) = (None, None, None);
        if !cuts.is_empty() {
            let item = item.expect("a cut of an item");
            if ahead.is_empty() {
                let together = if side_by_side { trials_at_once().min(plans.len() - index) } else { 1 };
                for (at, plan) in plans.iter().enumerate().skip(index).take(together) {
                    let of = cuts.iter().position(|cut| cut.place == plan.cut_at);
                    if of.is_none() && ahead.iter().any(|ahead| ahead.lost.is_none() && ahead.plan.cut_at == plan.cut_at) {
                        break; // its place is being cut: the next trials are made of that cut
                    }
                    ahead.push_back(match of {
                        Some(of) => {
                            let cut = &mut cuts[of];
                            let elapsed = if plan.until_stopped { cut.first_restored } else { plan.loss_ticks as i64 };
                            let (mut world, ran) = cut.restored_after(elapsed)?;
                            let (ticks, output) = (elapsed as f64, dropped(&world) - cut.dropped_at_cut);
                            let stopped_after_ticks = cut.stopped_after_ticks.filter(|stopped| stopped + args.quiet_ticks <= ticks);
                            set_gates(&mut world, &gates, item, false);
                            Ahead { index: at, plan: *plan, of, ran, taken_at: world.tick, world,
                                lost: Some(Lost { ticks, output, stopped_after_ticks, ended_at_limit: plan.until_stopped && cut.ended_at_limit, at_cut: None, cut: None }), restored_tick: 0, recovered: None }
                        }
                        None => {
                            let world = before_cuts.as_ref().expect("the World before the cuts").clone();
                            Ahead { index: at, plan: *plan, of: cuts.len() + ahead.iter().filter(|ahead| ahead.lost.is_none()).count(), ran: 0, taken_at: world.tick, world, lost: None, restored_tick: 0, recovered: None }
                        }
                    });
                }
                let captures = capture.is_some();
                let run = |trial: &mut Ahead, tell: &mut dyn FnMut(&str, &World)| -> Res<()> {
                    if trial.lost.is_none() {
                        trial.lost = Some(lose(&mut trial.world, &mut None, tell, &mut CutWork::default(), item, trial.plan, false, true)?);
                    } else {
                        tell("restore", &trial.world);
                    }
                    trial.restored_tick = trial.world.tick;
                    trial.recovered = Some(recover(&mut trial.world, &mut None, tell, trial.index, captures)?);
                    Ok(())
                };
                if together > 1 {
                    std::thread::scope(|scope| {
                        let running: Vec<_> = ahead.iter_mut().map(|trial| scope.spawn(|| run(trial, &mut |_, _| {}))).collect();
                        running.into_iter().try_for_each(|trial| trial.join().map_err(|_| "a loss trial panicked".to_owned())?)
                    })?;
                } else {
                    run(&mut ahead[0], tell)?;
                }
            }
            let trial = ahead.pop_front().expect("a trial of the cuts");
            debug_assert_eq!(trial.index, index);
            ran_before += world.tick - taken_at + trial.ran;
            *world = trial.world;
            taken_at = trial.taken_at;
            let lost = trial.lost.expect("a loss that ran");
            (loss_ticks, output_during_loss, stopped_after_ticks, ended_at_limit) = (lost.ticks, lost.output, lost.stopped_after_ticks, lost.ended_at_limit);
            if let Some(cut) = lost.cut {
                debug_assert_eq!(trial.of, cuts.len());
                cuts.push(cut);
            }
            cut_of = Some(trial.of);
            restored_at = Some(trial.restored_tick);
            recovered = trial.recovered;
        } else if let Loss::Excess { .. } = opts.loss {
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
            before_cuts = (keeps_cuts && index == 0).then(|| world.clone());
            let lost = lose(world, &mut series, tell, &mut cut_work, item, plan, keeps_failure, before_cuts.is_some())?;
            (loss_ticks, output_during_loss, stopped_after_ticks, ended_at_limit, at_cut) =
                (lost.ticks, lost.output, lost.stopped_after_ticks, lost.ended_at_limit, lost.at_cut);
            if let Some(cut) = lost.cut {
                cuts.push(cut);
                cut_of = Some(0);
            }
        }
        let restored_tick = restored_at.unwrap_or(world.tick);
        let restore_at = ((restored_tick - start_tick) % bin) as f64;
        let replayed_from = at_cut.or_else(|| (keeps_failure && cut_of.is_none()).then(|| world.clone()));

        let price = opts.recover_to_certificate.as_ref()
            .filter(|price| price.trials.as_ref().is_none_or(|trials| trials.contains(&index)));
        let cap = price.map_or(0, |price| price.cap_bins);
        let Recovered { r, observation, observation_cap, mut priced_repeat, each, judged, export_shortfalls, ran_on_bins, repeat_proof, return_witness } = match recovered {
            Some(recovered) => recovered,
            None => recover(world, &mut series, tell, index, capture.is_some())?,
        };
        let observation = observation.filter(|_| price.is_some() || capture.is_some());
        let recovers = judged.recovers;
        let cap = cap.max(r.output_per_bin.len().min(observation_cap));
        if let Some(request) = &mut capture {
            #[cfg(test)]
            let attempt = (index, matches!(repeat_proof, Some(RepeatProof::Sampled { .. })), observation.is_some());
            if !matches!(repeat_proof, Some(RepeatProof::Sampled { .. }))
                || !observation.as_ref().is_some_and(|obs| request.save(index, world, &r, obs)) {
                capture = None;
            }
            #[cfg(test)]
            tests::record_attempt(attempt, capture.is_some());
            priced_repeat = None;
        } else if matches!(repeat_proof, Some(RepeatProof::Proved { .. })) && price.is_none_or(|price| !price.pilot) {
            priced_repeat = None;
        } else if observation.is_some() && r.output_per_bin.len() >= cap {
            priced_repeat = Some(PricedRecovery {
                bins: cap, ticks_added: 0, result: PricedRecoveryResult::Sampled { reason: ForkReason::Cap },
            });
        } else if let Some(mut obs) = observation {
            priced_repeat = Some(finish_fork(&mut world.clone(), &mut r.fork(), &mut obs, cap));
        }
        let replayed_from = replayed_from.or_else(|| cut_of.filter(|_| keeps_failure && !recovers).map(|of| cuts[of].from.clone()));
        let failure = replayed_from.filter(|_| !recovers).map(|from| {
            // a trial that fails on its exports or as an excess has every copy at its rate: any of them may tell
            let any = each.iter().all(|judged| judged.recovers);
            let short = each.iter().zip(&groups).zip(&r.copies).zip(&group_rates)
                .filter(|(((judged, _), _), _)| any || !judged.recovers)
                .filter_map(|(((_, group), copy), rates)| failure::Short::of(group.0, copy, rates))
                .min_by_key(|short| short.bin);
            let restore = |world: &mut World| if let Some(item) = item { set_gates(world, &gates, item, false) };
            failure::failure_of(from, labels, restored_tick, restore, (bin, r.output_per_bin.len()), short).map(Box::new)
        }).transpose()?;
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
            repeat_proof,
            return_witness,
            priced_repeat,
            copies: copies_of(each, false),
            copies_not_judged: copies_not_judged.clone(),
            copies_not_judged_reasons: not_judged.clone(),
            export_shortfalls,
            failure,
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
        ticks: (ran_before + world.tick - taken_at + scout_ticks + cut_work.left_out) as f64,
        cut_work,
        continuation_credited: 0,
        loss: opts.loss_value.clone(),
        bin_ticks: bin_f,
        window_cycles_per_bin: wc,
        no_proof_stride: (opts.observe_repeat_proof == Some(true) && args.proof_stride.is_none()).then_some(true),
        expected_per_bin: opts.expected_output_items * wc,
        recovered_after_bins: recovers.then(|| trials.iter().map(|t| t.judged.recovered_after_bins.unwrap_or(0.0)).fold(f64::NEG_INFINITY, libm::fmaximum)),
        stopped_after_ticks: (!never_stopped).then(|| ran_their_course.iter().map(|t| t.stopped_after_ticks.unwrap_or(0.0)).fold(0.0, libm::fmaximum)),
        trials,
        planned_trials,
        recovers,
    };
    if let Some(capture) = capture { capture.finish(&outcome); }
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
        gear_run(|request| change(&mut request["options"]), observe)
    }

    fn gear_run(change: impl FnOnce(&mut Value), observe: crate::run::Reader<'_>) -> Res<ClockResult> {
        gear_run_with_series(change, observe, false)
    }

    fn gear_run_with_series(change: impl FnOnce(&mut Value), observe: crate::run::Reader<'_>, loss_series: bool) -> Res<ClockResult> {
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        change(&mut request);
        run_fixture(&request, observe, loss_series)
    }

    fn run_fixture(request: &Value, observe: crate::run::Reader<'_>, loss_series: bool) -> Res<ClockResult> {
        let config = config::parse_config(&request["config"].to_string()).unwrap();
        let options = RunOptions::parse(&request["options"].to_string()).unwrap();
        let radius = config::RadiusTable::builtin();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None,
            loss_series, members: Members { stock: options.machine_stock == Some(true), ..Members::default() }, copies: None };
        clock_run(&input, Some(observe))
    }

    struct Attempt {
        index: usize,
        sampled: bool,
        has_observation: bool,
        capture_live: bool,
        counts: continuation::ProofCacheCounts,
    }

    thread_local! {
        static ATTEMPTS: std::cell::RefCell<Option<(u32, Vec<Attempt>)>> = const { std::cell::RefCell::new(None) };
    }

    pub(super) fn record_attempt((index, sampled, has_observation): (usize, bool, bool), capture_live: bool) {
        ATTEMPTS.with_borrow_mut(|observer| {
            if let Some((handle, attempts)) = observer {
                attempts.push(Attempt { index, sampled, has_observation, capture_live,
                    counts: continuation::counts(*handle).unwrap() });
            }
        });
    }

    #[test]
    fn proof_cache_drops_partial_capture_when_a_later_slot_exceeds_budget() {
        const HANDLE: u32 = 1;
        const A: &str = "A";
        const B: &str = "B";

        struct End;
        impl Drop for End {
            fn drop(&mut self) {
                ATTEMPTS.take();
                continuation::end(HANDLE);
            }
        }

        let counts = || continuation::counts(HANDLE).unwrap();
        let request = |key: &str, priced: bool| {
            continuation::with_request(HANDLE, key.to_owned(), || {
                let result = gear_loss(|o| {
                    o["observe_repeat_proof"] = json!(true);
                    o["disturbance_trial"]["observe_repeat_proof"] = json!(true);
                    if priced {
                        o["disturbance_trial"]["recover_to_certificate"] = json!({ "cap_bins": 400 });
                    }
                }, &mut |_, _| {}).unwrap();
                let ClockResult::Run(run) = result else { panic!("expected a clock run") };
                run
            })
        };

        let pass = |bound: Option<usize>| {
            let budget = bound.unwrap_or(64 * 1024 * 1024);
            continuation::begin(HANDLE, 0, budget, 0);
            let _end = End;
            request(A, false);
            let after_a = counts();
            assert_eq!(after_a.saves, 1);
            assert!(after_a.retained_bytes > 0);
            assert!(after_a.peak_reserved_bytes <= budget);

            // Measure the first slot with room to spare, then allow exactly that much on the second pass.
            ATTEMPTS.replace(Some((HANDLE, Vec::new())));
            request(B, false);
            let (_, attempts) = ATTEMPTS.take().unwrap();
            assert!(attempts.len() >= 2);
            let first = &attempts[0];
            let second = &attempts[1];
            assert_eq!([first.index, second.index], [0, 1]);
            assert!(first.sampled && first.has_observation && first.capture_live);
            assert!(second.sampled && second.has_observation);
            let first_peak = first.counts.peak_reserved_bytes;
            assert!(first_peak > after_a.peak_reserved_bytes);
            let after_b = counts();
            assert!(after_b.peak_reserved_bytes <= budget);
            if bound.is_some() {
                assert_eq!(first_peak, budget);
                assert_eq!(attempts.len(), 2, "capture live after slot 1: {}", second.capture_live);
                assert!(!second.capture_live);
                assert!(second.counts.peak_reserved_bytes <= budget);
                assert_eq!(after_b.saves, 1);
                assert_eq!(after_b.retained_bytes, after_a.retained_bytes);
                let probe = continuation::Capture::new(B.to_owned(), 0);
                assert!(probe.is_some());
                drop(probe);
                assert!(counts().peak_reserved_bytes <= budget);
            } else {
                assert!(second.capture_live);
                assert!(second.counts.peak_reserved_bytes > first_peak);
                assert_eq!(after_b.saves, 2);
            }

            let price = |key: &str, expect_hit: bool| {
                let before = counts();
                let run = request(key, true);
                let after = counts();
                assert_eq!(after.hits - before.hits, usize::from(expect_hit));
                assert!(after.peak_reserved_bytes <= budget);
                let loss = run.loop_ledger.loss.as_ref().unwrap();
                if expect_hit {
                    assert_eq!(loss.stepped, 0);
                    assert!(loss.continuation_credited > 0);
                } else {
                    assert!(loss.stepped > 0);
                    assert_eq!(loss.continuation_credited, 0);
                }

                let text = crate::contracts::response::outcome_text(&run, Members::default());
                let mut answer: Value = serde_json::from_str(&text).unwrap();
                let disturbance = answer["fields"]["disturbance_trial"].take();
                let trials = disturbance["trials"].as_array().unwrap();
                assert!(!trials.is_empty());
                let added: u64 = trials.iter().map(|trial| {
                    let ticks = trial["priced_repeat"]["ticks_added"].as_u64().unwrap();
                    assert!(ticks > 0);
                    ticks
                }).sum();
                let work = loss.stepped + loss.continuation_credited;
                (disturbance, work, work + added)
            };

            let b = price(B, bound.is_none());
            assert_eq!(counts().hits, usize::from(bound.is_none()));
            assert_eq!(counts().retained_bytes, after_a.retained_bytes);
            let a = price(A, true);
            assert_eq!(counts().hits, if bound.is_some() { 1 } else { 2 });
            assert_eq!(counts().saves, after_b.saves);
            assert_eq!(counts().retained_bytes, 0);
            (first_peak, b, a)
        };

        let (budget, roomy_b, roomy_a) = pass(None);
        let (_, bounded_b, bounded_a) = pass(Some(budget));
        assert_eq!(bounded_b, roomy_b);
        assert_eq!(bounded_a, roomy_a);
    }

    fn proof_request(mut options: impl FnMut(&mut Value), priced: bool, long: bool) -> Res<(Value, Vec<(String, String)>)> {
        let mut events = Vec::new();
        let result = gear_run_with_series(|request| {
            let o = &mut request["options"];
            o["observe_repeat_proof"] = json!(true);
            if long {
                o.as_object_mut().unwrap().remove("disturbance_trial");
                o["detect_repeat"] = json!(true);
                o["simulate_window_cycles"] = json!(5);
                o["observation_ticks"] = json!(137);
                o["machine_stock"] = json!(true);
                if priced {
                    o["prove_repeat_cycles"] = json!(320);
                }
            } else {
                o["disturbance_trial"]["observe_repeat_proof"] = json!(true);
                if priced {
                    o["disturbance_trial"]["recover_to_certificate"] = json!({ "cap_bins": 400 });
                }
            }
            options(request);
        }, &mut |stage, world| events.push((stage.to_owned(), format!("{world:?}"))), !long)?;
        let ClockResult::Run(run) = result else { panic!("expected a clock run") };
        let text = crate::contracts::response::outcome_text(&run, Members::default());
        let mut answer: Value = serde_json::from_str(&text).unwrap();
        answer["test_loss_series"] = json!(run.loss_series);
        Ok((answer, events))
    }

    #[test]
    fn fork_error_stays_in_fork() {
        use super::super::repeat_ledger::{FAIL_EXACT_READS, FAIL_FORK_STEP};
        for long in [false, true] {
            let (base, base_events) = FAIL_EXACT_READS.with(|flag| {
                flag.set(true);
                let result = proof_request(|_| {}, false, long);
                flag.set(false);
                result
            }).unwrap();
            let result = FAIL_EXACT_READS.with(|flag| {
                flag.set(true);
                FAIL_FORK_STEP.set(true);
                let result = proof_request(|_| {}, true, long);
                FAIL_FORK_STEP.set(false);
                flag.set(false);
                result
            });
            let (mut priced, events) = result.unwrap();
            if long {
                assert_eq!(priced.as_object_mut().unwrap().remove("priced_span").unwrap()["reason"], "fork_failed");
            } else {
                assert!(base["test_loss_series"].as_array().is_some_and(|ticks| !ticks.is_empty()));
                let trials = priced["fields"]["disturbance_trial"]["trials"].as_array_mut().unwrap();
                assert!(trials.len() > 1);
                for trial in trials {
                    assert_eq!(trial.as_object_mut().unwrap().remove("priced_repeat").unwrap()["reason"], "fork_failed");
                }
            }
            assert_eq!(events, base_events);
            assert_eq!(priced, base);
        }
    }

    #[test]
    fn fork_continues_at_the_stride_phase() {
        use super::super::repeat_ledger::FORK_HANDS_AT_NEXT_BOUNDARY;
        FORK_HANDS_AT_NEXT_BOUNDARY.replace(Some(Vec::new()));
        let (base, _) = proof_request(|o| {
            o["options"]["observation_ticks"] = json!(137);
            o["options"]["machine_stock"] = json!(true);
        }, true, true).unwrap();
        let hands = FORK_HANDS_AT_NEXT_BOUNDARY.replace(None).unwrap();
        assert_eq!(base["fields"]["recorded_duration.ticks"], 137.0);
        let span = &base["priced_span"];
        let end = span["ticks_added"].as_i64().unwrap() + 137;
        assert!(end > 137);
        assert_eq!(end % 105, 0);
        let (whole, _) = proof_request(|request| {
            request["options"]["detect_repeat"] = json!(false);
            request["options"]["observation_ticks"] = json!(210);
        }, false, true).unwrap();
        let expected: Vec<_> = whole["stock"]["inserters"].as_array().unwrap().iter().map(|arm| &arm["held"]).collect();
        assert_eq!(json!(hands), json!(expected));

        let (no_span, _) = proof_request(|request| request["options"]["detect_repeat"] = json!(false), true, true).unwrap();
        assert!(no_span.get("priced_span").is_none());
        let (no_stride, _) = proof_request(|request| {
            request["config"]["inserters"][0]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(52.5);
            request["options"]["disturbance_trial"]["loss"] = json!({ "kind": "none" });
        }, true, false).unwrap();
        assert_eq!(no_stride["fields"]["disturbance_trial"]["no_proof_stride"], true);
        let trial = &no_stride["fields"]["disturbance_trial"]["trials"][0];
        assert_eq!(trial["repeat_proof"]["status"], "sampled");
        assert!(trial.get("priced_repeat").is_none());
    }

    #[test]
    fn recovery_observes_all_sampled_bins_when_the_pilot_budget_is_shorter() {
        use super::super::repeat_ledger::FAIL_EXACT_READS;
        let previous = FAIL_EXACT_READS.replace(true);
        let result = proof_request(|request| {
            request["options"]["disturbance_trial"]["recover_to_certificate"]["cap_bins"] = json!(1);
        }, true, false);
        FAIL_EXACT_READS.set(previous);
        let (outcome, _) = result.unwrap();
        let trial = &outcome["fields"]["disturbance_trial"]["trials"][0];
        let bins = trial["output_per_bin"].as_array().unwrap().len() as u64;
        let priced = &trial["priced_repeat"];
        let checked = priced["bins"].as_u64().unwrap();
        assert!(checked > 1 && checked <= bins);
        assert_eq!(priced["ticks_added"], 0);
        if priced["status"] == "sampled" {
            assert_eq!(checked, bins);
            assert_eq!(priced["reason"], "cap");
        }
    }

    #[test]
    fn fork_certifies_a_sampled_processing_unit_recovery() {
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/processing-unit-recovery.json")).unwrap();
        let loss = &mut request["options"]["disturbance_trial"];
        loss["observe_repeat_proof"] = json!(true);
        loss["recover_to_certificate"] = json!({ "cap_bins": 1565, "trials": [0] });
        let ClockResult::Run(run) = run_fixture(&request, &mut |_, _| {}, false).unwrap()
            else { panic!("expected a loss run") };
        let trial = &run.fields.disturbance_trial.unwrap().trials[0];
        assert!(matches!(trial.repeat_proof, Some(super::super::repeat_ledger::RepeatProof::Sampled { .. })));
        assert!(trial.return_witness.is_none());
        let proof = trial.priced_repeat.as_ref().unwrap();
        assert!(proof.ticks_added > 0);
        assert!(proof.bins > trial.output_per_bin.len());
        let PricedRecoveryResult::Proved { judgment, return_witness, .. } = &proof.result else { panic!("expected a certified fork") };
        assert!(judgment.proven && judgment.recovers && trial.judged.recovers);
        assert!(return_witness.is_some(), "proved priced recovery must carry return_witness");
    }

    #[test]
    fn fork_judges_as_a_proved_trial() {
        let through_restore = vec![14.0, 6.0, 10.0, 10.0];
        let repeat = judge_recovery(&through_restore, Some(2), 2, &[EXACT], std::slice::from_ref(&through_restore));
        assert_eq!(repeat.recovered_after_bins, Some(2.0));
        assert!(!judge_excess(repeat).recovers);

        let copy = CopyBins {
            bins: vec![10.0, 8.0, 12.0], branches: vec![vec![10.0, 8.0, 12.0]],
            starts: vec![vec![0.0], vec![10.0], vec![18.0]], marks: vec![vec![2.0], vec![11.0], vec![21.0]],
            ..CopyBins::default()
        };
        let aligned = judge_copy(&copy, Some(1), 2, &[EXACT], false, true, || unreachable!());
        assert!(!aligned.recovers);
        let clocked = judge_copy(&copy, Some(1), 2, &[EXACT], true, true, || vec![30.0]);
        assert!(clocked.proven && clocked.recovers);
        assert_eq!(clocked.ends_in_on_the_clock, Some(vec![10.0, 10.0]));
        let other = judge_recovery(&[10.0; 3], Some(1), 2, &[EXACT], &[vec![10.0; 3]]);
        assert!(judged_together(&[other, clocked], &[20.0, 18.0, 22.0], Some(1), 2).recovers);
    }

    #[test]
    fn proof_ledger_changes_only_the_observations_in_a_frozen_request() {
        use crate::contracts::response::fields_as_codec;

        let run = |observe: bool| {
            let mut boundaries = Vec::new();
            let result = gear_loss(|o| {
                o["simulate_window_cycles"] = json!(12);
                o["detect_repeat"] = json!(true);
                if observe {
                    o["observe_repeat_proof"] = json!(true);
                    o["disturbance_trial"]["observe_repeat_proof"] = json!(true);
                }
            }, &mut |stage, world| {
                if matches!(stage, "key" | "key_repeat" | "loss_end") {
                    boundaries.push((stage.to_owned(), format!("{world:?}")));
                }
            }).unwrap();
            let ClockResult::Run(run) = result else { panic!("expected a clock run") };
            (fields_as_codec(&run.fields), boundaries)
        };
        let (baseline, plain) = run(false);
        use super::super::repeat_ledger::FAIL_EXACT_READS;
        for forced in [false, true] {
            let previous = FAIL_EXACT_READS.replace(forced);
            let (mut observed, observed_worlds) = run(true);
            FAIL_EXACT_READS.set(previous);
            assert_eq!(plain, observed_worlds);
            let proof = observed.as_object_mut().unwrap().remove("repeat_proof").expect("long-run row");
            let witness = observed.as_object_mut().unwrap().remove("return_witness");
            assert_eq!(witness.is_some(), proof["status"] == "proved");
            if forced {
                assert_eq!(proof["reason"], "exact_key_failed");
            }
            let loss = &mut observed["disturbance_trial"];
            let cycles_per_bin = loss["window_cycles_per_bin"].as_f64().unwrap();
            for trial in loss["trials"].as_array_mut().unwrap() {
                let proof = trial.as_object_mut().unwrap().remove("repeat_proof").expect("recovery row");
                let witness = trial.as_object_mut().unwrap().remove("return_witness");
                assert_eq!(witness.is_some(), proof["status"] == "proved");
                if forced {
                    assert_eq!(proof["reason"], "exact_key_failed");
                }
                if proof["status"] == "sampled" {
                    assert_eq!(proof["window_cycles"].as_f64(), Some(trial["output_per_bin"].as_array().unwrap().len() as f64 * cycles_per_bin));
                }
            }
            assert_eq!(baseline, observed);
        }
    }

    #[test]
    fn outcome_clone_bytes_adds_no_witness_term_for_sampled_trials() {
        let result = gear_run(|request| {
            request["config"]["inserters"][0]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(52.5);
            request["options"]["disturbance_trial"]["loss"] = json!({"kind": "none"});
            request["options"]["disturbance_trial"]["observe_repeat_proof"] = json!(true);
        }, &mut |_, _| {}).unwrap();
        let ClockResult::Run(run) = result else { panic!("expected a clock run") };
        let outcome = run.fields.disturbance_trial.unwrap();
        assert!(outcome.trials.iter().all(|t| matches!(t.repeat_proof, Some(super::super::repeat_ledger::RepeatProof::Sampled { .. }))));
        assert!(outcome.trials.iter().all(|t| t.return_witness.is_none()));
        let expected_without_witness = {
            use crate::world::clone_bytes::slice_bytes;
            let mut bytes = slice_bytes(&outcome.trials);
            // loss is {"kind":"none"} -> object with 1 key "kind" and value "none"
            bytes += 1 * (12 * (std::mem::size_of::<(String, Value)>() + std::mem::size_of::<usize>()) + 64) + 4 + 4;
            for trial in &outcome.trials {
                bytes += slice_bytes(&trial.output_per_bin) + slice_bytes(&trial.judged.ends_in)
                    + trial.judged.ends_in_on_the_clock.as_deref().map_or(0, slice_bytes)
                    + slice_bytes(&trial.copies_not_judged) + slice_bytes(&trial.export_shortfalls);
            }
            bytes
        };
        assert_eq!(outcome.clone_bytes(), expected_without_witness);
    }

    #[test]
    fn proof_ledger_samples_a_recovery_without_a_stride() {
        use super::super::repeat_ledger::RepeatProof;
        let result = gear_run(|request| {
            request["config"]["inserters"][0]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(52.5);
            request["options"]["disturbance_trial"]["loss"] = json!({"kind": "none"});
            request["options"]["disturbance_trial"]["observe_repeat_proof"] = json!(true);
        }, &mut |_, _| {}).unwrap();
        let ClockResult::Run(run) = result else { panic!("expected a clock run") };
        assert_eq!(run.loss_args.unwrap().proof_stride, None);
        let loss = run.fields.disturbance_trial.unwrap();
        assert_eq!(loss.trials.len(), 1);
        let trial = &loss.trials[0];
        assert!(!trial.judged.proven);
        assert_eq!(trial.repeat_proof, Some(RepeatProof::Sampled {
            window_cycles: trial.output_per_bin.len() as f64 * loss.window_cycles_per_bin,
            reason: None,
        }));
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

#[cfg(test)]
#[path = "cut_jump_tests.rs"]
mod cut_jump_tests;

#[cfg(test)]
#[path = "partial_copy_tests.rs"]
mod partial_copy_tests;
