//! Replay a recurring window of a solid build with one electric belt drill.

use std::collections::HashSet;

use crate::belts::Stock;
use crate::keys::StateKey;
use crate::world::{advance_bar, ContainerKind, ControlKind, Drop, Target, World};

struct Boundary {
    tick: i64,
    key: StateKey,
    progress: f64,
    ore_placed: f64,
    counts: Vec<f64>,
}

// Visit the monotone counters that the replay advances. Reading a snapshot performs no writes.
fn counters(world: &mut World, mut visit: impl FnMut(f64) -> Option<f64>) {
    let mut update = |value: &mut f64| {
        if let Some(credited) = visit(*value) {
            *value = credited;
        }
    };
    for arm in &mut world.inserters {
        update(&mut arm.items_picked_up);
        update(&mut arm.items_dropped);
        if let Some((_, dropped)) = &mut arm.target_dropped {
            update(dropped);
        }
    }
    for machine in &mut world.machines {
        update(&mut machine.total_crafted);
        update(&mut machine.results_placed);
    }
    for lane in &mut world.belts.shared_lanes {
        update(&mut lane.supplied);
        update(&mut lane.drained);
    }
    update(&mut world.drills[0].results_placed);
    for machine in &mut world.machines {
        for count in [&mut machine.craft_count, &mut machine.crafts_started, &mut machine.products_finished,
            &mut machine.crafts_seen, &mut machine.starts_seen] {
            if let Some(credited) = visit(*count as f64) {
                *count = credited as i64;
            }
        }
    }
    if let Some(leads) = &mut world.leads {
        if let Some(credited) = visit(leads.given as f64) {
            leads.given = credited as u64;
        }
    }
}

fn integral(value: f64) -> bool {
    (0.0..(1u64 << 53) as f64).contains(&value) && value.fract() == 0.0
}

/// The bar is independent of the absolute tick and of the reason the drill was allowed to work.
/// Equal ore emissions on each working tick imply identical held ore and lane offers on every wall tick.
fn replay(reference: f64, mut progress: f64, step: f64, time: f64, working: usize) -> Option<f64> {
    let mut reference = reference;
    for _ in 0..working {
        if advance_bar(&mut reference, step, time) != advance_bar(&mut progress, step, time) {
            return None;
        }
    }
    Some(progress)
}

/// Recover the count of working ticks from the observed ordinary bars and ore. The pair
/// (ore mined, ordinary bar) is strictly increasing on each working tick.
fn work_steps(before: f64, after: f64, ore: f64, step: f64, time: f64, period: usize) -> Option<usize> {
    let mut progress = before;
    let mut mined = 0.0;
    for n in 0..=period {
        if mined == ore && progress.to_bits() == after.to_bits() {
            return Some(n);
        }
        let previous = progress;
        let items = advance_bar(&mut progress, step, time);
        if items > 0.0 {
            mined += items;
        } else if progress <= previous {
            return None;
        }
        if mined > ore {
            return None;
        }
    }
    None
}

#[derive(Default)]
pub(super) struct DrillWarmup {
    previous: Option<Boundary>,
    drill_words: HashSet<u64>,
}

impl DrillWarmup {
    pub(super) fn eligible(world: &World) -> bool {
        let [drill] = world.drills.as_slice() else { return false };
        drill.energy.is_none()
            && drill.inert_bonus_bar()
            && drill.step > 0.0 && drill.step <= drill.mining_time && drill.mining_time.is_finite()
            && matches!(drill.target, Target::Belt { stack, .. } if integral(stack))
            && world.casting.is_none()
            && world.disturb.is_empty()
            && world.belts.output_belt.is_none()
            && world.belts.stocks.iter().all(|s| !matches!(s, Stock::Moving { .. }))
            && world.belts.shared_lanes.iter().all(|lane| lane.cuts.is_none() && lane.feeders.is_empty()
                && lane.supply.numerator == 0.0 && lane.infinite_end.is_none())
            && world.states.as_ref().is_none_or(|s| !s.game_states && !s.recording)
            && world.copies_record.is_none()
            && world.drops_record.is_none()
            && world.containers.iter().all(|c| match c.kind {
                ContainerKind::Constant => true,
                ContainerKind::Single { capacity, .. } => integral(capacity),
                _ => false,
            })
            && world.inserters.iter().all(|arm| arm.turning.is_none() && !matches!(arm.drop, Drop::Belt { .. })
                && arm.hand_size_of.iter().all(|&size| integral(size)))
            && world.machines.iter().all(|m| m.burner.is_none() && m.fluid_byproduct.is_none() && m.output_by_chance.is_none()
                && m.output_item.is_some() && m.by_products.is_empty() && integral(m.output_stack_size)
                && integral(m.output_amount) && integral(m.amount_per_bonus)
                && m.craft_needs.iter().chain(&m.craft_takes).all(|need| integral(need.required))
                && m.target.is_none())
            && world.inserters.iter().map(|a| &a.control.kind).chain([&drill.control.kind])
                .all(|control| matches!(control, ControlKind::Always | ControlKind::Never | ControlKind::Clock { .. }))
    }

    /// Observe only adjacent eligible legacy boundaries. The old key still owns the old early stop.
    /// A jump must also prove that no omitted legacy key can repeat: its drill word is new.
    pub(super) fn skip(&mut self, world: &mut World, period: i64, cycles: usize) -> Result<bool, String> {
        let drill = &world.drills[0];
        let (progress, step, time, ore_placed) = (drill.progress, drill.step, drill.mining_time, drill.results_placed);
        self.drill_words.insert(crate::keys::word(progress));
        // A just-seeded stock can affect a bent pickup until the second tick after its seed.
        if world.belts.stocks.iter().any(|stock| matches!(stock, Stock::Fed { seeded_at, .. } if *seeded_at >= world.tick - 1)) {
            return Ok(false);
        }
        let Some(key) = crate::world::repeat_key::drill_warmup_key(world, integral)? else {
            self.previous = None;
            return Ok(false);
        };
        let mut counts = Vec::new();
        counters(world, |v| {
            counts.push(v);
            None
        });
        let current = Boundary { tick: world.tick, key, progress, ore_placed, counts };
        let old = self.previous.replace(current);
        let current = self.previous.as_ref().unwrap();
        let Some(old) = old.filter(|p| current.tick - p.tick == period && p.key == current.key && cycles > 0) else { return Ok(false) };
        // Equal held stock makes the change in results placed equal to ore mined.
        let ore = current.ore_placed - old.ore_placed;
        let Some(working) = work_steps(old.progress, progress, ore, step, time, period as usize) else { return Ok(false) };
        let mut bar = progress;
        let mut words = self.drill_words.clone();
        for _ in 0..cycles {
            let Some(next) = replay(old.progress, bar, step, time, working) else { return Ok(false) };
            if !words.insert(crate::keys::word(next)) {
                return Ok(false);
            }
            bar = next;
        }
        let credits: Option<Vec<_>> = old.counts.iter().zip(&current.counts).map(|(&a, &b)| {
            let end = b + (b - a) * cycles as f64;
            (integral(a) && integral(b) && integral(end) && a <= b).then_some(end)
        }).collect();
        let Some(credits) = credits else { return Ok(false) };
        // a recorded timetable takes the left-out cycles as repeats of the last observed one
        if world.timetable.as_ref().is_some_and(|records| records.iter().any(|record| !record.can_repeat(period as usize))) {
            return Ok(false);
        }
        if let Some(records) = &mut world.timetable {
            for record in records.iter_mut() { record.repeat_last(period as usize, cycles); }
        }
        let mut credits = credits.into_iter();
        counters(world, |_| Some(credits.next().unwrap()));
        world.drills[0].progress = bar;
        let ticks = period * cycles as i64;
        world.tick += ticks;
        world.belts.skip_warmup_ticks(ticks);
        for arm in &mut world.inserters {
            if let Some(entered) = &mut arm.swing_entered_tick {
                *entered += ticks;
            }
            if let Some(arm) = &mut arm.arm {
                arm.last_move_tick += ticks as f64;
            }
        }
        if let Some(leads) = &mut world.leads {
            for lifted in leads.lifted.iter_mut().flatten().filter(|lifted| **lifted >= 0) {
                *lifted += ticks;
            }
        }
        if let Some(transfers) = &mut world.transfers {
            transfers.skip_warmup_ticks(ticks);
        }
        // These caches only avoid work. Rebuild them from the translated state.
        world.controls_changed();
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drift_replays_the_exact_bar_and_refuses_an_ore_phase_change() {
        let step = 2.5 / 60.0;
        let time = 1.0;
        let mut start = 0.0;
        for _ in 0..25 {
            advance_bar(&mut start, step, time);
        }
        let mut observed = start;
        for _ in 0..24 {
            advance_bar(&mut observed, step, time);
        }
        assert_ne!(start.to_bits(), observed.to_bits());
        assert_eq!(work_steps(start, observed, 1.0, step, time, 24), Some(24));
        let mut expected = observed;
        for _ in 0..24 {
            advance_bar(&mut expected, step, time);
        }
        assert_eq!(replay(start, observed, step, time, 24), Some(expected));
        assert_eq!(replay(0.0, start, step, time, 24), None);
    }

    /// Items a second at a mining time of 0.5: just under, at and well over one item a tick
    #[test]
    fn the_replay_counts_the_ore_of_a_fast_drill_as_stepping_does() {
        for (rate, ore) in [(59.5, 24.0), (60.0, 24.0), (92.5, 37.0), (505.0, 202.0)] {
            let (step, time) = (rate / 120.0, 0.5);
            let start = 0.125;
            let mut observed = start;
            let mut mined = 0.0;
            for _ in 0..24 {
                mined += advance_bar(&mut observed, step, time);
            }
            assert_eq!(mined, ore, "{rate} a second");
            assert_eq!(work_steps(start, observed, ore, step, time, 24), Some(24), "{rate} a second");
            // the same ore on every tick replays to the bar that stepping gives
            let mut expected = start;
            for _ in 0..24 { advance_bar(&mut expected, step, time); }
            assert_eq!(replay(start, start, step, time, 24), Some(expected), "{rate} a second");
        }
        // 92.5 a second mines one or two items a tick, in another order from another bar
        assert_eq!(replay(0.0, 0.25, 92.5 / 120.0, 0.5, 24), None);
    }

    #[test]
    fn the_replayed_start_keeps_the_judged_run_and_its_observers() {
        use crate::config::{self, RadiusTable};
        use crate::contracts::{options::RunOptions, request::Members};
        use crate::execution::outcome::ClockResult;
        use crate::execution::run::{clock_run, RunInput};
        use serde_json::{json, Value};

        let mut value: Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json"
        )).unwrap();
        value.as_object_mut().unwrap().remove("format");
        value["overrides"] = json!({"terminal_swing_count": 24});
        value["drills"]["configs"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        for (arm, ranges) in [
            (0, json!([{"start":482,"end":490},{"start":1250,"end":1258},{"start":2018,"end":2026},{"start":2786,"end":2794}])),
            (1, json!([{"start":1,"end":576}])),
        ] {
            value["inserters"][arm]["overrides"] = json!({
                "enable_control": {"mode": "CLOCKED", "ranges": ranges, "window_cycle_ticks": 2880}
            });
        }
        let config = config::config_of_value(value).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let options = RunOptions { cold_start: Some(true), factorio_states: Some(false), window_cycle_ticks: Some(2880.0),
            machine_stock: Some(true), ..Default::default() };
        let members = Members { transfers: true, transitions: true, stock: true, shadow: true, wake_activations: true,
            ..Default::default() };
        let input = RunInput { config: &config, options: &options, data: &data, radius: &RadiusTable::builtin(),
            prepared: None, loss_series: false, members, copies: None };
        let ClockResult::Run(full) = clock_run(&input, Some(&mut |_, _| {})).unwrap() else {
            panic!("expected the full clock run");
        };
        let ClockResult::Run(replayed) = clock_run(&input, None).unwrap() else {
            panic!("expected the replayed clock run");
        };
        assert_eq!(full.loop_ledger.warm_up.stepped, 28800);
        assert!(replayed.loop_ledger.warm_up.left_out > 0);
        let answer = |run| {
            let mut value = serde_json::from_str::<Value>(&crate::answer_text::outcome_text(run, members)).unwrap();
            value.as_object_mut().unwrap().remove("loop_ledger");
            value
        };
        assert!(answer(&full) == answer(&replayed), "the replay changed the clock answer");
    }

    /// The replay records the cycles it leaves out into a run's timetable, so a run that records one leaves out the same
    /// warm-up as the same run without one, and its timetable is the one the whole warm-up stepped records
    #[test]
    fn a_recorded_timetable_keeps_the_drill_warmup_replay_and_records_the_replayed_cycles() {
        use crate::config::{self, RadiusTable};
        use crate::contracts::{options::RunOptions, request::Members};
        use crate::execution::outcome::ClockResult;
        use crate::execution::run::{clock_run, RunInput};
        use serde_json::{json, Value};

        let mut value: Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json"
        )).unwrap();
        value.as_object_mut().unwrap().remove("format");
        value["overrides"] = json!({"terminal_swing_count": 24});
        value["drills"]["configs"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        for (arm, ranges) in [
            (0, json!([{"start":482,"end":490},{"start":1250,"end":1258},{"start":2018,"end":2026},{"start":2786,"end":2794}])),
            (1, json!([{"start":1,"end":576}])),
        ] {
            value["inserters"][arm]["overrides"] = json!({
                "enable_control": {"mode": "CLOCKED", "ranges": ranges, "window_cycle_ticks": 2880}
            });
        }
        let config = config::config_of_value(value).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let members = Members { stock: true, ..Default::default() };
        // a reader turns the replay off: the run steps its whole warm-up
        let run = |record_timetable: Option<bool>, stepped: bool| {
            let options = RunOptions { cold_start: Some(true), factorio_states: Some(false), window_cycle_ticks: Some(2880.0),
                machine_stock: Some(true), record_timetable, ..Default::default() };
            let input = RunInput { config: &config, options: &options, data: &data, radius: &RadiusTable::builtin(),
                prepared: None, loss_series: false, members, copies: None };
            let mut reader = |_: &str, _: &crate::world::World| {};
            let ClockResult::Run(run) = clock_run(&input, if stepped { Some(&mut reader) } else { None }).unwrap() else {
                panic!("expected a clock run")
            };
            run
        };
        let quiet = run(None, false);
        let recorded = run(Some(true), false);
        let stepped = run(Some(true), true);
        assert!(quiet.timetable.is_none());
        assert!(quiet.loop_ledger.warm_up.left_out > 0, "the quiet run must replay its drill warm-up");
        assert_eq!(quiet.loop_ledger.warm_up.stepped + quiet.loop_ledger.warm_up.left_out, 28800);
        assert_eq!(stepped.loop_ledger.warm_up.stepped, 28800);
        assert_eq!(stepped.loop_ledger.warm_up.left_out, 0);
        assert_eq!((recorded.loop_ledger.warm_up.stepped, recorded.loop_ledger.warm_up.left_out),
            (quiet.loop_ledger.warm_up.stepped, quiet.loop_ledger.warm_up.left_out));
        let table = |run: &crate::execution::outcome::RunOutcome| run.timetable.clone().expect("a recorded timetable");
        assert!(!table(&stepped).is_empty());
        assert!(table(&recorded) == table(&stepped), "the replayed cycles differ from the stepped ones in the timetable");
        let answer = |run| {
            let mut value = serde_json::from_str::<Value>(&crate::answer_text::outcome_text(run, members)).unwrap();
            value.as_object_mut().unwrap().remove("loop_ledger");
            value
        };
        assert!(answer(&recorded) == answer(&stepped), "the replay changed the recorded answer");
    }
}
