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
            FeederArgs { spot_tiles: 0.0, hand_items: 4.0, rotation_ticks: 10.0, pickup_ticks: 2.0 },
            FeederArgs { spot_tiles: 2.0, hand_items: 8.0, rotation_ticks: 12.0, pickup_ticks: 3.0 },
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
    world.machines[0].inputs.push(InputView { item: out_item, limit: 10.0, self_kept: false });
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
