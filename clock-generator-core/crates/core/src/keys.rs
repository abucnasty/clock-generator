//! The state keys as vectors of numbers: the fill's key (`fillStateKey`,
//! runner/steps/backpressure-fill-step.ts) and the warm-up's (`simulationStateKey`, runner/steady-state.ts, with
//! `controlsKeyOf`, runner/warm-up-repeat.ts). Two vectors are equal exactly where the TypeScript texts are: the same
//! derived values in the same parts, every variable part with its length first, every missing value with a tag.
#![forbid(unsafe_code)]

use crate::numbers::js_round;
use crate::world::{ContainerKind, ControlKind, Drop, Inventory, Pickup, World, TARGET_FULL};

/// A double as its text tells it apart (`String(x)`): -0 as 0, every NaN as one
pub fn word(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else if x.is_nan() {
        f64::NAN.to_bits()
    } else {
        x.to_bits()
    }
}

/// `null` inside JSON text (NaN and the infinities print as it)
const JSON_NULL: u64 = 0x7ff8_0000_0000_0001;

/// A double inside JSON text (`JSON.stringify`)
fn json_word(x: f64) -> u64 {
    if x.is_finite() { word(x) } else { JSON_NULL }
}

/// `inventoryKey` (state/inventory-state.ts 50-52): every record, a record of 0 too, sorted (by item index: the text sorts
/// by name, which splits states alike)
pub fn inventory_words(inventory: &Inventory, out: &mut Vec<u64>) {
    let mut records = inventory.records.clone();
    records.sort_by_key(|r| r.0);
    out.push(records.len() as u64);
    out.extend(records.iter().flat_map(|&(item, quantity)| [item as u64, json_word(quantity)]));
}

/// `ProgressState.keyOf`: a progress in billionths, rounded half up
fn progress_word(progress: f64) -> u64 {
    word(if progress == 0.0 { 0.0 } else { js_round(progress / 1e-9) })
}

/// Writes the key of `world` as it stands into `out` (cleared first): the fill's key with `fill`, else the warm-up's.
/// Taking it brings the lanes up to the tick, as the TypeScript's does.
pub fn key_into(world: &mut World, fill: bool, out: &mut Vec<u64>) -> Result<(), String> {
    key_segments(world, fill, !fill, out, |_| {})
}

/// The physical state at a main-clock crossing. Unlike the warm-up key it has no control suffix.
pub(crate) fn physical_key(world: &mut World, out: &mut Vec<u64>) -> Result<(), String> {
    key_segments(world, false, false, out, |_| {})
}

fn key_segments(world: &mut World, fill: bool, include_controls: bool, out: &mut Vec<u64>, mut end: impl FnMut(usize)) -> Result<(), String> {
    out.clear();
    let tick = world.tick;
    world.belts.key_into(tick, out)?;
    end(out.len());
    for c in &world.containers {
        // ConstantStorage.key, SingleItemStorage.key: the inventory and the gate; SlotStorage.key then its slots
        inventory_words(&c.inventory, out);
        for list in [&c.withheld, &c.refused] {
            let mut items = list.clone();
            items.sort_unstable();
            out.push(items.len() as u64);
            out.extend(items.iter().map(|&i| i as u64));
        }
        if let ContainerKind::Slots { slots, .. } = &c.kind {
            // slotKey (slot-inventory.ts 234-236): "" for an empty slot, else `${item}:${count}`
            out.push(slots.len() as u64);
            for s in slots {
                match s.item {
                    None => out.push(0),
                    Some(item) => out.extend([1, item as u64, word(s.count)]),
                }
            }
        }
        if let ContainerKind::Weight(w) = &c.kind {
            // WeightStorage.key: the rocket inventory's slotKey, then `#` and the input slots' JSON (always `[]`: they are
            // refused, so no words). The slots joined by "|" give "" for no slot and for one empty slot alike: no slot
            // is keyed as one empty slot
            if w.slots.is_empty() {
                out.extend([1, 0]);
            } else {
                out.push(w.slots.len() as u64);
                for s in &w.slots {
                    match s.item {
                        None => out.push(0),
                        Some(item) => out.extend([1, item as u64, word(s.count)]),
                    }
                }
            }
        }
        end(out.len());
    }
    for m in &world.machines {
        // CraftingMachineArchetype.stateKey: storage, crafting, yield, wakes, energy
        inventory_words(&m.inventory, out);
        out.push(m.self_inventory.records.len() as u64);
        out.extend(m.self_inventory.records.iter().flat_map(|&(item, quantity)| [item as u64, json_word(quantity)]));
        inventory_words(&m.fuel_inventory, out);
        out.extend([m.status as u64, (m.seconds > 0.0) as u64, progress_word(m.seconds / m.recipe_seconds)]);
        out.extend([word(m.pending_output), progress_word(m.bonus_progress)]);
        out.push(m.carry.iter().filter(|&&c| c >= 0.0).count() as u64);
        out.extend(m.carry.iter().enumerate().filter(|(_, &c)| c >= 0.0).flat_map(|(slot, &c)| [slot as u64, json_word(c)]));
        out.extend([m.output_blocked_after_last_tick as u64, m.finished_craft_in_last_tick as u64, m.started_craft_in_last_tick as u64]);
        if let Some(b) = &m.burner {
            out.extend([word(b.energy_remaining_mj), word(b.energy_buffer_mj)]);
        }
        end(out.len());
    }
    for ins in &world.inserters {
        // InserterArchetype.stateKey / fillKey: the storage, the Hand (hand.ts 485-494), the Wakes
        inventory_words(&ins.inventory, out);
        out.extend([ins.phase as u64, ins.saw_sink_blocked as u64, ins.window_opens as u64]);
        match ins.swing_entered_tick {
            None => out.push(0),
            Some(entered) => out.extend([1, word((entered - tick) as f64)]),
        }
        match ins.swing_from {
            None => out.push(0),
            Some(from) => out.extend([1, from as u64]),
        }
        if fill && ins.phase == TARGET_FULL {
            out.push(0); // "waiting"
        } else {
            out.push(1);
            match ins.drop {
                Drop::Machine { .. } | Drop::Container { .. } => out.push(word(ins.drop_ticks as f64)),
                Drop::Belt { .. } => {}
            }
        }
        match ins.pickup {
            Pickup::Machine { .. } | Pickup::Container { .. } => out.push(word(ins.pickup_ticks as f64)),
            Pickup::Belt { .. } => out.extend([ins.belt_grab_decided as u64, ins.after_swap as u64]),
        }
        out.extend([ins.status as u64, ins.waits_for_sink as u64]);
        match ins.held {
            None => out.push(0),
            Some((item, quantity)) => out.extend([1, item as u64, json_word(quantity)]),
        }
        // the pickup arm's reach while a part hand fills (BeltPickupArm.stateKey)
        match (ins.held, &ins.arm) {
            (Some((item, quantity)), Some(arm)) if quantity < ins.hand_size_of[item] => {
                match arm.radius {
                    None => out.push(1),
                    Some(r) => out.extend([2, word(r)]),
                }
                out.push((arm.last_move_tick == tick as f64) as u64);
            }
            _ => out.push(0),
        }
        out.push(ins.enabled as u64);
        end(out.len());
    }
    for d in &world.drills {
        // MiningDrillArchetype.stateKey (the fill's too): what it holds, its status, both bars as their text, and a burner
        // drill's buffer (Mining.key: an electric drill's energy keys nothing)
        inventory_words(&d.held, out);
        out.extend([d.status as u64, word(d.progress), word(d.bonus)]);
        if let Some(e) = &d.energy {
            out.push(word(e.buffer));
        }
        end(out.len());
    }
    // InserterScheduling.key: the list from its front with who of it is pending, the open walk's rest, each channel's
    // waiters, the leaving members, the open update
    let s = &world.sched;
    let order = s.active_order();
    out.push(order.len() as u64);
    out.extend(order.iter().flat_map(|&m| [m as u64, s.is_pending(m) as u64]));
    match s.remaining_updates() {
        None => out.push(0),
        Some(rest) => {
            out.extend([1, rest.len() as u64]);
            out.extend(rest.iter().map(|&m| m as u64));
        }
    }
    for (c, channel) in s.channels.iter().enumerate() {
        if channel.size > 0 {
            let waiters = s.waiters(c);
            out.extend([c as u64 + 1, waiters.len() as u64]);
            out.extend(waiters.iter().map(|&m| m as u64));
        }
    }
    out.push(0);
    out.extend(s.members.iter().enumerate().filter(|(_, m)| m.leaving).map(|(k, _)| k as u64 + 1));
    out.push(0);
    match s.updating {
        None => out.push(0),
        Some(m) => out.extend([1, m as u64, (world.inserters[s.members[m].inserter].items_picked_up > s.updating_pickups_before) as u64]),
    }
    end(out.len());
    if include_controls {
        // stateKeyWithLanes: the lanes the copies share, after the context's key (none in the fill's key)
        world.belts.lanes_key_into(tick, out);
        // controlsKeyOf: what each control keeps between asks (a latch's bit; a clock, always and never keep nothing)
        for ins in &world.inserters {
            match &ins.control.kind {
                ControlKind::Latch { latched, .. } => out.push(*latched as u64),
                // a planner's tree: its latches' bits and its budgets' keys (planning.rs `key_words`)
                ControlKind::Planned(nodes) => crate::planning::key_words(nodes, 0, tick, ins.items_picked_up, &word, out),
                _ => {}
            }
        }
        // then the drills' (installed after the inserters): a planner's tree (`forDrill`) keeps its latch's bit; a drill
        // has no budget, so no picked count is read
        for d in &world.drills {
            if let ControlKind::Planned(nodes) = &d.control.kind {
                crate::planning::key_words(nodes, 0, tick, 0.0, &word, out);
            }
        }
    }
    Ok(())
}

/// The individual belt keys used in a capped fill's diagnostic and the cold-start phase replay.
/// The same flat-key writer takes each belt's inventory, lanes, local drops and pickup stocks.
pub(crate) fn belt_keys(world: &World) -> Result<Vec<Vec<u64>>, String> {
    let all = &world.belts;
    let first_output = all.traffics.iter().position(|t| t.output_drop.is_some());
    let mut keys = Vec::with_capacity(all.belts.len());
    for (bi, belt) in all.belts.iter().enumerate() {
        let mut traffic: Vec<usize> = belt.lanes.iter().map(|&lane| all.lanes[lane].shared).collect();
        let mut pickups = Vec::new();
        for arm in &world.inserters {
            if let Pickup::Belt { belt, stocks, .. } = &arm.pickup {
                if bi == *belt { pickups.extend(stocks.iter().copied()); }
            }
            if let Drop::Belt { belt, traffics, .. } = &arm.drop {
                if bi == *belt { traffic.extend(traffics.iter().copied()); }
            }
        }
        traffic.sort_unstable();
        traffic.dedup();
        pickups.sort_unstable();
        pickups.dedup();
        let mut belt_parts = crate::belts::Belts {
            belts: vec![belt.clone()],
            lanes: belt.lanes.iter().map(|&i| all.lanes[i].clone()).collect(),
            traffics: traffic.into_iter().filter(|&i| all.traffics[i].output_drop.is_none() || Some(i) == first_output)
                .map(|i| all.traffics[i].clone()).collect(),
            stocks: pickups.iter().map(|&i| all.stocks[i].clone()).collect(),
            shared_lanes: all.shared_lanes.clone(),
            output_belt: all.output_belt.clone(),
            ..Default::default()
        };
        let mut words = vec![];
        belt_parts.key_into(world.tick, &mut words)?;
        keys.push(words);
    }
    Ok(keys)
}

/// The labelled values Brent last compared, in the same order as the fill report.
pub(crate) fn fill_components(world: &mut World) -> Result<Vec<Vec<u64>>, String> {
    let mut words = vec![];
    let mut ends = vec![];
    key_segments(world, true, false, &mut words, |end| ends.push(end))?;
    let mut keys = belt_keys(world)?;
    keys.extend(ends.windows(2).map(|span| words[span[0]..span[1]].to_vec()));
    Ok(keys)
}
