//! The member `loss_feeds` of a run with loss trials: what each cut did to each feed, read beside the run and observing
//! nothing else. At each cut and its restore the run's reader is told the World (`execution/loss.rs` `tell`): every inserter's
//! pickups between the two, by id, are the feeds' takes while the item was gone. The run's loss series (the finished crafts
//! over every machine after each tick) gives the crafts finished in the cut's last bin. Per trial with a cut, in order:
//! `{cut_tick, restore_tick, bin_ticks, picked_up: {<inserter id>: items}, crafts_in_last_bin}`, the ticks counted from the
//! start of the trials. The series is kept for the whole run, so the member is for a run of few trials.
use crate::config;
use crate::contracts::response;
use crate::run::{self, RunInput};
use crate::world::World;
use serde_json::{json, Map, Value};

pub(crate) const ON_COPIES: &str = "loss_feeds: a run of the copies (not ported)";

/// The World where the reader was told it: the trials' start, a cut or a restore
struct Mark {
    at: &'static str,
    tick: i64,
    picked: Vec<f64>,
    crafts: f64,
}

/// The run's answer text with the member `loss_feeds`
pub(crate) fn answer(input: &RunInput) -> Result<String, String> {
    if input.copies.is_some() {
        return Err(ON_COPIES.into());
    }
    let ids = config::build_for_run(input.config, input.data)?.inserter_ids();
    let mut marks: Vec<Mark> = Vec::new();
    let mut read = |at: &str, world: &World| {
        let at = match at {
            "loss_start" => "loss_start",
            "cut" => "cut",
            "restore" => "restore",
            _ => return,
        };
        marks.push(Mark { at, tick: world.tick, picked: world.inserters.iter().map(|a| a.items_picked_up).collect(),
            crafts: world.machines.iter().fold(0.0, |sum, m| sum + m.products_finished as f64) });
    };
    let run::ClockResult::Run(outcome) = run::clock_run(input, Some(&mut read))? else {
        return Err("loss_feeds: a run of the phase crossings".into());
    };
    let feeds = feeds_of(&marks, &ids, outcome.loss_series.as_deref(), outcome.loss_args.as_ref().map(|a| a.bin_ticks))?;
    Ok(response::outcome_text_with(&outcome, input.members, response::Beside { loss_feeds: Some(&feeds), ..Default::default() }))
}

fn feeds_of(marks: &[Mark], ids: &[String], series: Option<&[crate::loss::TickSums]>, bin_ticks: Option<i64>) -> Result<Value, String> {
    let (Some(series), Some(bin)) = (series, bin_ticks) else { return Ok(json!([])) };
    let start = marks.iter().find(|m| m.at == "loss_start").ok_or("loss_feeds: no start of the trials")?.tick;
    // the finished crafts after tick `tick` of the trials (series[k] is after the (k + 1)th tick from the start)
    let crafts_after = |tick: i64| -> Result<f64, String> {
        let k = usize::try_from(tick - start - 1).map_err(|_| "loss_feeds: a tick before the trials")?;
        series.get(k).map(|sums| sums[2]).ok_or_else(|| "loss_feeds: a tick past the loss series".into())
    };
    let mut feeds = Vec::new();
    let mut at = marks.iter().filter(|m| m.at != "loss_start");
    while let Some(cut) = at.next() {
        let restore = at.next().filter(|m| m.at == "restore" && cut.at == "cut").ok_or("loss_feeds: a cut without its restore")?;
        if cut.picked.len() != ids.len() || restore.picked.len() != ids.len() {
            return Err("loss_feeds: the World holds another count of inserters than the build".into());
        }
        if restore.tick > start && crafts_after(restore.tick)? != restore.crafts {
            return Err("loss_feeds: the loss series and the World disagree at the restore".into());
        }
        let from = (restore.tick - bin).max(cut.tick);
        let before = if from == cut.tick { cut.crafts } else { crafts_after(from)? };
        let picked: Map<String, Value> = ids.iter().enumerate().map(|(k, id)| (id.clone(), json!(restore.picked[k] - cut.picked[k]))).collect();
        feeds.push(json!({"cut_tick": cut.tick - start, "restore_tick": restore.tick - start, "bin_ticks": bin,
            "picked_up": picked, "crafts_in_last_bin": restore.crafts - before}));
    }
    Ok(Value::Array(feeds))
}

#[cfg(test)]
mod tests {
    use crate::contracts::request::{Operation, Request};
    use crate::config::RadiusTable;
    use crate::session::Session;
    use serde_json::{json, Value};

    /// Two parts with no item in common: iron off a belt into a gear machine whose gears a clocked hand puts in a chest, and
    /// copper off a belt into a cable machine whose cable an Always-on hand voids. A cut of iron stops the first part only.
    fn two_parts() -> Value {
        let item = |name: &str| json!({"name": name, "quality": "normal"});
        let lane = |name: &str| json!({"ingredient": item(name), "stack_size": 4, "lane_end": {"kind": "infinite"}});
        let always = json!({"enable_control": {"mode": "ALWAYS"}});
        json!({
            "setpoint": {"item": item("iron-gear-wheel"), "items_per_second": 2.5, "copies": 1},
            "machines": [
                {"id": 1, "recipe": item("iron-gear-wheel"), "productivity": 0, "crafting_speed": 1.25},
                {"id": 2, "recipe": item("copper-cable"), "productivity": 0, "crafting_speed": 1.25}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 2, "overrides": always},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 240, "ranges": [{"start": 0, "end": 59}]}}},
                {"id": 3, "source": {"type": "belt", "id": 2}, "sink": {"type": "machine", "id": 2}, "stack_size": 2, "overrides": always},
                {"id": 4, "source": {"type": "machine", "id": 2}, "sink": {"type": "chest", "id": 2}, "stack_size": 2, "overrides": always}
            ],
            "belts": [
                {"id": 1, "type": "turbo-transport-belt", "lanes": [lane("iron-plate"), {"ingredient": null, "stack_size": 4}]},
                {"id": 2, "type": "turbo-transport-belt", "lanes": [lane("copper-plate"), {"ingredient": null, "stack_size": 4}]}
            ],
            "chests": [
                {"id": 1, "type": "buffer-chest", "storage_size": 4800, "item_filter": item("iron-gear-wheel")},
                {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
            ]
        })
    }

    /// One trial that lasts until the build stops, cut at the start of the window cycle: the iron's supply
    fn iron_cut() -> Value {
        json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 2, "simulate_window_cycles": 2,
            "factorio_states": false, "disturbance_trial": {"loss": {"kind": "supply", "item": {"name": "iron-plate", "quality": "normal"}},
                "window_cycle_ticks": 240, "expected_output_items": 2, "places": [0], "shares": [1]}})
    }

    fn answer(members: Value) -> Result<Value, String> {
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        let text = json!({"config": "", "options": "", "members": members}).to_string();
        let Operation::Run { members, .. } = Request::read(&text)?.operation else { unreachable!() };
        let output = session.run(&two_parts().to_string(), &iron_cut().to_string(), None, members)?;
        Ok(serde_json::from_str(&output).unwrap())
    }

    #[test]
    fn a_cut_names_each_feeds_pickups_and_the_crafts_of_its_last_window_cycle() {
        let with = answer(json!({"loss_feeds": true})).expect("a run with the member loss_feeds");
        let feeds = with["loss_feeds"].as_array().expect("the member loss_feeds");
        assert_eq!(feeds.len(), 1, "one trial with a cut: {feeds:?}");
        let feed = &feeds[0];
        // the copper part never stops, so the cut lasts to the cap of 200 window cycles
        let trial = &with["fields"]["disturbance_trial"]["trials"][0];
        assert_eq!(trial["loss_ticks"].as_f64(), Some(200.0 * 240.0), "{trial}");
        assert_eq!(trial["stopped_after_ticks"], Value::Null, "{trial}");
        assert_eq!(feed["restore_tick"].as_f64().unwrap() - feed["cut_tick"].as_f64().unwrap(), 200.0 * 240.0, "{feed}");
        assert_eq!(feed["bin_ticks"], json!(240));
        // the hand on the cut belt takes nothing while the item is gone; the hand of the other part goes on taking
        assert_eq!(feed["picked_up"]["inserter:1"].as_f64(), Some(0.0), "{feed}");
        assert!(feed["picked_up"]["inserter:3"].as_f64().unwrap() > 0.0, "{feed}");
        assert!(feed["crafts_in_last_bin"].as_f64().unwrap() > 0.0, "{feed}");
        // the member observes and changes nothing: the answer without it is the same in every other member but the
        // loop ledger, which counts work (an observed run proves no repeat of a cut, so it jumps none)
        let mut without = answer(json!({})).unwrap();
        let mut with = with.clone();
        for member in ["loss_feeds", "loop_ledger"] {
            with.as_object_mut().unwrap().remove(member);
            without.as_object_mut().unwrap().remove(member);
        }
        assert_eq!(with, without);
    }

    #[test]
    fn the_member_is_refused_on_a_run_of_the_copies() {
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        let text = json!({"config": "", "options": "", "members": {"loss_feeds": true}}).to_string();
        let Operation::Run { members, .. } = Request::read(&text).unwrap().operation else { unreachable!() };
        let layout = json!({"rows": [], "copies": {"later": []}}).to_string();
        let refused = session.run(&two_parts().to_string(), &iron_cut().to_string(), Some(&layout), members).unwrap_err();
        assert!(refused.contains("loss_feeds"), "{refused}");
    }
}
