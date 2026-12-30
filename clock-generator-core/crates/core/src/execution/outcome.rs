//! The results and selected members of a clock run.

use crate::config::Labels;
use crate::plan::{InserterClock, Plan};
use crate::world::{ContainerKind, Drop, Pickup, World};
use serde_json::{value::RawValue, Value};
use super::run::{LCM_STABILITY_TOLERANCE, SIMULATION_BUDGET_TICKS};
use super::history::TransferHistory;

type Res<T> = Result<T, String>;

#[derive(Debug, Clone, PartialEq)]
pub enum BackpressureFill {
    Repeat { ticks: u64, period: u64, phase_ticks: u64 },
    Cap { ticks: u64, changing: Vec<String> },
}

impl BackpressureFill {
    pub(super) fn ticks(&self) -> u64 {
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
    pub item: crate::ItemRef,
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
    pub fluid_balance: Option<Value>,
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
    pub certification: Option<super::repeat_certificate::RepeatEvidence>,
}

/// The twelve result fields of a run (the run corpus's fields and `output_dropped_at_first_tick`)
#[derive(Debug, Clone, PartialEq)]
pub struct Fields {
    /// What the loss trials found, where the run asked for them
    pub disturbance_trial: Option<crate::loss::Outcome>,
    pub stability_check: Stability,
    pub state_repeat: Option<StateRepeat>,
    pub repeat_proof: Option<super::repeat_ledger::RepeatProof>,
    pub return_witness: Option<Box<super::return_witness::ReturnWitness>>,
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
#[derive(serde::Serialize, Debug, Clone, Default, PartialEq)]
pub struct Loops {
    pub prepare: Option<u64>,
    /// The plan's second prepare, on every lane a dead end (`craftsWithBackpressure`), where the plan asked for it
    pub backpressure_prepare: Option<u64>,
    pub fill: Option<u64>,
    pub warm_up: u64,
    /// The recorded span, with the ticks of `record_next_repeat` after it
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

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, Default, PartialEq)]
pub(crate) struct LoopWork {
    pub stepped: u64,
    pub left_out: u64,
    pub proved: bool,
    /// Previously stepped ticks still included in the run's legacy credit.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub credited: u64,
    /// The part of this call's loss replay resumed from a generation-owned continuation.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub continuation_credited: u64,
    /// Warm-up or fill ticks skipped by restoring a kept post-warm-up world in this session.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub warmup_reused: u64,
}

fn is_zero(n: &u64) -> bool { *n == 0 }

impl LoopWork {
    pub fn stepped(stepped: u64) -> Self {
        Self { stepped, ..Self::default() }
    }

    pub fn preparation(ticks: u64, executed: bool) -> Self {
        if executed {
            Self::stepped(ticks)
        } else {
            Self { credited: ticks, ..Self::default() }
        }
    }

    fn reuse(&mut self, credit_left_out: bool) {
        self.credited += self.stepped + if credit_left_out { self.left_out } else { 0 };
        self.stepped = 0;
        self.continuation_credited = 0;
        self.warmup_reused = 0;
        self.left_out = 0;
        self.proved = false;
    }
}

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, Default, PartialEq)]
pub(crate) struct LoopLedger {
    pub prepare: Option<LoopWork>,
    pub backpressure_prepare: Option<LoopWork>,
    pub fill: Option<LoopWork>,
    pub warm_up: LoopWork,
    pub span: LoopWork,
    pub extra_span: Option<LoopWork>,
    pub loss: Option<LoopWork>,
    pub cut_reasons: super::repeat::CutReasons,
}

impl LoopLedger {
    pub(crate) fn reuse(&mut self) {
        for entry in [&mut self.prepare, &mut self.backpressure_prepare, &mut self.fill, &mut self.extra_span].into_iter().flatten() {
            entry.reuse(false);
        }
        self.warm_up.reuse(false);
        self.span.reuse(false);
        if let Some(loss) = &mut self.loss { loss.reuse(true); }
        self.cut_reasons = super::repeat::CutReasons::default();
    }
}

pub struct RunOutcome {
    /// What its compact members count toward the bounds of a session's kept answers
    pub(crate) answer_size: crate::session::AnswerSize,
    pub fields: Fields,
    pub loops: Loops,
    pub(crate) loop_ledger: LoopLedger,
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
    pub(crate) priced_span: Option<PricedSpan>,
    /// `fuel_levels`, where `Members::fuel_levels` and the option asked for it (recording/fuel.rs)
    pub fuel_levels: Option<Vec<crate::fuel::Series>>,
    /// `timeline_recording`'s values, where `Members::timeline_recording` and the option asked for it (recording/timeline.rs
    /// `Timeline::value`)
    pub timeline_recording: Option<Value>,
    /// The warm-up's shadow, where `Members::shadow` asked for it (its row by `Shadow::row`)
    pub shadow: Option<crate::shadow::Shadow>,
    /// The plan's transfers and lcm values, where `Members::transfer_plan` asked for them
    pub transfer_plan: Option<TransferPlan>,
    /// What `copyLaneTakes` gives, in its shape, where `Members::copies` asked for it
    pub copies: Option<Box<RawValue>>,
    /// The output cycle plan as a caller reads it, where `Members::output_cycle_plan` asked for it
    pub output_cycle_plan: Option<Res<OutputCyclePlanRead>>,
    /// The plan's side marks and each entity's counts, where `Members::plan_marks` asked
    pub plan_marks: Option<PlanMarks>,
    /// What `runAlone`'s recorders give, in the member's shape (recording/drops.rs), where `Members::drops` asked for it
    pub drops: Option<Box<RawValue>>,
    pub output_block_rows: Option<Vec<Vec<[f64; 2]>>>,
    pub final_hand_drops: Option<f64>,
    pub timetable: Option<Vec<crate::timetable::Record>>,
    pub first_cycle_stability: Option<Stability>,
    /// What the copies made at each end the run was asked at, where the request has `go_on_at`: `{count, made,
    /// last_tick}` an end, in order, the end it stopped at included
    pub copies_at_ends: Option<Vec<Box<RawValue>>>,
    /// Where the config states `output_lines`: each drop's status, the judged window and the hands of the installed drops
    /// (build/output_belt.rs `lines_member`)
    pub output_lines: Option<Box<RawValue>>,
    /// The span's Activations, where `Members::wake_activations` asked for them: `[tick, inserter id, cause]` each in the
    /// order made, `tick` the span's tick it was made in from 0 (the index the stock records that tick at)
    pub wake_activations: Option<Vec<Value>>,
}

pub(crate) enum PricedSpan {
    Proved {
        repeat: StateRepeat,
        stock: Box<crate::stock::Stock>,
        ticks_added: i64,
        return_witness: Option<Box<super::return_witness::ReturnWitness>>,
    },
    Sampled { reason: super::repeat_ledger::ForkReason, ticks_added: i64 },
}

/// What the run's plan holds of its transfers (`SerializableTransferPlan`, with the lcm the run used)
#[derive(Debug, Clone)]
pub struct TransferPlan {
    pub recipe_lcm: f64,
    pub computed_lcm: f64,
    /// Per inserter or drill in the plan's order: its id, its items with the numerator and denominator of their
    /// transfers a cycle, its stack size
    pub entities: Vec<(String, Vec<(crate::ItemRef, f64, f64)>, f64)>,
    /// `crafting_shares` (`plannedCraftingShares`): by machine id, sorted by id; an `Err` names what is not ported
    pub crafting_shares: Res<Vec<(String, f64)>>,
    /// `late_output_hands` (`EnableControlFactory.late_output_hands`): the ids, sorted
    pub late_output_hands: Vec<String>,
    /// `late_output_hands_check` (`lateOutputHandsCheckOf`), only in a planning run with late output hands, filled or not
    pub late_output_hands_check: Option<LateOutputHandsCheck>,
}

/// `LateOutputHandsCheck`: what a planning run with late output hands moved over the repeat its warm-up proved
#[derive(Debug, Clone, PartialEq)]
pub struct LateOutputHandsCheck {
    /// The window cycles the warm-up's state repeats over, but for the stock of a chest that only fills; none where it proved no repeat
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
/// The state repeats without the stock of a chest that only fills (`FinishedWarmUp.late_repeat_ticks`).
/// Nothing counted (`holds` false) where no repeat was proved, where the repeat or the warm-up is not a whole number of
/// window cycles, where the repeat reaches the tick budget or where its first window cycle was not read.
pub(super) fn late_output_hands_check_of(w: f64, repeat_ticks: Option<i64>, warm_up_ran: u64, at_cycle_starts: &[f64], dropped_at_recorded_end: f64, expected_a_cycle: f64) -> LateOutputHandsCheck {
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
                .map(|t| (t.entity.clone(), t.items.iter().map(|(i, f)| (i.clone(), f.numerator(), f.denominator())).collect(), t.items_per_count))
                .collect(),
        }
    }
}

/// Final output containers with no taker and no room for the item carried into them.
pub(super) fn full_output_chests(world: &World, outputs: &[usize], labels: &Labels) -> Vec<FullOutputStock> {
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

pub enum ClockResult {
    Run(RunOutcome),
    PhaseCrossings(Value),
}

/// The output cycle plan of a run as a caller reads it
#[derive(Debug, Clone)]
pub struct OutputCyclePlanRead {
    /// `total_duration_ticks`: the Fraction's numerator and denominator
    pub total_duration_ticks: (f64, f64),
    /// `total_duration.ticks`
    pub total_duration: f64,
    pub fluid_per_cycle: Option<(f64, f64)>,
    /// `fractional_swings_enabled`: set where the sub-cycles are (`cycle_multiplier` above 1, output-cycle.ts 268-289)
    pub fractional_swings_enabled: bool,
    pub cycle_multiplier: Option<f64>,
    /// `swing_distribution`: each entity's swings a sub-cycle, sorted by id (code units), where `cycle_multiplier` is set
    pub swing_distribution: Option<Vec<(String, Vec<f64>)>>,
    pub terminal_swing_count_overridden: bool,
    /// `target_production_rate.machine_production_rate.item`
    pub target_item: crate::ItemRef,
    /// `production_rate.counts`: "made" or "destroyed"
    pub counts: &'static str,
    /// `output_machine_state_machines`, `output_inserters`, `all_output_inserters`: ids in the plan's order
    pub output_machines: Vec<String>,
    pub output_inserters: Vec<String>,
    pub all_output_inserters: Vec<String>,
    /// `duration.ticks`: the run's window cycle, the plan's cycle at its recipe lcm
    pub window_cycle_ticks: f64,
}

impl OutputCyclePlanRead {
    pub fn of(plan: &Plan, target_item: &crate::ItemRef) -> Res<OutputCyclePlanRead> {
        let swing_distribution = plan.cycle_multiplier.map(|_| {
            let mut d = plan.swing_distribution.clone();
            d.sort_by(|a, b| a.0.cmp(&b.0));
            d
        });
        Ok(OutputCyclePlanRead {
            total_duration_ticks: (plan.total_duration_ticks.numerator(), plan.total_duration_ticks.denominator()),
            total_duration: plan.total_duration_ticks.to_decimal(),
            fluid_per_cycle: plan.fluid_per_cycle.map(|amount| (amount.numerator(), amount.denominator())),
            fractional_swings_enabled: plan.cycle_multiplier.is_some(),
            cycle_multiplier: plan.cycle_multiplier,
            swing_distribution,
            terminal_swing_count_overridden: plan.swings_overridden,
            target_item: target_item.clone(),
            counts: if plan.counts_destroyed() { "destroyed" } else { "made" },
            output_machines: plan.output_machines.clone(),
            output_inserters: plan.output_inserters.clone(),
            all_output_inserters: plan.all_output_inserters.clone(),
            window_cycle_ticks: plan.window_cycle_ticks()?,
        })
    }
}

/// The planning member `plan_marks`: what TypeScript keeps beside its
/// output cycle plan by the object's identity (`fractionalStartOf`, `plannedTerminalSwingCount`,
/// `plannedWithFractionalSwings`) and each entity's counts that `serializable_transfer_plan` does not carry
#[derive(Debug, Clone)]
pub struct PlanMarks {
    /// `fractionalStartOf`: numerator and denominator; none for a destroyed target
    pub fractional_start: Option<(f64, f64)>,
    /// `plannedTerminalSwingCount`: the swings a cycle as a double; none for a destroyed target
    pub planned_terminal_swing_count: Option<f64>,
    pub output_swing_pruning: Option<(u64, Vec<u64>)>,
    /// `plannedWithFractionalSwings`: a made target's plan asked with fractional swings
    pub planned_with_fractional_swings: bool,
    pub has_output_shares: bool,
    pub unused_machines: Vec<crate::plan::UnusedMachine>,
    /// Each entity in the plan's order: its id, `total_transfer_count` and `needed_transfer_count` as numerator and denominator
    pub transfer_counts: Vec<(String, (f64, f64), Option<(f64, f64)>)>,
}

impl PlanMarks {
    pub fn of(plan: &Plan, fractional_swings: bool) -> PlanMarks {
        let made = !plan.counts_destroyed();
        let pair = |f: &crate::fraction::Fraction| (f.numerator(), f.denominator());
        PlanMarks {
            fractional_start: plan.fractional_start.as_ref().map(pair),
            planned_terminal_swing_count: made.then(|| plan.swings.to_decimal()),
            output_swing_pruning: plan.output_swing_pruning.clone(),
            planned_with_fractional_swings: made && fractional_swings,
            has_output_shares: plan.has_output_shares,
            unused_machines: plan.unused.clone(),
            transfer_counts: plan.transfers.iter().map(|t| (t.entity.clone(), pair(&t.total), t.needed.as_ref().map(pair))).collect(),
        }
    }
}
