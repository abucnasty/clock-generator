//! The planning member `output_cycle_plan`: what a caller of a planning
//! run reads of its output cycle plan and is not in `transfer_plan`, as data. TypeScript's `OutputCyclePlan`
//! (crafting/sequence/cycle/output-cycle.ts 19-61) with the run's output inserters and machines (`PlannedOutputCycle`,
//! plan/unclocked-run.ts 2422-2430) and its window cycle (`duration.ticks`).
#![forbid(unsafe_code)]

use serde_json::{json, Value};

use crate::codec::codec_number;
use crate::plan::Plan;

type Res<T> = Result<T, String>;

/// The output cycle plan of a run as a caller reads it
#[derive(Debug, Clone)]
pub struct OutputCyclePlanRead {
    /// `total_duration_ticks`: the Fraction's numerator and denominator
    pub total_duration_ticks: (f64, f64),
    /// `total_duration.ticks`
    pub total_duration: f64,
    /// `fractional_swings_enabled`: set where the sub-cycles are (`cycle_multiplier` above 1, output-cycle.ts 268-289)
    pub fractional_swings_enabled: bool,
    pub cycle_multiplier: Option<f64>,
    /// `swing_distribution`: each entity's swings a sub-cycle, sorted by id (code units), where `cycle_multiplier` is set
    pub swing_distribution: Option<Vec<(String, Vec<f64>)>>,
    pub terminal_swing_count_overridden: bool,
    /// `target_production_rate.machine_production_rate.item`
    pub target_item: String,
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
    pub fn of(plan: &Plan, target_item: &str) -> Res<OutputCyclePlanRead> {
        let swing_distribution = plan.cycle_multiplier.map(|_| {
            let mut d = plan.swing_distribution.clone();
            d.sort_by(|a, b| a.0.cmp(&b.0));
            d
        });
        Ok(OutputCyclePlanRead {
            total_duration_ticks: (plan.total_duration_ticks.numerator(), plan.total_duration_ticks.denominator()),
            total_duration: plan.total_duration_ticks.to_decimal(),
            fractional_swings_enabled: plan.cycle_multiplier.is_some(),
            cycle_multiplier: plan.cycle_multiplier,
            swing_distribution,
            terminal_swing_count_overridden: plan.swings_overridden,
            target_item: target_item.to_string(),
            counts: if plan.counts_destroyed() { "destroyed" } else { "made" },
            output_machines: plan.output_machines.clone(),
            output_inserters: plan.output_inserters.clone(),
            all_output_inserters: plan.all_output_inserters.clone(),
            window_cycle_ticks: plan.window_cycle_ticks()?,
        })
    }

    /// The member as its codec value (an unset number or list as `{"~":"u"}`), members in a fixed order (the
    /// core's serde_json keeps insertion order: `preserve_order`), which a comparison reads
    pub fn as_value(&self) -> Value {
        let unset = || json!({"~": "u"});
        let numbers = |v: &[f64]| Value::Array(v.iter().map(|&x| codec_number(x)).collect());
        let mut o = serde_json::Map::new();
        o.insert("total_duration_ticks".into(), numbers(&[self.total_duration_ticks.0, self.total_duration_ticks.1]));
        o.insert("total_duration".into(), codec_number(self.total_duration));
        o.insert("fractional_swings_enabled".into(), json!(self.fractional_swings_enabled));
        o.insert("cycle_multiplier".into(), self.cycle_multiplier.map_or_else(unset, codec_number));
        o.insert(
            "swing_distribution".into(),
            self.swing_distribution.as_ref().map_or_else(unset, |d| Value::Array(d.iter().map(|(id, s)| json!([id, numbers(s)])).collect())),
        );
        o.insert("terminal_swing_count_overridden".into(), json!(self.terminal_swing_count_overridden));
        o.insert("target_item".into(), json!(self.target_item));
        o.insert("counts".into(), json!(self.counts));
        o.insert("output_machines".into(), json!(self.output_machines));
        o.insert("output_inserters".into(), json!(self.output_inserters));
        o.insert("all_output_inserters".into(), json!(self.all_output_inserters));
        o.insert("window_cycle_ticks".into(), codec_number(self.window_cycle_ticks));
        Value::Object(o)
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
    /// `plannedWithFractionalSwings`: a made target's plan asked with fractional swings
    pub planned_with_fractional_swings: bool,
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
            planned_with_fractional_swings: made && fractional_swings,
            transfer_counts: plan.transfers.iter().map(|t| (t.entity.clone(), pair(&t.total), t.needed.as_ref().map(pair))).collect(),
        }
    }

    /// The member as its codec value, members in a fixed order
    pub fn as_value(&self) -> Value {
        let unset = || json!({"~": "u"});
        let pair = |p: &(f64, f64)| json!([codec_number(p.0), codec_number(p.1)]);
        let mut o = serde_json::Map::new();
        o.insert("fractional_start".into(), self.fractional_start.as_ref().map_or_else(unset, pair));
        o.insert("planned_terminal_swing_count".into(), self.planned_terminal_swing_count.map_or_else(unset, codec_number));
        o.insert("planned_with_fractional_swings".into(), json!(self.planned_with_fractional_swings));
        o.insert(
            "transfer_counts".into(),
            Value::Array(self.transfer_counts.iter().map(|(id, total, needed)| json!([id, pair(total), needed.as_ref().map_or_else(unset, pair)])).collect()),
        );
        Value::Object(o)
    }
}
