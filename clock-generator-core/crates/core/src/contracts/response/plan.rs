use crate::execution::outcome::{OutputCyclePlanRead, PlanMarks};
use crate::serialization::json_numbers::codec_number;
use crate::serialization::undefined;
use serde_json::{json, Value};

/// The plan's transfers as `SerializableTransferPlan` (swing-counts.ts 203-226), with `recipe_lcm` and `computed_lcm`:
/// `{recipe_lcm, computed_lcm, serializable_transfer_plan: {entities: [...], computed_lcm}}`
pub fn transfer_plan_as_value(t: &crate::run::TransferPlan) -> Value {
    let entities: Vec<Value> = t
        .entities
        .iter()
        .map(|(id, items, items_per_count)| {
            let (kind, number) = id.split_once(':').unwrap_or((id.as_str(), ""));
            let number: f64 = number.parse().unwrap_or(f64::NAN);
            json!({
                "entity_id": id,
                "entity_type": kind,
                "entity_number": codec_number(number),
                "item_transfers": items.iter().map(|(name, n, d)| json!({"item_name": name, "numerator": codec_number(*n), "denominator": codec_number(*d)})).collect::<Vec<Value>>(),
                "items_per_count": codec_number(*items_per_count),
            })
        })
        .collect();
    let mut out = json!({
        "recipe_lcm": codec_number(t.recipe_lcm),
        "computed_lcm": codec_number(t.computed_lcm),
        "serializable_transfer_plan": {"entities": entities, "computed_lcm": codec_number(t.computed_lcm)},
        // the Map as its entries and the Set as its ids, sorted, as the comparison writes them; a refusal by its name
        "crafting_shares": match &t.crafting_shares {
            Ok(shares) => Value::Array(shares.iter().map(|(id, share)| json!([id, codec_number(*share)])).collect()),
            Err(why) => json!({"refused": why}),
        },
        "late_output_hands": t.late_output_hands,
    });
    // only in a run with late output hands, filled or not (a trailing key): `{repeat_window_cycles, output_items, expected_items,
    // holds}`, each count unset where it was not made
    if let Some(c) = &t.late_output_hands_check {
        let count = |x: Option<f64>| x.map_or_else(undefined, codec_number);
        out["late_output_hands_check"] = json!({
            "repeat_window_cycles": count(c.repeat_window_cycles), "output_items": count(c.output_items),
            "expected_items": count(c.expected_items), "holds": c.holds,
        });
    }
    out
}

impl OutputCyclePlanRead {
    /// The member as its codec value (an unset number or list as `{"~":"u"}`)
    pub fn as_value(&self) -> Value {
        let unset = || json!({"~": "u"});
        let numbers = |v: &[f64]| Value::Array(v.iter().map(|&x| codec_number(x)).collect());
        let mut o = serde_json::Map::new();
        o.insert("total_duration_ticks".into(), numbers(&[self.total_duration_ticks.0, self.total_duration_ticks.1]));
        o.insert("total_duration".into(), codec_number(self.total_duration));
        if let Some((n, d)) = self.fluid_per_cycle {
            o.insert("fluid_per_cycle".into(), numbers(&[n, d]));
        }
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

impl PlanMarks {
    /// The member as its codec value
    pub fn as_value(&self) -> Value {
        let unset = || json!({"~": "u"});
        let pair = |p: &(f64, f64)| json!([codec_number(p.0), codec_number(p.1)]);
        let mut o = serde_json::Map::new();
        o.insert("fractional_start".into(), self.fractional_start.as_ref().map_or_else(unset, pair));
        o.insert("planned_terminal_swing_count".into(), self.planned_terminal_swing_count.map_or_else(unset, codec_number));
        if let Some((wait, skipped)) = &self.output_swing_pruning {
            o.insert("output_swing_pruning".into(), json!({"wait": wait, "skipped": skipped}));
        }
        o.insert("planned_with_fractional_swings".into(), json!(self.planned_with_fractional_swings));
        if self.has_output_shares {
            o.insert("has_output_shares".into(), json!(true));
        }
        if !self.unused_machines.is_empty() {
            o.insert("unused_machines".into(), self.unused_machines.iter().map(|m| json!({"machine": m.machine, "off": m.off, "kept": m.kept})).collect());
        }
        o.insert(
            "transfer_counts".into(),
            Value::Array(self.transfer_counts.iter().map(|(id, total, needed)| json!([id, pair(total), needed.as_ref().map_or_else(unset, pair)])).collect()),
        );
        Value::Object(o)
    }
}
