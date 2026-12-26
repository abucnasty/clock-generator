//! Game-backed checks for the order in which the machine pass's notices wake inserters (`Scheduling::hold_machine_pass`):
//! machines are visited in config order, input notices are delivered last-visited machine first, and output notices are
//! delivered first-visited machine first.
use super::*;
use serde_json::{json, Value};

fn world_of_config(config: Value) -> (World, crate::config::Labels) {
    use crate::config::{build_of, config_of_value, world_of, RadiusTable};
    let config = config_of_value(config).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap()
}

fn item(name: &str) -> Value {
    json!({"name": name, "quality": "normal"})
}

fn item_by_name(world: &World, name: &str) -> Item {
    world.items.iter().position(|r| r.name == name).unwrap_or_else(|| panic!("no item {name}")) as Item
}

/// The inserter of a config id
fn inserter(labels: &crate::config::Labels, id: &str) -> usize {
    labels.inserters.iter().position(|(label, _)| label == &format!("inserter:{id}")).unwrap_or_else(|| panic!("no inserter {id}: {:?}", labels.inserters))
}

/// The machine of a config id
fn machine(labels: &crate::config::Labels, id: &str) -> usize {
    labels.machines.iter().position(|label| label == &format!("machine:{id}")).unwrap_or_else(|| panic!("no machine {id}: {:?}", labels.machines))
}

fn active(world: &World, inserter: usize) -> bool {
    world.sched.nodes[world.sched.member_of[inserter]].active
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SplitKind {
    Pair,
    Alone,
    Again,
}

#[derive(Debug, Clone, Copy)]
struct SplitCase {
    frame: usize,
    kind: SplitKind,
    status: u8,
    held: i64,
    science: i64,
    plate_payout: i64,
    science_payout: i64,
}

fn status_name(status: u8) -> &'static str {
    use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
    match status {
        GAME_WORKING => "working",
        GAME_WAITING_FOR_SOURCE_ITEMS => "waiting_for_source_items",
        GAME_WAITING_FOR_MORE_ITEMS => "waiting_for_more_items",
        GAME_WAITING_FOR_SPACE => "waiting_for_space_in_destination",
        GAME_DISABLED => "disabled_by_control_behavior",
        _ => "other",
    }
}

/// Metallurgic science 45 with M3 scaled to epic (19/25 = 137.37) and M4 scaled to normal (10/25 = 76.5924),
/// unclocked cold start over the 3,306 frames overlapping the 3,600-tick capture (anchor offset 294).
fn ms45_split_cases() -> Vec<SplitCase> {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS};
    let mut config: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/science/metallurgic/metallurgic-45.json")).unwrap();
    config.as_object_mut().unwrap().remove("format");
    config["setpoint"]["items_per_second"] = json!(10);
    let m3_speed = config["machines"][2]["crafting_speed"].as_f64().unwrap() * 19.0 / 25.0;
    let m4_speed = config["machines"][3]["crafting_speed"].as_f64().unwrap() * 10.0 / 25.0;
    config["machines"][2]["crafting_speed"] = json!(m3_speed);
    config["machines"][3]["crafting_speed"] = json!(m4_speed);
    let (mut world, labels) = world_of_config(config);

    let (m3, m4) = (machine(&labels, "3"), machine(&labels, "4"));
    let (carbide_arm, science_arm, plate_arm) = (inserter(&labels, "2"), inserter(&labels, "3"), inserter(&labels, "8"));
    let science_item = item_by_name(&world, "metallurgic-science-pack");
    let plate_item = item_by_name(&world, "tungsten-plate");
    let carbide_item = item_by_name(&world, "tungsten-carbide");

    let frames = 3600 - 294; // in-range overlap with the 3,600-tick capture (anchor offset 294)
    let mut x = Vec::with_capacity(frames);
    let mut y = Vec::with_capacity(frames);
    let mut g = Vec::with_capacity(frames);
    let mut h = Vec::with_capacity(frames);
    let mut u = Vec::with_capacity(frames);
    let mut v = Vec::with_capacity(frames);
    let mut c = Vec::with_capacity(frames);
    let mut k = Vec::with_capacity(frames);
    let mut p = Vec::with_capacity(frames);

    for _ in 0..frames {
        world.run_tick().unwrap();
        x.push(shown_state(&world.inserters[science_arm], &world.machines, &world.containers, Some(world.sched.listing_of(science_arm))));
        y.push(shown_state(&world.inserters[plate_arm], &world.machines, &world.containers, Some(world.sched.listing_of(plate_arm))));
        g.push(world.inserters[science_arm].held.map_or(0.0, |(_, q)| q).round() as i64);
        h.push(world.inserters[plate_arm].held.map_or(0.0, |(_, q)| q).round() as i64);
        u.push(world.machines[m3].inventory.get(science_item).round() as i64);
        v.push(world.machines[m4].inventory.get(plate_item).round() as i64);
        c.push(world.inserters[carbide_arm].held.map_or(0.0, |(_, q)| q).round() as i64);
        k.push(world.machines[m3].inventory.get(carbide_item).round() as i64);
        p.push(world.machines[m3].inventory.get(plate_item).round() as i64);
    }

    let is_wait = |s: u8| s == GAME_WAITING_FOR_SOURCE_ITEMS || s == GAME_WAITING_FOR_MORE_ITEMS;
    let diff = |a: &[i64], i: usize| a[i] - a[i - 1];
    let paid = |a: &[i64], arm: &[i64], i: usize| diff(a, i) + diff(arm, i).max(0);
    let idle = |i: usize| (-diff(&c, i)).max(0) == diff(&k, i) && (-diff(&h, i)).max(0) == diff(&p, i);

    let mut out = Vec::new();
    for t in 3..frames {
        if !(is_wait(y[t - 2]) && h[t - 2] == h[t - 1] && h[t - 1] < h[t] && h[t] < 16 && idle(t - 1) && idle(t)) {
            continue;
        }
        if !(v[t - 2] == 0 && paid(&v, &h, t - 1) > 0 && paid(&v, &h, t) >= 0) {
            continue;
        }
        let fresh = paid(&v, &h, t) > 0;
        let kind = if is_wait(x[t - 2]) && g[t - 2] == g[t - 1] && g[t - 1] < g[t] && u[t - 2] == 0 && paid(&u, &g, t - 1) > 0 {
            if fresh { SplitKind::Again } else { SplitKind::Pair }
        } else if diff(&g, t) == 0 && diff(&g, t - 1) == 0 {
            if fresh { SplitKind::Again } else { SplitKind::Alone }
        } else {
            continue;
        };
        out.push(SplitCase {
            frame: t,
            kind,
            status: y[t],
            held: h[t],
            science: g[t],
            plate_payout: paid(&v, &h, t - 1),
            science_payout: paid(&u, &g, t - 1),
        });
    }
    out
}

/// Metallurgic science 45 split capture (M3 epic, M4 normal): when M3 and M4 both pay out in tick t-1 and neither
/// starts M3 nor pays out again at t, the plate arm (inserter 8, woken by later-visited M4) grabs first and sleeps,
/// then the science arm (inserter 3, woken by M3) takes from M3 and wakes the plate arm back to `working`.
#[test]
fn metallurgic_science_45_split_dual_payout_leaves_plate_arm_working() {
    use crate::states::GAME_WORKING;
    let cases = ms45_split_cases();
    let pairs: Vec<SplitCase> = cases.iter().copied().filter(|c| c.kind == SplitKind::Pair).collect();
    let working = pairs.iter().filter(|c| c.status == GAME_WORKING).count();
    eprintln!("ms45 split pair: {working}/{} working (first: frame {}, game {}, status {})",
        pairs.len(), pairs[0].frame, pairs[0].frame + 294, status_name(pairs[0].status));
    assert_eq!(pairs.len(), 32, "expected 32 in-range dual-payout cases, got {}", pairs.len());
    let first = pairs[0];
    assert_eq!((first.frame, first.held, first.science, first.plate_payout, first.science_payout), (129, 6, 12, 1, 1));
    assert_eq!(status_name(first.status), "working",
        "game sample 423 (native frame 129): plate arm ended {}", status_name(first.status));
    for c in &pairs {
        assert_eq!(status_name(c.status), "working",
            "game sample {} (native frame {}): plate arm ended {}", c.frame + 294, c.frame, status_name(c.status));
    }
    let alone_count = cases.iter().filter(|c| c.kind == SplitKind::Alone).count();
    let again_count = cases.iter().filter(|c| c.kind == SplitKind::Again).count();
    assert_eq!((alone_count, again_count), (184, 43), "in-range control counts under split");
}

/// Metallurgic science 45 split capture controls: lone plate payouts leave the partial plate hand waiting for more
/// items (including game samples 419 and 427; 184/184 under split), while a fresh plate payout at t leaves it working
/// (including game sample 449; 43/43 under split).
#[test]
fn metallurgic_science_45_split_controls_match_lone_and_fresh_payouts() {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WORKING};
    let cases = ms45_split_cases();
    let alone: Vec<SplitCase> = cases.iter().copied().filter(|c| c.kind == SplitKind::Alone).collect();
    let again: Vec<SplitCase> = cases.iter().copied().filter(|c| c.kind == SplitKind::Again).collect();
    let alone_wait = alone.iter().filter(|c| c.status == GAME_WAITING_FOR_MORE_ITEMS).count();
    let again_work = again.iter().filter(|c| c.status == GAME_WORKING).count();
    eprintln!("ms45 split controls: alone {alone_wait}/{} waiting_for_more_items, again {again_work}/{} working",
        alone.len(), again.len());
    assert!(alone.len() >= 184, "expected at least 184 alone controls, got {}", alone.len());
    assert!(again.len() >= 42, "expected at least 42 again controls, got {}", again.len());

    let at = |frame: usize| cases.iter().find(|c| c.frame == frame).unwrap_or_else(|| panic!("missing native frame {frame}"));
    let c125 = at(125); // game 419
    assert_eq!((c125.kind, c125.held, c125.science, c125.plate_payout, c125.science_payout), (SplitKind::Alone, 5, 9, 1, 0));
    assert_eq!(status_name(c125.status), "waiting_for_more_items");
    let c133 = at(133); // game 427
    assert_eq!((c133.kind, c133.held, c133.science, c133.plate_payout, c133.science_payout), (SplitKind::Alone, 8, 14, 2, 0));
    assert_eq!(status_name(c133.status), "waiting_for_more_items");
    let c155 = at(155); // game 449
    assert_eq!((c155.kind, c155.held, c155.science, c155.plate_payout, c155.science_payout), (SplitKind::Again, 14, 8, 1, 0));
    assert_eq!(status_name(c155.status), "working");

    for c in &alone {
        assert_eq!(status_name(c.status), "waiting_for_more_items",
            "alone control game sample {} (native frame {}): plate arm ended {}", c.frame + 294, c.frame, status_name(c.status));
    }
    for c in &again {
        assert_eq!(status_name(c.status), "working",
            "again control game sample {} (native frame {}): plate arm ended {}", c.frame + 294, c.frame, status_name(c.status));
    }
}

/// An empty hand between two machines whose sink refuses its item but takes another: with nothing at the source it waits
/// there alone, with something at the source on both. A sink that takes nothing at all is waited for alone
#[test]
fn a_refused_empty_hand_waits_where_its_next_item_comes_from() {
    let (cable, circuit) = (item("copper-cable"), item("electronic-circuit"));
    for (at_source, output_blocked, waits_at_source, waits_at_sink) in [(0.0, false, true, false), (4.0, false, true, true), (4.0, true, false, true)] {
        let (mut world, labels) = world_of_config(json!({
            "setpoint": {"item": circuit, "items_per_second": 1, "copies": 1},
            "machines": [
                {"id": 1, "recipe": cable, "crafting_speed": 1, "productivity": 0},
                {"id": 2, "recipe": circuit, "crafting_speed": 1, "productivity": 0}
            ],
            "chests": [
                {"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": item("copper-plate"), "request_count": 100}]},
                {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": item("iron-plate"), "request_count": 100}]},
                {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "machine", "id": 1}, "sink": {"type": "machine", "id": 2}, "stack_size": 4, "filters": [cable]},
                {"id": 2, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 1, "filters": [item("copper-plate")]},
                {"id": 3, "source": {"type": "chest", "id": 2}, "sink": {"type": "machine", "id": 2}, "stack_size": 1, "filters": [item("iron-plate")]},
                {"id": 4, "source": {"type": "machine", "id": 2}, "sink": {"type": "chest", "id": 3}, "stack_size": 1, "filters": [circuit]}
            ],
            "belts": []
        }));
        for control in world.inserters.iter_mut().filter(|ins| ins.index != inserter(&labels, "1")).map(|ins| &mut ins.control) {
            *control = Control::never();
        }
        let (source, sink) = (machine(&labels, "1"), machine(&labels, "2"));
        let cables = item_by_name(&world, "copper-cable");
        let limit = world.machines[sink].inputs.iter().find(|v| v.item == cables).expect("the cable input").limit;
        world.machines[source].inventory.set(cables, at_source);
        world.machines[sink].inventory.set(cables, limit);
        if output_blocked {
            let circuits = item_by_name(&world, "electronic-circuit");
            let blocked_at = world.machines[sink].ingredients_blocked_at;
            world.machines[sink].inventory.set(circuits, blocked_at);
        }
        for _ in 0..3 {
            world.run_tick().unwrap();
        }
        let member = world.sched.member_of[inserter(&labels, "1")];
        let waits = |channel: Option<usize>| world.sched.waiters(channel.expect("a machine's channel")).contains(&member);
        let m = &world.sched.members[member];
        assert_eq!((waits(m.machine_source), waits(m.machine_sink)), (waits_at_source, waits_at_sink), "{at_source} at the source, output blocked {output_blocked}");
    }
}

/// One machine wakes two waiters: the order is the channel's, as before (the last waiter told is first on the list)
#[test]
fn one_machine_waking_two_waiters_keeps_the_channels_order() {
    let gear = item("iron-gear-wheel");
    let plate = item("iron-plate");
    let (mut world, labels) = world_of_config(json!({
        "setpoint": {"item": gear, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": gear, "crafting_speed": 1, "productivity": 0}],
        "chests": [
            {"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": plate, "request_count": 100}]},
            {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
        ],
        "inserters": [
            {"id": 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 4, "filters": [plate]},
            {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2}, "stack_size": 1, "filters": [gear]},
            {"id": 3, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2}, "stack_size": 1, "filters": [gear]}
        ],
        "belts": []
    }));
    let (a, b) = (inserter(&labels, "2"), inserter(&labels, "3"));
    let (ma, mb) = (world.sched.member_of[a], world.sched.member_of[b]);
    let channel = world.sched.members[ma].machine_source.expect("the taker's source channel");
    let mut seen = 0;
    while world.tick < 600 {
        let waiters = world.sched.waiters(channel);
        let asleep = !active(&world, a) && !active(&world, b);
        world.run_tick().unwrap();
        if asleep && active(&world, a) && active(&world, b) {
            let told: Vec<usize> = waiters.iter().rev().copied().filter(|&m| m == ma || m == mb).collect();
            let listed: Vec<usize> = world.sched.active_order().into_iter().filter(|&m| m == ma || m == mb).collect();
            assert_eq!(listed, told, "tick {}: the last waiter told goes first", world.tick);
            seen += 1;
        }
    }
    assert!(seen >= 6, "the takers were woken together only {seen} times");
}

/// Electromagnetic science 240 recycler (the public sample's config), unclocked cold start: recycler M4 places
/// electronic circuits straight into supercapacitor plant M3. When M3 is at its stop (264 circuits) and starts a craft
/// at t while M4 holds circuits it could not place, M4 places 4 circuits in the same tick (lag 0) in config visit order
/// (M3 before M4), matching the game capture (7,588/7,588 at lag 0). Swapping M3 and M4 in the machines list flips the
/// visit order and moves every eligible placement to lag 1.
#[test]
fn electromagnetic_science_240_recycler_places_in_start_tick_in_config_order() {
    for (swap_m3_m4, expected_lag) in [(false, 0usize), (true, 1usize)] {
        let mut config: Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-240-recycler-belt-fed.json")).unwrap();
        config.as_object_mut().unwrap().remove("format");
        if swap_m3_m4 {
            let machines = config["machines"].as_array_mut().unwrap();
            machines.swap(2, 3);
        }
        let (mut world, labels) = world_of_config(config);
        let (m3, m4) = (machine(&labels, "3"), machine(&labels, "4"));
        let (f11, f12) = (inserter(&labels, "11"), inserter(&labels, "12"));
        let ec = item_by_name(&world, "electronic-circuit");

        // 0-based sample history matching the capture scorer (each frame recorded after run_tick)
        let frames = 3600;
        let mut h = Vec::with_capacity(frames);
        for _ in 0..frames {
            world.run_tick().unwrap();
            let feeder_ec = [f11, f12].iter().any(|&a| world.inserters[a].held.is_some_and(|(it, q)| it == ec && q > 0.0));
            h.push((
                world.machines[m3].crafts_started,
                world.machines[m3].inventory.get(ec),
                world.machines[m4].products_finished,
                world.machines[m4].inventory.get(ec),
                feeder_ec,
            ));
        }

        let started = |t: usize| h[t].0 - h[t - 1].0;
        let delivered = |k: usize| {
            let d3 = h[k].1 - h[k - 1].1 + 4.0 * started(k) as f64;
            let d4 = 5.0 * (h[k].2 - h[k - 1].2) as f64 - (h[k].3 - h[k - 1].3);
            (d3, d4)
        };

        let mut lags = std::collections::BTreeMap::new();
        let mut first_events = Vec::new();
        for t in 3..frames - 1 {
            if started(t) != 1 || started(t - 1) != 0 {
                continue;
            }
            if !(h[t - 2].3 >= 4.0 && h[t - 1].3 >= 4.0 && h[t - 1].1 >= 264.0) {
                continue;
            }
            if h[t - 1].4 || h[t].4 || h[t + 1].4 {
                continue;
            }
            let (d3_prev, d4_prev) = delivered(t - 1);
            if d3_prev.abs() > 1e-9 || d4_prev.abs() > 1e-9 {
                continue;
            }
            let mut found = None;
            for k in t..frames {
                if k > t && started(k) != 0 {
                    break;
                }
                let (d3, d4) = delivered(k);
                assert!((d3 - d4).abs() < 1e-9, "tick {k}: delivery sides differ ({d3} vs {d4})");
                if d4 > 1e-9 {
                    found = Some((k - t, d4));
                    break;
                }
            }
            let lag = found.map(|(l, _)| l);
            *lags.entry(lag).or_insert(0usize) += 1;
            if first_events.len() < 3 {
                first_events.push((t, h[t - 1].1, found));
            }
        }
        eprintln!("em240 swap_m3_m4={swap_m3_m4}: lags {lags:?}, first {first_events:?}");
        assert!(lags.len() == 1 && lags.get(&Some(expected_lag)).is_some_and(|&n| n >= 300),
            "em240 swap_m3_m4={swap_m3_m4}: expected all lag {expected_lag}, got {lags:?}");
        if !swap_m3_m4 {
            assert_eq!(first_events, vec![
                (179, 264.0, Some((0, 4.0))),
                (189, 264.0, Some((0, 4.0))),
                (198, 264.0, Some((0, 4.0))),
            ]);
        }
    }
}

/// Metallurgic science 45 (the public sample's config), free from a cold start: plate arm 8 (foundry M4 to foundry M3)
/// reopens M4's ore gate when it takes 16 plates and M4's plate output falls from 24 or more to under 24. Where M3 and M4
/// both started a craft at t-1 and no science pack was taken at t-1, the game's ore arm (7) grabs at t: M3's start (visited
/// first) woke the plate arm, M4's start the ore arm, and the plate arm goes first. Where a science take at t-1 had
/// already woken the plate arm in the inserter walk, the ore arm is in front and grabs later (the one-pack exception).
#[test]
fn metallurgic_science_45_reopens_the_ore_gate_in_the_tick_of_the_plate_take() {
    let mut config: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/science/metallurgic/metallurgic-45.json")).unwrap();
    config.as_object_mut().unwrap().remove("format");
    let (mut world, labels) = world_of_config(config);
    let (m3, m4) = (machine(&labels, "3"), machine(&labels, "4"));
    let (science, ore, plate) = (inserter(&labels, "3"), inserter(&labels, "7"), inserter(&labels, "8"));
    let plates = world.machines[m4].output_item.expect("tungsten plates");
    // per tick: M4's plates, M3's and M4's starts, the takes of the science, ore and plate arms
    let row = |w: &World| (w.machines[m4].inventory.get(plates), w.machines[m3].crafts_started, w.machines[m4].crafts_started,
        w.inserters[science].items_picked_up, w.inserters[ore].items_picked_up, w.inserters[plate].items_picked_up);
    let mut h = vec![row(&world)];
    while world.tick < 3600 {
        world.run_tick().unwrap();
        h.push(row(&world));
    }
    let (mut eligible, mut exception) = (std::collections::BTreeMap::new(), std::collections::BTreeMap::new());
    for t in 2..h.len() - 10 {
        let taken = h[t].5 - h[t - 1].5;
        if !(h[t - 1].0 >= 24.0 && h[t - 1].0 - taken < 24.0 && taken > 0.0) {
            continue;
        }
        let both_started = h[t - 1].1 > h[t - 2].1 && h[t - 1].2 > h[t - 2].2;
        let lag = (t..h.len()).find(|&k| h[k].4 > h[k - 1].4).map(|k| k - t);
        if both_started && h[t - 1].3 == h[t - 2].3 {
            *eligible.entry(lag).or_insert(0) += 1;
        } else if both_started {
            *exception.entry(lag).or_insert(0) += 1;
        }
    }
    eprintln!("eligible {eligible:?}, one-pack {exception:?}");
    assert!(eligible.len() == 1 && eligible.get(&Some(0)).is_some_and(|&n| n >= 6), "eligible reopenings by ore lag: {eligible:?}");
    assert!(exception.keys().all(|&lag| lag != Some(0)), "one-pack reopenings by ore lag: {exception:?}");
}

/// Two loaders and a taker at a chest of one stack, 100 plates. The taker, held off, is let go by the test
fn shared_chest() -> (World, crate::config::Labels, [usize; 3]) {
    shared_container(json!({"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": item("iron-plate")}))
}

/// The same at another container with the id 1
fn shared_container(container: Value) -> (World, crate::config::Labels, [usize; 3]) {
    let (gear, plate) = (item("iron-gear-wheel"), item("iron-plate"));
    let (mut world, labels) = world_of_config(json!({
        "setpoint": {"item": gear, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": gear, "crafting_speed": 1, "productivity": 0}],
        "chests": [
            container,
            {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": plate, "request_count": 100}]},
            {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
        ],
        "inserters": [
            {"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 1}, "stack_size": 12, "filters": [plate]},
            {"id": 2, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 1}, "stack_size": 12, "filters": [plate]},
            {"id": 3, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 4, "filters": [plate]},
            {"id": 4, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 3}, "stack_size": 1, "filters": [gear]}
        ],
        "belts": []
    }));
    let arms = ["1", "2", "3"].map(|id| inserter(&labels, id));
    for arm in arms { world.inserters[arm].control = Control::always(); }
    (world, labels, arms)
}

fn chest_of(world: &World, arm: usize) -> usize {
    match world.inserters[arm].drop { Drop::Container { container } => container, _ => panic!("a loader drops into the chest") }
}

fn held(world: &World, arm: usize) -> f64 {
    world.inserters[arm].held.map_or(0.0, |(_, quantity)| quantity)
}

/// The chest full and both loaders asleep over it, `first` the longer
fn both_asleep(first: usize) -> (World, crate::config::Labels, [usize; 3]) {
    both_asleep_in(shared_chest(), first)
}

fn both_asleep_in((mut world, labels, arms): (World, crate::config::Labels, [usize; 3]), first: usize) -> (World, crate::config::Labels, [usize; 3]) {
    world.inserters[arms[2]].control = Control::never();
    let second = 1 - first;
    let kept = std::mem::replace(&mut world.inserters[arms[second]].control, Control::never());
    for _ in 0..200 { world.run_tick().unwrap(); }
    world.inserters[arms[second]].control = kept;
    world.controls_changed();
    world.sched.alarm(world.sched.member_of[arms[second]]);
    for _ in 0..200 { world.run_tick().unwrap(); }
    assert!(!active(&world, arms[0]) && !active(&world, arms[1]), "both loaders are asleep");
    (world, labels, arms)
}

fn let_the_taker_go(world: &mut World, arms: &[usize; 3]) {
    world.inserters[arms[2]].control = Control::always();
    world.controls_changed();
    world.sched.alarm(world.sched.member_of[arms[2]]);
}

/// As recorded in the game: a take wakes every loader in sleep at the full chest, each acts a tick later, and the one
/// longest in sleep acts first, whichever was built first
#[test]
fn a_take_wakes_every_loader_for_the_next_tick_the_longest_asleep_first() {
    for first in [0, 1] {
        let (mut world, _, arms) = both_asleep(first);
        let second = 1 - first;
        let (chest, plates) = (chest_of(&world, arms[0]), item_by_name(&world, "iron-plate"));
        assert_eq!(world.containers[chest].inventory.get(plates), 100.0);
        let before = [0, 1].map(|k| held(&world, arms[k]));
        // eight hands of 12 and 4 of the ninth fill the chest, and the other fetches nothing for a full one
        assert_eq!((before[first], before[second]), (8.0, 0.0));
        let_the_taker_go(&mut world, &arms);
        let mut ticks = 0;
        while held(&world, arms[2]) == 0.0 { world.run_tick().unwrap(); ticks += 1; assert!(ticks < 60); }
        // the tick of the take: 4 plates are out and no loader has acted
        assert_eq!(world.containers[chest].inventory.get(plates), 96.0, "loader {first} first");
        assert_eq!([0, 1].map(|k| held(&world, arms[k])), before);
        assert!(active(&world, arms[0]) && active(&world, arms[1]), "both are awake");
        world.run_tick().unwrap();
        // the 4 plates of room go to the first; the other finds none and falls asleep again
        assert_eq!(world.containers[chest].inventory.get(plates), 100.0);
        assert_eq!(held(&world, arms[first]), before[first] - 4.0);
        assert_eq!(held(&world, arms[second]), before[second]);
        assert!(!active(&world, arms[second]));
    }
}

/// As recorded in the game: at a car and a tank a drop also wakes those who wait for room, and a take those who wait for
/// items. At a chest and a cargo wagon each wakes its own list only
#[test]
fn a_car_and_a_tank_wake_all_who_wait_there() {
    let one_slot = |kind: &str, slots: u32| json!({"id": 1, "type": kind,
        "slot_filters": (2..=slots).map(|slot| json!({"slot": slot, "blocked": true})).collect::<Vec<_>>()});
    let chest = json!({"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": item("iron-plate")});
    for (container, wakes_all) in [(chest, false), (one_slot("cargo-wagon", 40), false), (one_slot("car", 80), true), (one_slot("tank", 80), true)] {
        let kind = container["type"].clone();
        for first in [0, 1] {
            let (mut world, _, arms) = both_asleep_in(shared_container(container.clone()), first);
            let place = chest_of(&world, arms[0]);
            world.sched.items_came(place);
            assert_eq!([0, 1].map(|k| active(&world, arms[k])), [wakes_all; 2], "the loaders at a {kind} after a drop");
            world.sched.room_came(place);
            assert!(active(&world, arms[0]) && active(&world, arms[1]), "the loaders at a {kind} after a take");
            assert_eq!(world.sched.active_order()[0], world.sched.member_of[arms[first]], "the longest in sleep acts first");
        }
        let (mut world, _, arms) = shared_container(container);
        for loader in [arms[0], arms[1]] { world.inserters[loader].control = Control::never(); }
        for _ in 0..60 { world.run_tick().unwrap(); }
        assert!(!active(&world, arms[2]), "the taker sleeps at an empty {kind}");
        let place = chest_of(&world, arms[0]);
        world.sched.room_came(place);
        assert_eq!(active(&world, arms[2]), wakes_all, "the taker at a {kind} after a take");
        world.sched.items_came(place);
        assert!(active(&world, arms[2]), "the taker at a {kind} after a drop");
    }
}

/// Which loader is longest in sleep decides what comes later, so it is part of the state a repeat is found by
#[test]
fn the_order_in_a_containers_wake_list_is_in_the_repeat_key() {
    let (mut world, ..) = both_asleep(0);
    let chest = world.sched.sleepers.iter().position(|s| s.for_room.is_some_and(|c| world.sched.channels[c].size == 2)).expect("the list with both");
    let list = world.sched.sleepers[chest].for_room.unwrap();
    let mut turned = world.clone();
    for member in world.sched.waiters(list) { turned.sched.register_entry(member, &[list]); }
    assert_ne!(world.sched.waiters(list), turned.sched.waiters(list));
    let key_of = |world: &mut World| {
        let mut key = crate::world::repeat_key::StateKey::default();
        crate::world::repeat_key::key_into(world, false, &mut key).unwrap();
        key
    };
    let own = key_of(&mut world);
    assert!(own == key_of(&mut world.clone()), "a copy has the same key");
    assert!(own != key_of(&mut turned), "the other order has another");
}

fn repeat_key_of(world: &World) -> crate::world::repeat_key::StateKey {
    let mut key = crate::world::repeat_key::StateKey::default();
    crate::world::repeat_key::key_into(&mut world.clone(), false, &mut key).unwrap();
    key
}

/// A container with the id 1 that big mining drills fill, each with its ore, and an inserter that is held off
fn with_drills(container: Value, ores: &[&str]) -> (World, usize, usize) {
    let ore = item(ores[0]);
    let (mut world, labels) = world_of_config(json!({
        "setpoint": {"item": item("iron-gear-wheel"), "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": item("iron-gear-wheel"), "crafting_speed": 1, "productivity": 0}],
        "chests": [container, {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": ore, "request_count": 100}]}],
        "inserters": [{"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 1}, "stack_size": 12}],
        "drills": {"configs": ores.iter().enumerate().map(|(k, ore)| json!({"id": k + 1, "type": "big-mining-drill",
            "mined_item_name": item(ore), "speed_bonus": 0, "productivity": 0, "target": {"type": "chest", "id": 1}})).collect::<Vec<_>>()},
        "belts": []
    }));
    let loader = inserter(&labels, "1");
    world.inserters[loader].control = Control::never();
    for drill in &mut world.drills { drill.control = Control::always(); }
    let place = chest_of(&world, loader);
    (world, loader, place)
}

fn full_chest_with_drills(drills: usize) -> (World, usize, usize) {
    let chest = json!({"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": item("iron-ore")});
    let (mut world, loader, place) = with_drills(chest, &vec!["iron-ore"; drills]);
    let ore = item_by_name(&world, "iron-ore");
    world.containers[place].insert(ore, 50.0).unwrap();
    for drill in &mut world.drills { drill.held.add(ore, 6.0); }
    (world, loader, place)
}

/// As a taker's hand does: `count` ore out of the chest, then the notice
fn take_ore(world: &mut World, place: usize, count: f64) {
    let ore = item_by_name(world, "iron-ore");
    world.containers[place].take(ore, count).unwrap();
    world.sched.room_came(place);
}

fn holds(world: &World) -> Vec<f64> {
    world.drills.iter().map(|drill| drill.held.get(drill.item)).collect()
}

/// At the start the last drill listed goes first. A drill whose take did not empty its hold goes to sleep before the
/// others that act after it, so it keeps its turn; one that ran empty goes to sleep again behind them
#[test]
fn of_several_drills_the_longest_in_sleep_fills_first() {
    let (mut world, _, place) = full_chest_with_drills(3);
    world.run_tick().unwrap();
    assert_eq!(world.sched.drill_turns(), vec![(vec![2, 1, 0], vec![])]);
    take_ore(&mut world, place, 4.0);
    world.run_tick().unwrap();
    assert_eq!(holds(&world), [6.0, 6.0, 2.0]);
    assert_eq!(world.sched.drill_turns(), vec![(vec![2, 1, 0], vec![])]);
    take_ore(&mut world, place, 10.0);
    world.run_tick().unwrap();
    assert_eq!(holds(&world), [4.0, 0.0, 0.0], "one take empties two drills");
    assert_eq!(world.sched.drill_turns(), vec![(vec![0], vec![2, 1, 0])], "two mine, and one sleeps again");
    for _ in 0..60 { world.run_tick().unwrap(); }
    assert_eq!(world.sched.drill_turns(), vec![(vec![0, 2, 1], vec![])], "both mined an ore in one tick");
    take_ore(&mut world, place, 3.0);
    world.run_tick().unwrap();
    assert_eq!(holds(&world), [1.0, 1.0, 1.0], "the first one listed has slept longest");
}

/// Which drill fills next decides what comes later, so it is in the key, in sleep and awake
#[test]
fn the_turns_of_several_drills_at_one_container_are_in_the_repeat_key() {
    let (awake, _, place) = full_chest_with_drills(2);
    let mut asleep = awake.clone();
    asleep.run_tick().unwrap();
    let room = asleep.sched.sleepers[place].for_room.unwrap();
    let mut turned = asleep.clone();
    turned.sched.notify(room);
    for drill in [0, 1] { turned.sched.drill_sleeps(drill, room); }
    let mut turned_awake = awake.clone();
    turned_awake.sched.drill_order.reverse();
    for (world, turned) in [(asleep, turned), (awake, turned_awake)] {
        assert!(repeat_key_of(&world) == repeat_key_of(&world.clone()), "a copy has the same key");
        assert!(repeat_key_of(&world) != repeat_key_of(&turned), "the other order has another");
        let after = [world, turned].map(|mut world| {
            take_ore(&mut world, place, 4.0);
            world.run_tick().unwrap();
            holds(&world)
        });
        assert_eq!(after, [[6.0, 2.0], [2.0, 6.0]]);
    }
}

/// A car with one slot for iron ore, which is full, and one for coal, which has room. The iron drills A and B sleep, A the
/// longest. The coal drill's drop wakes both: whoever acts after it falls asleep again in that tick, before those that
/// acted ahead of it. So the place of a drill in sleep beside one that is awake is in the key
#[test]
fn a_sleeping_drills_place_beside_one_awake_is_in_the_repeat_key() {
    let filters = [("iron-ore", 1), ("coal", 2)].map(|(ore, slot)| json!({"slot": slot, "item": item(ore)}));
    let blocked = (3..=80).map(|slot| json!({"slot": slot, "blocked": true}));
    let car = json!({"id": 1, "type": "car", "slot_filters": filters.into_iter().chain(blocked).collect::<Vec<_>>()});
    let (mut world, _, place) = with_drills(car, &["iron-ore", "iron-ore", "coal"]);
    let [iron, coal] = ["iron-ore", "coal"].map(|ore| item_by_name(&world, ore));
    world.containers[place].insert(iron, 50.0).unwrap();
    for (drill, (ore, count)) in [(iron, 6.0), (iron, 4.0), (coal, 1.0)].into_iter().enumerate() { world.drills[drill].held.add(ore, count); }
    let room = world.sched.sleepers[place].for_room.unwrap();
    for drill in [0, 1] { world.sched.drill_sleeps(drill, room); }
    let [ahead, behind] = [[0, 1, 2], [0, 2, 1]].map(|order| {
        let mut world = world.clone();
        world.sched.drill_order = order.to_vec();
        world
    });
    assert!(repeat_key_of(&ahead) != repeat_key_of(&behind));
    let after = [ahead, behind].map(|mut world| {
        world.run_tick().unwrap();
        take_ore(&mut world, place, 4.0);
        world.run_tick().unwrap();
        holds(&world)[..2].to_vec()
    });
    assert_eq!(after, [[2.0, 4.0], [6.0, 0.0]]);
}

/// A drill alone at its container has nobody to take turns with: its place beside a waiting inserter changes nothing later
#[test]
fn a_lone_drills_place_in_the_wake_list_is_not_in_the_repeat_key() {
    let (mut world, loader, place) = full_chest_with_drills(1);
    world.run_tick().unwrap();
    let room = world.sched.sleepers[place].for_room.unwrap();
    let loader = world.sched.member_of[loader];
    let [mut drill_first, mut loader_first] = [world.clone(), world.clone()];
    drill_first.sched.register_entry(loader, &[room]);
    loader_first.sched.notify(room);
    loader_first.sched.register_entry(loader, &[room]);
    loader_first.sched.drill_sleeps(0, room);
    assert_ne!(drill_first.sched.sleepers_on(room), loader_first.sched.sleepers_on(room));
    assert!(repeat_key_of(&drill_first) == repeat_key_of(&loader_first));
}

/// A car has one wake list, so what one drill drops wakes the other, which finds no room. Each still acts once a tick
#[test]
fn a_drill_that_another_ones_drop_wakes_at_a_car_acts_once_a_tick() {
    let filters = [("iron-ore", 1), ("coal", 2)].map(|(ore, slot)| json!({"slot": slot, "item": item(ore)}));
    let blocked = (3..=80).map(|slot| json!({"slot": slot, "blocked": true}));
    let car = json!({"id": 1, "type": "car", "slot_filters": filters.into_iter().chain(blocked).collect::<Vec<_>>()});
    for ores in [["iron-ore", "coal"], ["coal", "iron-ore"]] {
        let (mut world, _, place) = with_drills(car.clone(), &ores);
        let [iron, coal] = ["iron-ore", "coal"].map(|ore| world.drills.iter().position(|d| world.items[d.item].name == ore).unwrap());
        let ore = world.drills[iron].item;
        world.containers[place].insert(ore, 50.0).unwrap();
        world.drills[iron].held.add(ore, 6.0);
        for _ in 0..600 { world.run_tick().unwrap(); }
        let drill = &world.drills[coal];
        assert!(drill.results_placed > 10.0);
        let mined = drill.results_placed + drill.held.get(drill.item) + drill.progress;
        assert!((mined - 600.0 * drill.step).abs() < 1e-6, "{mined}");
        assert_eq!((world.drills[iron].held.get(ore), world.drills[iron].results_placed), (6.0, 0.0));
    }
}

/// A run that goes on from a copy, as from a finished warm-up, does what the run itself does
#[test]
fn a_copy_keeps_who_sleeps_at_a_container() {
    let (mut world, _, arms) = both_asleep(1);
    let mut copy = world.clone();
    for run in [&mut world, &mut copy] { let_the_taker_go(run, &arms); }
    for _ in 0..300 {
        world.run_tick().unwrap();
        copy.run_tick().unwrap();
        assert_eq!(arms.map(|arm| (held(&world, arm), active(&world, arm))), arms.map(|arm| (held(&copy, arm), active(&copy, arm))), "tick {}", world.tick);
    }
    assert!(world.machines[0].crafts_started > 0 || held(&world, arms[2]) > 0.0);
}

/// The state shown for an inserter in sleep at a container is the wait the game shows: for source items with an empty
/// hand, for more items with a part of one, for space over a full container
#[test]
fn an_inserter_asleep_at_a_container_is_shown_waiting() {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
    let shown = |world: &World, arm: usize| status_name(shown_state(&world.inserters[arm], &world.machines, &world.containers, Some(world.sched.listing_of(arm))));
    let (mut world, _, arms) = shared_chest();
    let (chest, plates, taker) = (chest_of(&world, arms[0]), item_by_name(&world, "iron-plate"), arms[2]);
    for loader in [arms[0], arms[1]] { world.inserters[loader].control = Control::never(); }
    for (put_in, state) in [(0.0, GAME_WAITING_FOR_SOURCE_ITEMS), (2.0, GAME_WAITING_FOR_MORE_ITEMS)] {
        world.containers[chest].insert(plates, put_in).unwrap();
        world.container_changed(chest);
        for _ in 0..60 { world.run_tick().unwrap(); }
        assert_eq!(held(&world, taker), put_in);
        assert!(!active(&world, taker), "asleep with {put_in} plates");
        assert_eq!(shown(&world, taker), status_name(state), "with {put_in} plates in its hand");
    }
    let (mut world, _, arms) = both_asleep(0);
    assert_eq!(held(&world, arms[0]), 8.0);
    assert_eq!(shown(&world, arms[0]), status_name(GAME_WAITING_FOR_SPACE));
    // a take wakes it, and until its next update the game shows it working
    let_the_taker_go(&mut world, &arms);
    while held(&world, arms[2]) == 0.0 { world.run_tick().unwrap(); }
    assert_eq!((held(&world, arms[0]), active(&world, arms[0])), (8.0, true));
    assert_eq!(shown(&world, arms[0]), status_name(GAME_WORKING));
}

/// A hand that has filled its container shows its own work: on its way back it works, and at rest it waits for source items
/// (for more, with a part of a hand), whether its source has items or not. A full steel chest shows it waiting for space all the way.
/// Recorded in tests/game/mechanics/waiting-loaders and, for the part of a hand, rocket-silo-ingredients
#[test]
fn a_hand_that_leaves_a_full_container_is_shown_by_the_containers_kind() {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
    let plate = item("iron-plate");
    let slots = [GAME_WORKING, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_MORE_ITEMS];
    for (sink, states) in [
        (json!({"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": plate}), [GAME_WAITING_FOR_SPACE; 3]),
        (json!({"id": 1, "type": "car"}), slots),
        (json!({"id": 1, "type": "cargo-wagon"}), slots),
    ] {
        for left_at_source in [0.0, 24.0] {
            let (mut world, labels) = world_of_config(json!({
                "setpoint": {"item": item("iron-gear-wheel"), "items_per_second": 1, "copies": 1},
                "machines": [{"id": 1, "recipe": item("iron-gear-wheel"), "crafting_speed": 1, "productivity": 0}],
                "chests": [sink, {"id": 2, "type": "buffer-chest", "storage_size": 1, "item_filter": plate}],
                "inserters": [{"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 1}, "stack_size": 12, "filters": [plate]}],
                "belts": []
            }));
            let (arm, plates) = (inserter(&labels, "1"), item_by_name(&world, "iron-plate"));
            let shown = |world: &World| status_name(shown_state(&world.inserters[arm], &world.machines, &world.containers, Some(world.sched.listing_of(arm))));
            let (container, Pickup::Container { container: source, .. }) = (chest_of(&world, arm), &world.inserters[arm].pickup) else { panic!("it takes from a chest") };
            let source = *source;
            world.inserters[arm].control = Control::always();
            let but_a_hand = world.containers[container].space_for(plates) - 12.0;
            world.containers[container].insert(plates, but_a_hand).unwrap();
            world.containers[source].insert(plates, 12.0 + left_at_source).unwrap();
            while world.containers[container].space_for(plates) > 0.0 { world.run_tick().unwrap(); }
            let case = format!("{sink} with {left_at_source} at the source");
            let mut way_back = 0;
            while world.inserters[arm].phase != InserterPhase::Idle {
                assert_eq!((held(&world, arm), shown(&world)), (0.0, status_name(states[0])), "on its way back from {case}");
                world.run_tick().unwrap();
                way_back += 1;
            }
            assert!(way_back > 1, "{case}");
            for _ in 0..20 {
                assert_eq!((held(&world, arm), shown(&world)), (0.0, status_name(states[1])), "at rest, {case}");
                world.run_tick().unwrap();
            }
            world.inserters[arm].held = Some((plates, 4.0));
            assert_eq!(shown(&world), status_name(states[2]), "a part of a hand at rest, {case}");
        }
    }
}

/// Two takers asleep at one empty chest: the first, into a machine, with 2 of its 4 plates and the longer asleep, the
/// second, into a chest, with an empty hand
fn a_part_hand_and_an_empty_one_asleep() -> (World, [usize; 3]) {
    let (gear, plate) = (item("iron-gear-wheel"), item("iron-plate"));
    let (mut world, labels) = world_of_config(json!({
        "setpoint": {"item": gear, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": gear, "crafting_speed": 1, "productivity": 0}],
        "chests": [
            {"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": plate},
            {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": plate, "request_count": 100}]},
            {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
        ],
        "inserters": [
            {"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 1}, "stack_size": 12, "filters": [plate]},
            {"id": 2, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 4, "filters": [plate]},
            {"id": 3, "source": {"type": "chest", "id": 1}, "sink": {"type": "chest", "id": 3}, "stack_size": 4, "filters": [plate]},
            {"id": 4, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 3}, "stack_size": 1, "filters": [gear]}
        ],
        "belts": []
    }));
    let arms = ["1", "2", "3"].map(|id| inserter(&labels, id));
    let [loader, part, empty] = arms;
    for (arm, control) in [(loader, Control::never()), (part, Control::always()), (empty, Control::never())] { world.inserters[arm].control = control; }
    world.controls_changed();
    for _ in 0..60 { world.run_tick().unwrap(); }
    two_plates_come(&mut world, loader);
    for _ in 0..5 { world.run_tick().unwrap(); }
    world.inserters[empty].control = Control::always();
    world.controls_changed();
    world.sched.alarm(world.sched.member_of[empty]);
    for _ in 0..60 { world.run_tick().unwrap(); }
    assert_eq!([part, empty].map(|arm| (held(&world, arm), active(&world, arm))), [(2.0, false), (0.0, false)]);
    (world, arms)
}

fn two_plates_come(world: &mut World, loader: usize) {
    let (chest, plates) = (chest_of(world, loader), item_by_name(world, "iron-plate"));
    world.containers[chest].insert(plates, 2.0).unwrap();
    world.container_changed(chest);
}

/// The machine gets the plates of one craft from outside and starts it
fn a_craft_starts(world: &mut World) {
    let (plates, started) = (item_by_name(world, "iron-plate"), world.machines[0].crafts_started);
    world.machines[0].inventory.add(plates, 2.0);
    world.machines_changed();
    let mut ticks = 0;
    while world.machines[0].crafts_started == started { world.run_tick().unwrap(); ticks += 1; assert!(ticks < 5); }
}

/// A hand that took a part from a container sleeps on the list of the machine it puts into too, as one that took it from a
/// machine does. A craft start wakes it, it finds nothing more and is then the last to have gone to sleep at the container
#[test]
fn a_craft_start_wakes_a_part_hand_that_waits_at_a_container() {
    for craft in [false, true] {
        let (mut world, [loader, part, empty]) = a_part_hand_and_an_empty_one_asleep();
        if craft {
            a_craft_starts(&mut world);
            assert_eq!([part, empty].map(|arm| active(&world, arm)), [true, false], "the craft start wakes the part hand alone");
            for _ in 0..3 { world.run_tick().unwrap(); }
            assert_eq!([part, empty].map(|arm| (held(&world, arm), active(&world, arm))), [(2.0, false), (0.0, false)], "nothing came");
        }
        two_plates_come(&mut world, loader);
        world.run_tick().unwrap();
        // the longest in sleep is served first
        assert_eq!([part, empty].map(|arm| held(&world, arm)), if craft { [2.0, 2.0] } else { [4.0, 0.0] }, "craft start {craft}");
    }
}

/// The machine's list is part of the state a repeat is found by, and of a copy, as from a finished warm-up
#[test]
fn the_machines_list_of_a_part_hand_at_a_container_is_in_the_repeat_key_and_in_a_copy() {
    let (mut world, [_, part, empty]) = a_part_hand_and_an_empty_one_asleep();
    let key_of = |world: &mut World| {
        let mut key = crate::world::repeat_key::StateKey::default();
        crate::world::repeat_key::key_into(world, false, &mut key).unwrap();
        key
    };
    let mut without = world.clone();
    for arm in [part, empty] { without.sched.register_entry_of(without.sched.member_of[arm], crate::scheduling::WaitList::Source); }
    assert!(key_of(&mut world) == key_of(&mut world.clone()), "a copy has the same key");
    assert!(key_of(&mut world) != key_of(&mut without), "without the machine's list it has another");
    let mut copy = world.clone();
    a_craft_starts(&mut copy);
    assert!(active(&copy, part), "the copy's part hand is woken too");
}

/// A legendary stack inserter that takes plates from a backed-up turbo belt, with the arm that turns and extends, into a
/// chest of one stack with `contents` plates in it. The taker at the chest, held off, is let go by the test
fn belt_to_chest(source: &Value, contents: f64) -> (World, [usize; 3]) {
    let plate = item("iron-plate");
    let lane = json!({"ingredient": plate, "stack_size": 4, "lane_end": {"kind": "dead_end"}});
    let mut from = json!({"type": "belt", "id": 1, "near_lane": 1});
    from.as_object_mut().unwrap().extend(source.as_object().unwrap().clone());
    let (mut world, labels) = world_of_config(json!({
        "setpoint": {"item": plate, "items_per_second": 1, "copies": 1},
        "machines": [],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [lane, lane]}],
        "chests": [
            {"id": 1, "type": "buffer-chest", "storage_size": 1, "item_filter": plate},
            {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
        ],
        "inserters": [
            {"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "source": from, "sink": {"type": "chest", "id": 1}, "filters": [plate]},
            {"id": 2, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "source": {"type": "chest", "id": 1}, "sink": {"type": "chest", "id": 2}, "filters": [plate]}
        ]
    }));
    let arms = ["1", "2"].map(|id| inserter(&labels, id));
    world.inserters[arms[0]].control = Control::always();
    world.inserters[arms[1]].control = Control::never();
    assert!(world.inserters[arms[0]].turning.is_some(), "an arm that turns and extends: {source}");
    let chest = chest_of(&world, arms[0]);
    let plates = item_by_name(&world, "iron-plate");
    world.containers[chest].inventory.set(plates, contents);
    (world, [arms[0], arms[1], chest])
}

/// The hand, and where the arm is, in each of the updates after the one of the drop. The chest is emptied first
fn after_the_drop(world: &mut World, arm: usize, chest: usize, ticks: usize) -> Vec<(f64, InserterPhase, f64, f64)> {
    let plates = item_by_name(world, "iron-plate");
    world.containers[chest].inventory.set(plates, 0.0);
    (0..ticks).map(|_| {
        world.run_tick().unwrap();
        let turning = world.inserters[arm].turning.as_ref().unwrap();
        (held(world, arm), world.inserters[arm].status, turning.angle, turning.radius)
    }).collect()
}

/// An arm that turns and extends waits over a full chest as any other: asleep, and a take lets it drop a tick later. The
/// wait changes nothing of its way back and of the pickup after it
#[test]
fn an_arm_that_turns_and_extends_drops_a_tick_after_the_take_and_goes_back_as_without_the_wait() {
    for source in [
        json!({"pickup_layout": "bend-right-upstream", "pickup_lane_lines": [1, 2]}),
        json!({"pickup_layout": "bend-left-open-side", "pickup_lane_lines": [1, 2]}),
        json!({"pickup_layout": "side-exit"}),
    ] {
        let (mut free, [arm, _, chest]) = belt_to_chest(&source, 0.0);
        let plates = item_by_name(&free, "iron-plate");
        let mut ticks = 0;
        while free.containers[chest].inventory.get(plates) == 0.0 { free.run_tick().unwrap(); ticks += 1; assert!(ticks < 200, "{source}"); }
        let expected = after_the_drop(&mut free, arm, chest, 40);
        assert!(expected.iter().any(|row| row.0 == 16.0), "the next hand fills in that time: {source}");

        // full but for one hand when the inserter sets out: it starts, and finds the chest full when it arrives
        let (mut world, [arm, taker, chest]) = belt_to_chest(&source, 84.0);
        while held(&world, arm) < 16.0 { world.run_tick().unwrap(); }
        world.containers[chest].inventory.set(plates, 100.0);
        for _ in 0..200 { world.run_tick().unwrap(); }
        assert_eq!((held(&world, arm), active(&world, arm)), (16.0, false), "asleep with its hand: {source}");
        world.inserters[taker].control = Control::always();
        world.controls_changed();
        world.sched.alarm(world.sched.member_of[taker]);
        ticks = 0;
        while held(&world, taker) == 0.0 { world.run_tick().unwrap(); ticks += 1; assert!(ticks < 60); }
        assert_eq!((held(&world, arm), world.containers[chest].inventory.get(plates)), (16.0, 84.0), "the tick of the take: {source}");
        world.run_tick().unwrap();
        assert_eq!((held(&world, arm), world.containers[chest].inventory.get(plates)), (0.0, 100.0), "a tick later: {source}");
        world.inserters[taker].control = Control::never();
        world.controls_changed();
        assert_eq!(after_the_drop(&mut world, arm, chest, 40), expected, "{source}");
    }
}

/// An arm that turns and extends, asleep over its full chest with the rest of a hand, or at the belt with none: a take wakes
/// it, but another loader has filled the room before it. It sleeps again with its arm as it was, and does the same after the
/// next take as without that wake. While it sleeps its arm stays part of the state a repeat is found by
#[test]
fn an_arm_that_turns_and_extends_sleeps_again_with_its_arm_as_it_was_when_it_finds_no_room() {
    let source = json!({"pickup_layout": "side-exit"});
    let key_of = |world: &World| {
        let mut key = crate::world::repeat_key::StateKey::default();
        crate::world::repeat_key::key_into(&mut world.clone(), false, &mut key).unwrap();
        key
    };
    let arm_of = |world: &World, arm: usize| {
        let turning = world.inserters[arm].turning.as_ref().unwrap();
        (turning.angle, turning.radius, turning.lock, turning.since_grab)
    };
    // 90: 10 of a hand of 16 fit, and 6 wait over the chest. 84: the hand fits, and the next one is not fetched
    for (contents, waits_with) in [(90.0, 6.0), (84.0, 0.0)] {
        let after_a_take = [false, true].map(|woken| {
            let (mut world, [arm, taker, chest]) = belt_to_chest(&source, contents);
            for _ in 0..200 { world.run_tick().unwrap(); }
            assert_eq!((held(&world, arm), active(&world, arm)), (waits_with, false), "asleep");
            let stood = arm_of(&world, arm);
            let mut turned = world.clone();
            turned.inserters[arm].turning.as_mut().unwrap().angle += 0.1;
            assert!(key_of(&turned) != key_of(&world), "the arm is in the key");
            if woken {
                world.sched.room_came(chest);
                assert!(active(&world, arm), "awake");
            }
            for _ in 0..5 { world.run_tick().unwrap(); }
            assert_eq!((held(&world, arm), active(&world, arm)), (waits_with, false), "asleep again");
            assert_eq!(arm_of(&world, arm), stood, "the arm did not move");
            world.inserters[taker].control = Control::always();
            world.controls_changed();
            world.sched.alarm(world.sched.member_of[taker]);
            (0..120).map(|_| {
                world.run_tick().unwrap();
                (held(&world, arm), held(&world, taker), arm_of(&world, arm))
            }).collect::<Vec<_>>()
        });
        assert!(after_a_take[0].iter().any(|row| row.0 == 16.0), "the next hand fills in that time");
        assert_eq!(after_a_take[0], after_a_take[1], "{contents} plates at first");
    }
}
