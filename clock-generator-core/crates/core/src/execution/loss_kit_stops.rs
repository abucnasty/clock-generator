//! The stops of a supply between hands that belong together: the hands of an item that a machine needs for one hand of its
//! product. Where only part of them comes in, the product that stays can refuse the next hands without filling the output
//! hand, and a clock with no spare time then runs at part of its rate for good. The places and shares of the other trials
//! are the same for every clock and meet such a stop only by chance.
use super::{Gate, Res};
use crate::world::{Drop, Item, Pickup, World};

/// The most hands a stop keeps out
const MOST_HANDS: usize = 8;

/// The arms that bring the stopped item to a machine, and the number of their hands that belong together
struct Taker {
    arms: Vec<usize>,
    hands: usize,
}

fn takers_of(world: &World, gates: &[Gate], item: Item) -> Vec<Taker> {
    let stopped = |pickup: &Pickup| gates.iter().any(|gate| match (gate, pickup) {
        (Gate::ContainerWithheld(k), Pickup::Container { container, .. }) => k == container,
        (Gate::BeltWithheld(k), Pickup::Belt { belt, .. }) => k == belt,
        _ => false,
    });
    world.machines.iter().enumerate().filter_map(|(machine, m)| {
        let need = m.craft_needs.iter().find(|need| need.item == item && need.required > 0.0)?.required;
        let product = m.output_item?;
        let arms: Vec<usize> = world.inserters.iter().enumerate().filter(|(_, arm)| arm.items.contains(&item)
            && matches!(&arm.drop, Drop::Machine { machine: to, .. } if *to == machine) && stopped(&arm.pickup)).map(|(k, _)| k).collect();
        let hand = arms.iter().map(|&k| world.inserters[k].hand_size_of[item]).reduce(f64::min)?;
        let output_hand = world.inserters.iter().filter(|arm| arm.items.contains(&product)
            && matches!(&arm.pickup, Pickup::Machine { machine: from, .. } if *from == machine)).map(|arm| arm.hand_size_of[product]).reduce(f64::max)?;
        let product_a_hand = hand / need * (m.output_amount + m.bonus_per_craft * m.amount_per_bonus);
        let hands = (output_hand / product_a_hand).ceil() as usize;
        (hands > 1).then_some(Taker { arms, hands })
    }).collect()
}

/// The stops of `item`, each as the tick of the bin it is cut at and the ticks it lasts, and the ticks run to find them.
/// They are read off the next bin of the run, on a copy of it. A stop begins just before one of the last hands before a
/// machine's longest wait and ends midway through that wait, so that the hands after it all come in
pub(super) fn kit_stops(world: &World, gates: &[Gate], item: Item, bin: i64) -> Res<(Vec<(i64, i64)>, i64)> {
    let takers = takers_of(world, gates, item);
    if takers.is_empty() {
        return Ok((vec![], 0));
    }
    // the tick of the bin before each pickup of the item
    let mut pickups: Vec<Vec<i64>> = vec![vec![]; takers.len()];
    let mut run = world.clone();
    let picked_up = |run: &World, k: usize| (run.inserters[k].held.is_none(), run.inserters[k].items_picked_up);
    for tick in 0..bin {
        let before: Vec<Vec<(bool, f64)>> = takers.iter().map(|taker| taker.arms.iter().map(|&k| picked_up(&run, k)).collect()).collect();
        crate::step(&mut run)?;
        for ((taker, before), pickups) in takers.iter().zip(&before).zip(&mut pickups) {
            for (&k, &(empty, items)) in taker.arms.iter().zip(before) {
                let arm = &run.inserters[k];
                if empty && arm.items_picked_up > items && arm.held.is_some_and(|(held, _)| held == item) {
                    pickups.push(tick);
                }
            }
        }
    }
    let mut stops: Vec<(i64, i64)> = Vec::new();
    for (taker, pickups) in takers.iter().zip(&pickups) {
        let n = pickups.len();
        if n < 2 {
            continue;
        }
        let wait_before = |k: usize| (pickups[k] - pickups[(k + n - 1) % n]).rem_euclid(bin);
        let next = (0..n).rev().max_by_key(|&k| wait_before(k)).expect("two pickups");
        for hands in 1..taker.hands.min(MOST_HANDS + 1).min(n) {
            let cut_at = pickups[(next + n - hands) % n];
            let ticks = (pickups[next] - cut_at).rem_euclid(bin) - wait_before(next) / 2;
            if ticks > 0 && !stops.contains(&(cut_at, ticks)) {
                stops.push((cut_at, ticks));
            }
        }
    }
    Ok((stops, bin))
}

#[cfg(test)]
mod tests {
    use super::super::tests::gear_run;
    use crate::run::ClockResult;
    use serde_json::{Value, json};

    /// Gears at 5/s from chest to chest, a machine that refuses plates from 8 gears on. Two hands of 16 plates make one
    /// output hand. `gears_until` is the last tick of the gear window; the plates come in from tick 12 to 25
    fn two_hands_a_product_hand(request: &mut Value, gears_until: i64) {
        let config = &mut request["config"];
        config["setpoint"]["items_per_second"] = json!(5);
        config["machines"][0]["crafting_speed"] = json!(2.85);
        for (inserter, start, end) in [(0, 12, 25), (1, 1, gears_until)] {
            config["inserters"][inserter]["stack_size"] = json!(16);
            let control = &mut config["inserters"][inserter]["overrides"]["enable_control"];
            control["ranges"] = json!([{ "start": start, "end": end }]);
            control["window_cycle_ticks"] = json!(192);
        }
        let options = &mut request["options"];
        options.as_object_mut().unwrap().remove("exact_window_cycle");
        options["disturbance_trial"]["window_cycle_ticks"] = json!(192);
        options["disturbance_trial"]["expected_output_items"] = json!(16);
    }

    /// The trials as (cut at, ticks, recovers, the last two bins), and the planned number
    fn trials(gears_until: i64, change: impl FnOnce(&mut Value)) -> (Vec<(f64, f64, bool, Vec<f64>)>, f64) {
        let run = gear_run(|request| {
            two_hands_a_product_hand(request, gears_until);
            change(&mut request["options"]["disturbance_trial"]);
        }, &mut |_, _| {}).unwrap();
        let ClockResult::Run(run) = run else { panic!("expected a clock run") };
        let loss = run.fields.disturbance_trial.unwrap();
        let trials = loss.trials.iter().map(|t| {
            let ends_in = &t.judged.ends_in;
            (t.cut_at, t.loss_ticks, t.judged.recovers, ends_in[ends_in.len().saturating_sub(2)..].to_vec())
        }).collect();
        (trials, loss.planned_trials)
    }

    #[test]
    fn a_stop_between_two_hands_of_a_product_hand_finds_the_clock_that_stays_at_half_rate() {
        let (trials, planned) = trials(8, |_| {});
        assert_eq!((trials.len(), planned), (17, 17.0));
        assert!(trials[..16].iter().all(|trial| trial.2), "the places and shares of every clock all recover");
        // the first hand is in, the second is kept out: 8 gears stay and refuse the plates of every other window cycle
        assert_eq!(trials[16], (19.0, 92.0, false, vec![0.0, 16.0]));
    }

    #[test]
    fn a_clock_with_a_tick_to_spare_recovers_from_the_same_stop() {
        let (trials, planned) = trials(9, |_| {});
        assert_eq!((trials.len(), planned), (17, 17.0));
        assert_eq!((trials[16].0, trials[16].1), (19.0, 92.0));
        assert!(trials.iter().all(|trial| trial.2));
    }

    #[test]
    fn only_the_standard_trials_of_a_supply_have_the_stop() {
        assert_eq!(trials(8, |trial| trial["places"] = json!([0])).1, 4.0);
        assert_eq!(trials(8, |trial| trial["shares"] = json!([1])).1, 4.0);
        assert_eq!(trials(8, |trial| trial["loss"] = json!({ "kind": "output", "item": { "name": "iron-gear-wheel", "quality": "normal" } })).1, 16.0);
    }

    #[test]
    fn hands_that_each_fill_the_output_hand_have_no_stop_between_them() {
        let run = gear_run(|request| {
            two_hands_a_product_hand(request, 8);
            request["config"]["inserters"][1]["stack_size"] = json!(8);
        }, &mut |_, _| {}).unwrap();
        let ClockResult::Run(run) = run else { panic!("expected a clock run") };
        assert_eq!(run.fields.disturbance_trial.unwrap().planned_trials, 16.0);
    }
}
