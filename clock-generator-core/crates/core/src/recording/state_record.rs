//! The per-tick state record, slot for slot as a comparison with the TypeScript lays it out: every
//! slot a double (integers, booleans and codes converted exactly), -1 for an absent record or a null.
#![forbid(unsafe_code)]

use crate::belts::Stock;
use crate::world::*;

pub const MAGIC: &[u8; 8] = b"RSIMREC1";
pub const HEADER_BYTES: usize = 32;

/// The number of slots of one record of the world
pub fn slots_of(world: &World) -> usize {
    let items = world.items.len();
    let n = world.inserters.len();
    let mut slots = 1;
    slots += world.containers.len() * (items + 2);
    let b = &world.belts;
    slots += b.belts.len() * items * 3 + b.lanes.len() * 4 + b.traffics.len() * (3 + b.traffic_cap);
    slots += b.stock_caps.iter().map(|cap| 3 + 2 * cap).sum::<usize>();
    for (lane, caps) in b.shared_lanes.iter().zip(&b.shared_caps) {
        slots += 7 + 2 * caps.stacks + 2 * lane.feeders.len() + 3 + caps.active + caps.taken_at + caps.put_on_at;
    }
    slots += n * 5;
    for c in &world.containers {
        if let ContainerKind::Slots { slots: cells, .. } = &c.kind {
            slots += 2 * cells.len();
        }
        if let ContainerKind::Weight(w) = &c.kind {
            slots += 2 + 2 * w.slot_cap;
        }
    }
    slots += world.drills.len() * (4 + items);
    if let Some(o) = &world.belts.output_belt {
        slots += 3 + 2 * o.put_cap + 2;
        slots += o.lines.iter().map(|l| 2 + 2 * l.cap).sum::<usize>();
    }
    for m in &world.machines {
        slots += items * 3 + 4 + m.carry.len() + 5 + 5 + if m.burner.is_some() { 4 } else { 0 };
    }
    slots += n * (items + 17);
    slots += 1 + n + 2 + n + n + world.sched.channels.len() * (1 + n) + n + 2;
    slots
}

fn b(x: bool) -> f64 {
    if x {
        1.0
    } else {
        0.0
    }
}

fn inventory(out: &mut Vec<f64>, inv: &Inventory, items: usize) {
    for item in 0..items {
        out.push(inv.record_of(item).unwrap_or(-1.0));
    }
}

/// Appends the record of the world as it stands
pub fn record(world: &World, out: &mut Vec<f64>) {
    let items = world.items.len();
    let n = world.inserters.len();
    let tick = world.tick;
    out.push(tick as f64);
    for c in &world.containers {
        inventory(out, &c.inventory, items);
        out.push(c.withheld.len() as f64);
        out.push(c.refused.len() as f64);
    }
    // belts and lanes: raw fields, nothing advanced
    let belts = &world.belts;
    for belt in &belts.belts {
        inventory(out, &belt.inventory, items);
        out.extend(belt.withheld.iter().map(|&x| b(x)));
        out.extend(belt.refused.iter().map(|&x| b(x)));
    }
    for lane in &belts.lanes {
        let m = &lane.motion;
        out.extend_from_slice(&[b(m.tracked), m.gap, b(m.moving), m.at as f64]);
    }
    let cap = belts.traffic_cap;
    for t in &belts.traffics {
        assert!(t.positions.len() <= cap, "a traffic holds {} stacks, beyond its {cap} slots", t.positions.len());
        out.extend_from_slice(&[t.tick as f64, t.last_spot_units, t.positions.len() as f64]);
        out.extend((0..cap).map(|k| t.positions.get(k).copied().unwrap_or(-1.0)));
    }
    for (s, &cap) in belts.stocks.iter().zip(&belts.stock_caps) {
        let (tick, last_take_tick, mut entries) = match s {
            Stock::Backpressure { stock, tick, last_take_tick, .. } => (*tick as f64, *last_take_tick, stock.clone()),
            Stock::Moving { remaining, last_take_tick, .. } => {
                let mut sorted = remaining.clone();
                sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
                (0.0, *last_take_tick, sorted)
            }
            Stock::Reach { last_take_tick, .. } => (0.0, *last_take_tick, vec![]),
            Stock::Fed { stacks, tick, last_take_tick, .. } => (*tick as f64, *last_take_tick, stacks.clone()),
        };
        assert!(entries.len() <= cap, "a pickup stock beyond its {cap} slots");
        out.extend_from_slice(&[tick, last_take_tick, entries.len() as f64]);
        entries.resize(cap, (-1.0, -1.0));
        for (x, y) in entries {
            out.push(x);
            out.push(y);
        }
    }
    // shared lanes: raw fields, never advanced
    let list = |out: &mut Vec<f64>, values: &[f64], cap: usize| {
        assert!(values.len() <= cap, "a shared lane list of {} beyond its {cap} slots", values.len());
        out.push(values.len() as f64);
        out.extend((0..cap).map(|k| values.get(k).copied().unwrap_or(-1.0)));
    };
    for (lane, caps) in belts.shared_lanes.iter().zip(&belts.shared_caps) {
        out.extend_from_slice(&[lane.tick as f64, b(lane.entry_closed), lane.supply_bank, lane.infinite_end_bank, lane.supplied, lane.drained]);
        assert!(lane.stacks.len() <= caps.stacks, "a shared lane of {} stacks beyond its {} slots", lane.stacks.len(), caps.stacks);
        out.push(lane.stacks.len() as f64);
        for k in 0..caps.stacks {
            let (x, count) = lane.stacks.get(k).copied().unwrap_or((-1.0, -1.0));
            out.push(x);
            out.push(count);
        }
        for f in &lane.feeders {
            out.push(f.hand);
            out.push(f.away);
        }
        let active: Vec<f64> = lane.active.iter().map(|&a| a as f64).collect();
        list(out, &active, caps.active);
        list(out, &lane.taken_at, caps.taken_at);
        list(out, &lane.put_on_at, caps.put_on_at);
    }
    // slot storages' slots, drills, the output belt run: raw, never advanced
    for c in &world.containers {
        if let ContainerKind::Slots { slots, .. } = &c.kind {
            for s in slots {
                out.push(s.item.map(|i| i as f64).unwrap_or(-1.0));
                out.push(f64::from(s.count));
            }
        }
        // a rocket silo's rocket inventory: its slot count, the weight held, then its slots up to the bound
        if let ContainerKind::Weight(w) = &c.kind {
            assert!(w.slots.len() <= w.slot_cap, "a rocket inventory of {} slots beyond its {} record slots", w.slots.len(), w.slot_cap);
            out.extend_from_slice(&[w.slots.len() as f64, w.used]);
            for k in 0..w.slot_cap {
                let s = w.slots.get(k);
                out.push(s.and_then(|s| s.item).map(|i| i as f64).unwrap_or(-1.0));
                out.push(s.map_or(-1.0, |s| f64::from(s.count)));
            }
        }
    }
    for d in &world.drills {
        out.extend_from_slice(&[d.status as f64, d.progress, d.bonus]);
        inventory(out, &d.held, items);
        out.push(d.results_placed);
    }
    if let Some(o) = &world.belts.output_belt {
        assert!(o.put.len() <= o.put_cap, "output belt puts beyond their slots");
        out.extend_from_slice(&[o.done as f64, o.next_id as f64, o.put.len() as f64]);
        for k in 0..o.put_cap {
            let (line, position) = o.put.get(k).map(|&(l, p)| (l as f64, p as f64)).unwrap_or((-1.0, -1.0));
            out.push(line);
            out.push(position);
        }
        // the run's cuts and the model's pending end changes (`run.ends.length`, `model.pending.length`)
        out.extend_from_slice(&[o.ends.cuts.len() as f64, o.ends.pending.len() as f64]);
        for l in &o.lines {
            assert!(l.stacks.len() <= l.cap, "a join line of {} stacks beyond its {} slots", l.stacks.len(), l.cap);
            out.push(l.end.code());
            out.push(l.stacks.len() as f64);
            for k in 0..l.cap {
                let (id, position) = l.stacks.get(k).map(|s| (s.id as f64, s.position as f64)).unwrap_or((-1.0, -1.0));
                out.push(id);
                out.push(position);
            }
        }
    }
    for m in &world.machines {
        inventory(out, &m.inventory, items);
        inventory(out, &m.fuel_inventory, items);
        inventory(out, &m.self_inventory, items);
        out.push(f64::from(m.status as u8));
        out.push(m.seconds);
        out.push(m.pending_output);
        out.push(m.bonus_progress);
        out.extend_from_slice(&m.carry);
        out.push(b(m.output_blocked_after_last_tick));
        out.push(b(m.finished_craft_in_last_tick));
        out.push(b(m.started_craft_in_last_tick));
        out.push(b(m.window_opening_take_decider.is_some()));
        out.push(m.window_opening_take_decider.unwrap_or(0.0));
        out.push(m.craft_count as f64);
        out.push(m.crafts_started as f64);
        out.push(m.total_crafted);
        out.push(m.products_finished as f64);
        out.push(m.results_placed);
        if let Some(burner) = &m.burner {
            out.extend_from_slice(&[burner.energy_remaining_mj, burner.energy_buffer_mj, burner.fuel_taken, burner.fuel_put_in]);
        }
    }
    for ins in &world.inserters {
        inventory(out, &ins.inventory, items);
        out.push(f64::from(ins.phase as u8));
        out.push(f64::from(ins.status as u8));
        out.push(b(ins.saw_sink_blocked));
        out.push(b(ins.window_opens));
        out.push(b(ins.swing_entered_tick.is_some()));
        out.push(ins.swing_entered_tick.map(|e| (e - tick) as f64).unwrap_or(0.0));
        out.push(ins.swing_from.map(|phase| f64::from(phase as u8)).unwrap_or(-1.0));
        out.push(ins.drop_ticks as f64);
        out.push(ins.pickup_ticks as f64);
        out.push(ins.ticks_in_pickup as f64);
        out.push(b(ins.window_opened));
        out.push(b(ins.waits_for_sink));
        out.push(ins.held.map(|h| h.0 as f64).unwrap_or(-1.0));
        out.push(ins.held.map(|h| h.1).unwrap_or(-1.0));
        out.push(b(ins.enabled));
        out.push(b(ins.belt_grab_decided));
        out.push(b(ins.after_swap));
        match &ins.arm {
            None => out.extend_from_slice(&[-1.0, 0.0, 0.0]),
            Some(arm) => out.extend_from_slice(&[if arm.radius.is_some() { 1.0 } else { 0.0 }, arm.radius.unwrap_or(0.0), arm.last_move_tick]),
        }
        out.push(ins.items_picked_up);
        out.push(ins.items_dropped);
    }
    let s = &world.sched;
    let inserter_of = |member: usize| s.members[member].inserter as f64;
    let list = |out: &mut Vec<f64>, members: &[usize]| {
        for k in 0..n {
            out.push(if k < members.len() { inserter_of(members[k]) } else { -1.0 });
        }
    };
    let active = s.active_order();
    out.push(active.len() as f64);
    list(out, &active);
    let remaining = s.remaining_updates();
    out.push(b(remaining.is_some()));
    out.push(remaining.map(|r| r.len()).unwrap_or(0) as f64);
    list(out, remaining.unwrap_or(&[]));
    for i in 0..n {
        out.push(b(s.is_pending(s.member_of[i])));
    }
    for channel in 0..s.channels.len() {
        let waiters = s.waiters(channel);
        out.push(waiters.len() as f64);
        list(out, &waiters);
    }
    for i in 0..n {
        out.push(b(s.members[s.member_of[i]].leaving));
    }
    match s.updating {
        None => {
            out.push(-1.0);
            out.push(0.0);
        }
        Some(member) => {
            out.push(inserter_of(member));
            let picked = world.inserters[s.members[member].inserter].items_picked_up > s.updating_pickups_before;
            out.push(b(picked));
        }
    }
}

/// The header of a record file: magic, slots per record, records, reserved
pub fn header(slots: usize, records: usize) -> Vec<u8> {
    let mut h = Vec::with_capacity(HEADER_BYTES);
    h.extend_from_slice(MAGIC);
    h.extend_from_slice(&(slots as u64).to_le_bytes());
    h.extend_from_slice(&(records as u64).to_le_bytes());
    h.extend_from_slice(&0u64.to_le_bytes());
    h
}

/// Runs `ticks` ticks of a world, appending its record before the first tick and after each one when `recording`
pub fn run(world: &mut World, ticks: u64, recording: Option<&mut Vec<f64>>) -> Result<(), String> {
    match recording {
        Some(out) => {
            record(world, out);
            for _ in 0..ticks {
                crate::step(world)?;
                record(world, out);
            }
        }
        None => {
            for _ in 0..ticks {
                crate::step(world)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_record_keeps_every_stack_in_a_long_bounded_queue() {
        use crate::build::{build_of, world_of};
        use crate::config::{FactorioGameData, RadiusTable, config_of_value};
        use serde_json::json;

        let data: FactorioGameData = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json"
        ))).unwrap();
        let config = config_of_value(json!({
            "setpoint": {"item": "iron-plate", "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [{"ingredient": "iron-plate", "stack_size": 4}]}],
            "chests": [
                {"id": 1, "type": "buffer-chest", "storage_size": 48, "item_filter": "iron-plate", "prototype": "steel-chest"},
                {"id": 2, "type": "buffer-chest", "storage_size": 48, "item_filter": "iron-plate", "prototype": "steel-chest"}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "chest", "id": 1},
                    "sink": {"type": "belt", "id": 1, "drop": {"lane": 1, "position": -1}},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16},
                {"id": 2, "source": {"type": "chest", "id": 2},
                    "sink": {"type": "belt", "id": 1, "drop": {"lane": 1, "position": 7.3, "front_end_position": 8}},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16}
            ]
        })).unwrap();
        let (mut world, _) = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap();
        world.containers[0].inventory.set(0, 4800.0);
        let mut plain = world.clone();
        let ticks = 450;
        let mut queues = vec![vec![]];
        for _ in 0..ticks {
            run(&mut plain, 1, None).unwrap();
            queues.push(plain.belts.traffics[0].positions.clone());
        }
        let max_queue = queues.iter().map(Vec::len).max().unwrap();
        let width = slots_of(&world);
        assert!(max_queue > 32);
        eprintln!("maximum queue: {max_queue}, record width: {width}");

        let mut output = Vec::new();
        run(&mut world, ticks, Some(&mut output)).unwrap();
        assert_eq!(output.len(), (ticks as usize + 1) * width);
        // Tick, two one-item chests, one one-item belt and one lane precede the traffic.
        let traffic_col = 1 + 2 * 3 + 3 + 4;
        for (tick, (row, queue)) in output.chunks_exact(width).zip(&queues).enumerate() {
            assert_eq!(row[0], tick as f64);
            assert_eq!(row[traffic_col + 2], queue.len() as f64);
            assert_eq!(&row[traffic_col + 3..traffic_col + 3 + queue.len()], queue);
        }
        assert_eq!(world.belts.traffics[0].positions, plain.belts.traffics[0].positions);
        // The sink is full and the feeder has no room to put down the next stack.
        assert_eq!(world.belts.traffics[0].positions.len(), max_queue);
        let mut final_plain = Vec::new();
        record(&plain, &mut final_plain);
        assert!(output[output.len() - width..].iter().zip(final_plain).all(|(recorded, plain)| recorded.to_bits() == plain.to_bits()));
    }

    #[test]
    fn raw_record_keeps_machine_status_hand_phase_status_and_nullable_swing_origin() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        assert_eq!(world.belts.traffic_cap, 32);
        let mut before = Vec::new();
        record(&world, &mut before);
        world.machines[0].status = MachineStatus::NoFuel;
        let hand = &mut world.inserters[0];
        hand.phase = InserterPhase::Swing;
        hand.status = InserterPhase::Pickup;
        hand.swing_from = Some(InserterPhase::Idle);
        let mut after = Vec::new();
        record(&world, &mut after);
        assert_eq!(before.len(), after.len());
        let changed: Vec<_> = before.iter().zip(after).enumerate()
            .filter_map(|(i, (&old, new))| (old.to_bits() != new.to_bits()).then_some((i, old, new)))
            .collect();
        let values: Vec<_> = changed.iter().map(|&(_, old, new)| (old, new)).collect();
        assert_eq!(values, [(1.0, 3.0), (0.0, 2.0), (0.0, 1.0), (-1.0, 0.0)]);
        assert_eq!(changed[2].0, changed[1].0 + 1);
        assert_eq!(changed[3].0, changed[1].0 + 6);
    }
}
