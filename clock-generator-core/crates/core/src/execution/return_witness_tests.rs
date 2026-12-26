use std::io::Read;

use serde_json::Value;

use super::*;
use crate::build::build_of;
use crate::config::{parse_config, world_of, FactorioGameData, RadiusTable};
use crate::execution::repeat_certificate::{RepeatCertificate, RepeatEvidence};
use crate::plan::targets_of;
use crate::shared_lane::{FeederArgs, Ratio, SharedLane, SharedLaneArgs};
use crate::world::repeat_key::{certificate_key_into, StateKey};
use crate::world::InputView;

const DATA: &str = include_str!("../../../../../clock-generator/resources/data-filtered.json");
const S1_IRON_GEAR_BULK: &str = include_str!(
    "../../../../../clock-generator/resources/config-samples/intermediates/iron-gear-wheel/iron-gear-wheel-bulk.json"
);
const STONE_BRICK_DRILL_BELT: &str = include_str!(
    "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json"
);
const S4_FLUID_IRON_ZST: &[u8] = include_bytes!(
    "../../../../../clock-generator/tests/game/builds/fluid-clock-configs/iron.json.zst"
);

fn game_data() -> FactorioGameData {
    serde_json::from_str(DATA).expect("data-filtered.json parses")
}

fn load_world(raw: &str) -> (World, Labels) {
    let mut value: Value = serde_json::from_str(raw).expect("sample json parses");
    value.as_object_mut().unwrap().remove("format");
    let config = parse_config(&value.to_string()).expect("config parses");
    let data = game_data();
    let build = build_of(&config, &data).expect("build succeeds");
    world_of(&build, &data, &RadiusTable::builtin(), false).expect("world builds")
}

fn load_casting_world() -> (World, Labels) {
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(S4_FLUID_IRON_ZST).expect("zstd header");
    let mut text = String::new();
    decoder.read_to_string(&mut text).expect("zstd decode");
    let mut value: Value = serde_json::from_str(&text).expect("fluid iron json parses");
    value.as_object_mut().unwrap().remove("format");
    value.as_object_mut().unwrap().remove("research");
    let config = parse_config(&value.to_string()).expect("casting config parses");
    let data = game_data();
    let build = build_of(&config, &data).expect("casting build succeeds");
    let plan_build = build.plan_build();
    let (setpoint, overrides) = targets_of(&config.setpoint, config.overrides.as_ref()).expect("casting targets");
    let plan = crate::plan::plan_of(&plan_build, &setpoint, &overrides, &[], false, &mut || Ok(vec![]))
        .expect("casting plan succeeds");
    let (mut world, labels) = world_of(&build, &data, &RadiusTable::builtin(), false).expect("casting world builds");
    let pacing = plan.fluid_pacing.as_ref().expect("fluid-iron-recording has fluid pacing");
    pacing.set_caster_cadence(&mut world, &labels.machines).expect("caster cadence");
    pacing.start_casting_stock(&mut world, &labels.machines).expect("casting stock");
    assert!(world.casting.is_some(), "S4 must have world.casting.is_some()");
    (world, labels)
}

fn dummy_evidence(closing_bin: i64, repeat_ticks: i64) -> RepeatEvidence {
    RepeatEvidence {
        first_bin: 0,
        closing_bin,
        repeat_ticks,
        observed_repeats: 1,
        certificate: RepeatCertificate {
            epsilon: 0.0,
            margin: None,
            drift_per_repeat: 0.0,
            safe_repeats: None,
            margin_below: None,
            margin_above: None,
            ulp_per_repeat: 0.0,
            safe_ticks: None,
            safe_ticks_two_sided: None,
            safe_ticks_strict: None,
        },
    }
}

#[test]
fn decodes_s1_from_key_bit_for_bit_and_stays_frozen_after_stepping() {
    let (mut world, labels) = load_world(S1_IRON_GEAR_BULK);
    for _ in 0..80 {
        world.run_tick().unwrap();
    }
    // Give the machine a non-zero productivity bonus too so we verify bonus decoding.
    world.machines[0].bonus_progress = 0.375;

    let meta = WitnessMeta::of(&world, &labels, None);
    let mut key = StateKey::default();
    let mut bonus = Vec::new();
    certificate_key_into(&mut world, &mut key, &mut bonus).unwrap();
    assert_eq!(bonus.len(), world.machines.len());

    let snapshot_machines: Vec<_> = world.machines.iter().enumerate().map(|(i, m)| {
        let inputs: Vec<(crate::ItemRef, u64)> = m.inputs.iter().map(|v| {
            let count = if v.self_kept { m.self_inventory.get(v.item) } else { m.inventory.get(v.item) };
            (world.items[v.item].clone(), count.to_bits())
        }).collect();
        let outputs: Vec<(crate::ItemRef, u64)> = m.results.iter()
            .filter(|&&(item, _)| !m.inputs.iter().any(|v| !v.self_kept && v.item == item))
            .map(|&(item, _)| (world.items[item].clone(), m.inventory.get(item).to_bits()))
            .collect();
        let craft = if m.recipe_seconds == 0.0 { 0.0 } else { m.seconds / m.recipe_seconds };
        (labels.machines[i].clone(), inputs, outputs, craft.to_bits(), m.bonus_progress.to_bits())
    }).collect();
    let snapshot_hands: Vec<_> = world.inserters.iter().enumerate().map(|(i, ins)| {
        let held = ins.held.filter(|&(_, n)| n != 0.0).map(|(item, n)| (world.items[item].clone(), n.to_bits()));
        (labels.inserters[i].0.clone(), held)
    }).collect();

    let witness = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(10, 240), 120)
        .expect("S1 key decodes");
    assert_eq!(witness.bins, WitnessBins { from: 8, to: 10, bin_ticks: 120, period_ticks: 240 });
    assert_eq!(witness.covered, vec![WitnessKind::Machines, WitnessKind::Hands]);
    assert!(witness.lanes.is_empty());

    assert_eq!(witness.machines.len(), snapshot_machines.len());
    for (decoded, (id, inputs, outputs, craft_bits, prod_bits)) in witness.machines.iter().zip(&snapshot_machines) {
        assert_eq!(&decoded.entity_id, id);
        assert_eq!(decoded.copy, 1);
        let decoded_inputs: Vec<_> = decoded.inputs.iter().map(|x| (x.item.clone(), x.count.to_bits())).collect();
        let decoded_outputs: Vec<_> = decoded.outputs.iter().map(|x| (x.item.clone(), x.count.to_bits())).collect();
        assert_eq!(&decoded_inputs, inputs);
        assert_eq!(&decoded_outputs, outputs);
        assert_eq!(decoded.crafting_progress.to_bits(), *craft_bits);
        assert_eq!(decoded.productivity_progress.to_bits(), *prod_bits);
    }

    assert_eq!(witness.hands.len(), snapshot_hands.len());
    for (decoded, (id, held)) in witness.hands.iter().zip(&snapshot_hands) {
        assert_eq!(&decoded.inserter_id, id);
        assert_eq!(decoded.copy, 1);
        match held {
            None => {
                assert_eq!(decoded.item, None);
                assert_eq!(decoded.count.to_bits(), 0.0_f64.to_bits());
            }
            Some((item, bits)) => {
                assert_eq!(decoded.item.as_ref(), Some(item));
                assert_eq!(decoded.count.to_bits(), *bits);
            }
        }
    }

    // Step the world on and decode the stored key again: result is unchanged.
    for _ in 0..40 {
        world.run_tick().unwrap();
    }
    let witness_after = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(10, 240), 120)
        .expect("stored key still decodes");
    assert_eq!(witness_after, witness);
}

#[test]
fn s4_casting_reads_productivity_from_machine_key_with_empty_bonus_vec() {
    let (mut world, labels) = load_casting_world();
    for _ in 0..100 {
        world.run_tick().unwrap();
    }
    world.machines[0].bonus_progress = 0.625;
    world.machines[1].bonus_progress = 1.25;

    let meta = WitnessMeta::of(&world, &labels, None);
    let mut key = StateKey::default();
    let mut bonus = Vec::new();
    certificate_key_into(&mut world, &mut key, &mut bonus).unwrap();
    assert!(bonus.is_empty(), "casting leaves companion bonus vector empty");

    let witness = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(4, 120), 60)
        .expect("S4 casting key decodes");
    assert_eq!(witness.machines.len(), 2);
    assert_eq!(witness.machines[0].productivity_progress.to_bits(), 0.625_f64.to_bits());
    assert_eq!(witness.machines[1].productivity_progress.to_bits(), 1.25_f64.to_bits());
}

#[test]
fn drill_belt_single_copy_leaves_lanes_empty_and_out_of_covered() {
    let (mut world, labels) = load_world(STONE_BRICK_DRILL_BELT);
    for _ in 0..30 {
        world.run_tick().unwrap();
    }
    assert_eq!(world.belts.shared_lanes.len(), 1);
    let meta = WitnessMeta::of(&world, &labels, None);
    let mut key = StateKey::default();
    let mut bonus = Vec::new();
    certificate_key_into(&mut world, &mut key, &mut bonus).unwrap();

    let witness = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(4, 120), 60)
        .expect("drill-belt single-copy key decodes");
    assert!(witness.lanes.is_empty());
    assert_eq!(witness.covered, vec![WitnessKind::Machines, WitnessKind::Hands]);
}

#[test]
fn shared_lane_key_items_round_trips_with_feeders_and_cuts() {
    let mut lane = SharedLane::new(SharedLaneArgs {
        speed: 32.0,
        stack_size: 4.0,
        supply: Ratio { numerator: 60.0, denominator: 1.0 },
        infinite_end: None,
        length_tiles: 10.0,
        feeders: vec![
            FeederArgs { spot_tiles: 0.0, hand_items: 4.0, drop_items: 4.0, rotation_ticks: 10.0, pickup_ticks: 2.0 },
            FeederArgs { spot_tiles: 2.0, hand_items: 8.0, drop_items: 4.0, rotation_ticks: 12.0, pickup_ticks: 3.0 },
        ],
        cuts_tiles: Some(vec![3.0, 6.0, 9.0]),
    });
    lane.advance_to(30);
    lane.close_entry(30);
    lane.advance_to(45);
    let _ = lane.take_at(0, 2.0);
    lane.open_entry(45);
    lane.advance_to(60);

    let mut words = Vec::new();
    lane.key_into_with(60, &mut words, f64::to_bits);
    let (total, read) = SharedLane::key_items(&words).expect("lane words decode");
    assert_eq!(read, words.len());
    assert_eq!(total.to_bits(), lane.items().to_bits());
    // Truncated words must return None.
    assert!(SharedLane::key_items(&words[..words.len() - 1]).is_none());
}

#[test]
fn clone_bytes_matches_struct_plus_owned_vec_and_string_capacities() {
    let (mut world, labels) = load_world(S1_IRON_GEAR_BULK);
    for _ in 0..40 {
        world.run_tick().unwrap();
    }
    let meta = WitnessMeta::of(&world, &labels, None);
    let mut key = StateKey::default();
    let mut bonus = Vec::new();
    certificate_key_into(&mut world, &mut key, &mut bonus).unwrap();
    let w = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(4, 120), 60).unwrap();

    let expected = std::mem::size_of::<ReturnWitness>()
        + w.machines.capacity() * std::mem::size_of::<WitnessMachine>()
        + w.machines.iter().map(|m| {
            m.entity_id.capacity()
                + m.inputs.capacity() * std::mem::size_of::<WitnessItemCount>()
                + m.inputs.iter().map(|x| x.item.name.capacity()).sum::<usize>()
                + m.outputs.capacity() * std::mem::size_of::<WitnessItemCount>()
                + m.outputs.iter().map(|x| x.item.name.capacity()).sum::<usize>()
        }).sum::<usize>()
        + w.hands.capacity() * std::mem::size_of::<WitnessHand>()
        + w.hands.iter().map(|h| {
            h.inserter_id.capacity() + h.item.as_ref().map_or(0, |i| i.name.capacity())
        }).sum::<usize>()
        + w.lanes.capacity() * std::mem::size_of::<WitnessLane>()
        + w.lanes.iter().map(|l| {
            l.items.capacity() * std::mem::size_of::<WitnessItemCount>()
                + l.items.iter().map(|x| x.item.name.capacity()).sum::<usize>()
        }).sum::<usize>()
        + w.covered.capacity() * std::mem::size_of::<WitnessKind>();
    assert_eq!(w.clone_bytes(), expected);
}

#[test]
fn shared_input_and_output_item_is_listed_under_inputs_only() {
    let (mut world, labels) = load_world(S1_IRON_GEAR_BULK);
    let out_item = world.machines[0].results[0].0;
    // Make the output item also a non-self-kept input on the same machine.
    world.machines[0].inputs.push(InputView { item: out_item, limit: 10.0, self_kept: false, near: 0 });
    world.machines[0].inventory.set(out_item, 7.0);

    let meta = WitnessMeta::of(&world, &labels, None);
    let mut key = StateKey::default();
    let mut bonus = Vec::new();
    certificate_key_into(&mut world, &mut key, &mut bonus).unwrap();

    let witness = ReturnWitness::from_key(&key, &bonus, &meta, dummy_evidence(2, 60), 60)
        .expect("shared-item key decodes");
    let m = &witness.machines[0];
    let item_ref = &world.items[out_item];
    let in_inputs: Vec<_> = m.inputs.iter().filter(|x| &x.item == item_ref).collect();
    let in_outputs: Vec<_> = m.outputs.iter().filter(|x| &x.item == item_ref).collect();
    assert_eq!(in_inputs.len(), 1);
    assert_eq!(in_inputs[0].count, 7.0);
    assert!(in_outputs.is_empty(), "shared non-self-kept item must not appear in outputs too");
}

/// A run of the copies the generator sent the core for a public sample, replayed, with every loss-trial proof's
/// decoded witness held against the live world at its closing boundary: machines, hands and each shared lane's stacks
fn copies_witnesses_match_the_live_world(fixture: &[u8]) -> Vec<(Value, ReturnWitness)> {
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(fixture).expect("zstd header");
    let mut text = String::new();
    decoder.read_to_string(&mut text).expect("zstd decode");
    let mut session = crate::session::Session::new(game_data(), RadiusTable::builtin());
    live_check::PAIRS.with(|pairs| *pairs.borrow_mut() = Some(vec![]));
    let answer = crate::request::Request::read(&text).and_then(|request| request.run(&mut session));
    let pairs = live_check::PAIRS.with(|pairs| pairs.borrow_mut().take()).unwrap();
    let answer: Value = serde_json::from_str(&answer.expect("the copies request runs")).unwrap();
    assert!(!pairs.is_empty(), "the run proves at least one loss trial");
    let bits = |w: &ReturnWitness| serde_json::to_value(w).unwrap();
    let mut checked = vec![];
    for (decoded, live) in pairs {
        let decoded = decoded.expect("a proved loss trial decodes a witness");
        assert!(decoded.covered.contains(&WitnessKind::Lanes) && !decoded.lanes.is_empty(), "a run of the copies decodes its lanes");
        assert_eq!(decoded.machines.len(), live.machines.len());
        for (d, l) in decoded.machines.iter().zip(&live.machines) {
            assert_eq!((&d.entity_id, d.copy), (&l.entity_id, l.copy));
            assert_eq!(d.crafting_progress.to_bits(), l.crafting_progress.to_bits(), "{} copy {} crafting", d.entity_id, d.copy);
            assert_eq!(d.productivity_progress.to_bits(), l.productivity_progress.to_bits(), "{} copy {} bonus", d.entity_id, d.copy);
            for (dx, lx) in d.inputs.iter().zip(&l.inputs).chain(d.outputs.iter().zip(&l.outputs)) {
                assert_eq!((&dx.item, dx.count.to_bits()), (&lx.item, lx.count.to_bits()), "{} copy {}", d.entity_id, d.copy);
            }
            assert_eq!((d.inputs.len(), d.outputs.len()), (l.inputs.len(), l.outputs.len()));
        }
        assert_eq!(decoded.hands.len(), live.hands.len());
        for (d, l) in decoded.hands.iter().zip(&live.hands) {
            assert_eq!((&d.inserter_id, d.copy, &d.item, d.count.to_bits()), (&l.inserter_id, l.copy, &l.item, l.count.to_bits()));
        }
        assert_eq!(decoded.lanes.len(), live.lanes.len());
        for (d, l) in decoded.lanes.iter().zip(&live.lanes) {
            assert_eq!((d.belt_id, d.lane, &d.items[0].item), (l.belt_id, l.lane, &l.items[0].item));
            assert_eq!(d.items[0].count.to_bits(), l.items[0].count.to_bits(), "belt {} lane {}", d.belt_id, d.lane);
        }
        assert_eq!(bits(&decoded), bits(&live));
        checked.push(decoded);
    }
    // the answer publishes the very witnesses checked, beside the trials' proofs
    let published: Vec<Value> = answer["fields"]["disturbance_trial"]["trials"].as_array().unwrap().iter()
        .flat_map(|trial| [trial.get("return_witness"), trial.get("priced_repeat").and_then(|p| p.get("return_witness"))])
        .flatten().cloned().collect();
    // With `wakecheck` the session makes the run again, so each run's witnesses are held against the published ones
    let runs = if cfg!(feature = "wakecheck") { 2 } else { 1 };
    assert_eq!(checked.len(), runs * published.len());
    std::iter::repeat_n(published, runs).flatten().zip(checked).collect()
}

#[test]
fn automation_240_copies_witness_matches_the_live_world_lanes_included() {
    let checked = copies_witnesses_match_the_live_world(include_bytes!("../../tests/fixtures/return-witness-automation-240-copies.json.zst"));
    for (published, decoded) in checked {
        assert_eq!(published, serde_json::to_value(&decoded).unwrap());
        let copies: std::collections::BTreeSet<u64> = decoded.machines.iter().map(|m| m.copy).collect();
        assert_eq!(copies, (1..=9).collect(), "nine copies of machine:1");
        assert!(decoded.machines.iter().all(|m| m.entity_id == "machine:1"));
        assert!(decoded.lanes.iter().all(|l| l.belt_id == 1 && l.items[0].count > 0.0));
    }
}

#[test]
fn utility_480_partial_copy_priced_witness_matches_the_live_world() {
    let checked = copies_witnesses_match_the_live_world(include_bytes!("../../tests/fixtures/return-witness-utility-480-partial-copy.json.zst"));
    for (published, decoded) in checked {
        assert_eq!(published, serde_json::to_value(&decoded).unwrap());
        // copy 4 is the partial copy: its machines and hands are in the key and decoded like the others'
        assert!(decoded.machines.iter().any(|m| m.copy == 4));
        assert!(decoded.hands.iter().any(|h| h.copy == 4));
    }
}
