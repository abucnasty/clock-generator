use crate::serialization::json_numbers::codec_number;
use crate::serialization::undefined;
use serde_json::{json, Value};

/// The plan's transfers as `SerializableTransferPlan` (swing-counts.ts 203-226), with `recipe_lcm` and `computed_lcm`:
/// `{recipe_lcm, computed_lcm, serializable_transfer_plan: {entities: [...], computed_lcm}}`
pub fn transfer_plan_as_value(t: &crate::run::TransferPlan) -> Value {
    let entities: Vec<Value> = t
        .entities
        .iter()
        .map(|(id, items, stack)| {
            let (kind, number) = id.split_once(':').unwrap_or((id.as_str(), ""));
            let number: f64 = number.parse().unwrap_or(f64::NAN);
            json!({
                "entity_id": id,
                "entity_type": kind,
                "entity_number": codec_number(number),
                "item_transfers": items.iter().map(|(name, n, d)| json!({"item_name": name, "numerator": codec_number(*n), "denominator": codec_number(*d)})).collect::<Vec<Value>>(),
                "stack_size": codec_number(*stack),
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
    // only in a run with `fill_late_output_hands` (a trailing key): `{repeat_window_cycles, output_items, expected_items,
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
