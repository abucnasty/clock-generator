//! The part entry: a request of the kind "part" (`{"kind": "part", "config": <config text or null>, "options": "{}",
//! "steps": [...]}`) builds the world of its config as a run builds it (`parse_config`, `build_of`, `world_of`, every
//! inserter always enabled) and applies its steps, in order, to one part at a time: a machine's ingress, an inserter's
//! hand and drop port, a lane traffic seeded from a recording. It makes no tick of the world (`run_tick` is not called)
//! and has no rule of its own: each step is a function the run calls.
//!
//! Steps (an object of one key each) and their answers:
//! - `insert {machine, item, quantity}`: `Machine::insert_at` at the item's slot (Ingress.insert); null
//! - `blocked {machine, item}`: `Machine::blocked_at` at the item's slot (Ingress.blocked); a boolean
//! - `input {machine, item}`: what the machine holds of the item (the fuel slot for a fuel it does not craft with); a number
//! - `hold {inserter, item, quantity}`: the hand set to hold it; null
//! - `drop {inserter, tick}`: the inserter's drop port once at the tick (`drop_drop`); the quantity left in the hand
//! - `drop_room {inserter}`: whether its belt drop can place a stack at the world's tick, or null for another sink
//! - `drop_lanes {inserter}`: the stacks on each traffic a belt drop lands on, in its lanes' order; a list of counts
//! - `traffic {speed, tick, positions}`: a lane traffic (LaneTraffic) of that speed (1/256 tile a tick) holding those
//!   positions at the tick; its number
//! - `try_place {traffic, tick, spot_ticks}`: `Traffic::try_place`; the landing in 1/256 tile, or null where no room
//!
//! Lone parts, no config needed:
//! - `stock {speed, length, stack_size, head_offset}`: a lane under backpressure (`Stock::Backpressure`, as build/world.rs
//!   builds one, the head at its offset); its number. `take {stock, tick, capacity}`: `Stock::take`; the quantity.
//!   `snapshot {stock, tick}`: its stacks before its length after `Stock::peek`; a list of [position, count]
//! - `motion {speed}`: a tracked belt line (`Motion`); its number. `taken {motion, tick, stacks}`: `Motion::taken`; null.
//!   `moving {motion, tick}`: `Motion::moving_at`; a boolean
//! - `scheduler {members, active}`: the update list (`Scheduling::new`, no channels) of named members, `active` from its
//!   front; null. `begin`, `end`: `begin_updates`, `end_updates`; null. `next_update`: `next_update_node`; a name or
//!   null. `activate {member}`, `deactivate {member}`: `activate_node`, `deactivate_node`; whether it changed the list.
//!   `active {member}`: whether it is in the list
//!
//! An inserter's pickup in the build:
//! - `pickup {inserter, tick}`: `pickup_pickup` once at the tick (the pickup port of its belt, container or machine);
//!   its hand `{item, quantity}`; `hand {inserter}`: the hand alone, with the items it
//!   has picked up and dropped, `{item, quantity, picked, dropped}`
//! - `pickup_stock {inserter, lane, tick}`: its stock on the belt's lane (0 first) after `Stock::peek`: `{kind, length,
//!   peek, stacks}` with the stacks of a backpressure stock (as `snapshot`) or of a moving one (BeltPickupLane.snapshot:
//!   `Stock::moving_snapshot`), and a moving one's taken counts (`taken`)
//! - `seed_stock {inserter, lane, head_offset}`: the lane's stock set to a backpressure stock of the built one's
//!   length, speed and stack, its head at the offset (a recording's full stock); null
//! - `seed_phase {inserter, lane, phase}`: the place of the lane's moving stock written as it was recorded (phase x 8,
//!   whatever the lane's own start); null
//! - `seed_moving {inserter, lane, phase, stack_size}`: the lane's moving stock made anew (seedPickups' new
//!   BeltPickupLane) of the built one's speed and length, the stack size and the phase given (phase x 8), nothing taken;
//!   null
//!
//! A machine and a drill, a tick at a time, with the writes a recording's probe made between ticks:
//! - `machine_tick {machine}`: `Machine::run_tick` (a machine with no result target); null
//! - `machine {machine}`: `{status, progress, buffer, remaining, fuel, finished, output}` (the bar as seconds over the
//!   recipe's, the burner's energy in MJ, the fuel slot's items, the products finished, the main product held)
//! - `set {machine, item, quantity}`, `add {machine, item, quantity}`: what the machine holds of the item written (the
//!   fuel slot for a fuel it does not craft with); null. `energy {machine, remaining}`: the burning item's energy (MJ); null.
//!   `progress {machine, progress, bonus}`: the craft bar (a share of the recipe's time) and the bonus bar written; null.
//!   `output_insert {machine, item, quantity}`: MachineOutputPort.insert, into what the machine holds, a live insert
//!   telling the subscribers of its output (`Machine::notify_outputs`); null. `output_take {machine, item, quantity}`: a
//!   hand's take out of the output (`Machine::take_output`); null
//! - `drill_tick {drill, tick, enabled}`: the drill's control set to always or never, then `World::run_drill` at the
//!   tick; `{progress, held, status, buffer}` (DrillStatusCode; a burner drill's buffer in MJ, null for an electric one).
//!   `drill {drill}`: the same of the drill as it stands. `drill_states {drill}`: the game states its tracker recorded,
//!   `{ticks, states}`
//! - `container_add`, `container_take {container, item, quantity}`: `Container::insert`, `Container::take`; null.
//!   `container_set {container, item, quantity}`: a buffer or infinity chest's inventory written; null.
//!   `container {container, item}`: `current_quantity`; a number. `slots {container}`: a car's, tank's or cargo
//!   wagon's slots in order, `[item or null, count]` each
//!   `own_slots {container, slot?, item?, count?}`: a car's or tank's fuel slots, then its ammunition slots, in the same
//!   form; empty where nothing that is brought fits one. With `slot` (from 1), `item` and `count` it sets that slot first
//!
//! Whole ticks of the build:
//! - `inserter_state {inserter}`: the game status including the current scheduler listing.
//! - `container_capacity {container}`: the storage capacity of a single-item buffer.
//! - `tick`: `World::run_tick`; the tick it stands at
//! - `control {inserter, enabled, looks_ahead, game_clock}`: the inserter's control written as always or never with
//!   those flags (a stream of enables the recording gave); null
//! - `update {inserter}`: one inserter's own tick at the tick that stands, outside the update list (`phase_rule`,
//!   `phase_step`, `inserter_end_of_tick`); its hand `{item, quantity, picked, dropped}`
//! - `probe_tick {tick, machines?, drills?}`: one consecutive tick in the recorded probes’ machines/inserters/drills order.
//!   `drill_hold {drill, quantity}`: the observed ore that the drill holds before that probe.
//! - `drop_traffic {inserter, tick}`: the positions of the traffic its belt drop lands on (the first), brought up to the
//!   tick; a list. `seed_drop {inserter, tick, positions, spot_ticks}`: that traffic set to hold those positions; null
//!
//! Recorders, kept only where a step asks for them by name (a request that asks none keeps none):
//! - `watch_arm {}`: the pickup arms' waits for their travel kept from here on (`Belts::arm_waits`); null.
//!   `arm_waits {inserter}`: the ticks the inserter's arm waited, in order; a list
//! - `watch_drops {}`: the stacks the inserters put down on belts kept from here on (`Belts::drop_log`); null.
//!   `drops {inserter}`: the inserter's stacks, each [tick, lane from 1, landing in 1/256 tile along the lane's own
//!   traffic or null on an output belt run, count], in order; a list
//! - `observe {}`: the update list observed from here on (`Scheduling::events`, the TypeScript's `observing`); null.
//!   `events {}`: the events told since the last `events`, each `[kind, inserter, cause]` (world/scheduling.rs `EVENT_NAMES`,
//!   `CAUSE_NAMES`); a list
//!
//! The answer: `{"ok": true, "kind": "part", "build": {"machines": [{id, inputs: [{item, limit}], fuel_limit}],
//! "inserters": [{id, swing_ticks, hands: [{item, hand}], belt_pickup: {lengths, radius} or null, plan_drop_ticks: the
//! ticks the plan's build gives its drop, or null}], "world_order": [the
//! inserters' ids in the World's order]}, "answers": [one a step]}`; a step that cannot be applied refuses the request.
//! The options: none (`{}`), or `{"competing_takers_order": ...}`, the build made with the takers of one machine in that
//! order as a run makes it (`config::world_of_in`). With `configured_controls: true` the world starts on its configured clocks.

use serde_json::{json, Map, Value};

use crate::belts::{Motion, Stock, Traffic};
use crate::config::{self, Labels, RadiusTable};
use crate::serialization::OrderedJsonValue;
use crate::scheduling::{Member, Scheduling};
use crate::world::{self, Control, ContainerKind, Drop, Env, Pickup, World};

/// What the steps act on: the world of the config (none for a config of null) and the lone parts made by steps
struct Parts {
    built: Option<(World, Labels)>,
    timeline: Option<crate::timeline::Timeline>,
    listed: Vec<usize>,
    traffics: Vec<Traffic>,
    stocks: Vec<Stock>,
    motions: Vec<Motion>,
    scheduler: Option<(Scheduling, Vec<String>)>,
}

fn flag(args: &OrderedJsonValue, name: &str) -> Result<bool, String> {
    arg(args, name)?.scalar().as_bool().ok_or_else(|| format!("part: {name} is not a boolean: {args}"))
}

fn index(args: &OrderedJsonValue, name: &str) -> Result<usize, String> {
    let k = number(args, name)?;
    if k.fract() != 0.0 || k < 0.0 {
        return Err(format!("part: {name} is not an index: {args}"));
    }
    Ok(k as usize)
}

/// A backpressure stock's stacks before its length (BackpressurePickupLane.snapshot), after `peek` brought it to the tick
fn stacks_of(stock: &mut Stock, at: i64) -> Result<Value, String> {
    if let Stock::Backpressure { tick, .. } = stock {
        if at < *tick {
            return Err(format!("part: tick {at} behind the stock's tick {tick}"));
        }
    }
    if matches!(stock, Stock::Reach { .. }) {
        return Err("part: a reach of a shared lane is no lone stock".into());
    }
    if matches!(stock, Stock::Fed { .. }) {
        return Err("part: a fed lane is read with `line`".into());
    }
    let peek = stock.peek(at).map_or(Value::Null, |(p, c)| json!([p, c]));
    // a moving stock's stacks as BeltPickupLane.snapshot lists them (it forgets the passed ones, as `peek` did)
    let moving = matches!(stock, Stock::Moving { .. }).then(|| stock.moving_snapshot(at));
    Ok(match stock {
        Stock::Backpressure { stock, length, .. } => {
            json!({"kind": "backpressure", "length": length, "peek": peek, "stacks": stock.iter().filter(|s| s.0 < *length).map(|s| json!([s.0, s.1])).collect::<Vec<_>>()})
        }
        Stock::Moving { remaining, length, .. } => {
            let stacks: Vec<Value> = moving.unwrap_or_default().into_iter().map(|(p, c)| json!([p, c])).collect();
            json!({"kind": "moving", "length": length, "peek": peek, "stacks": stacks, "taken": remaining.iter().map(|e| json!([e.0, e.1])).collect::<Vec<_>>()})
        }
        Stock::Reach { .. } | Stock::Fed { .. } => unreachable!(),
    })
}

/// The isolated inserter update in a probe, without the production dispatch list.
fn update_part_inserter(world: &mut World, k: usize) -> Result<(), String> {
    let World { inserters, machines, containers, belts, sched, tick, .. } = world;
    let now = *tick;
    let ins = &mut inserters[k];
    let mut env = Env { casting: None, machines, containers, belts, sched, rule_read: None, tick: now };
    world::phase_rule(ins, &mut env);
    world::phase_step(ins, &mut env)?;
    world::inserter_end_of_tick(ins, now);
    world.machines_changed();
    Ok(())
}

fn hand_of(world: &World, k: usize) -> Value {
    let ins = &world.inserters[k];
    json!({"item": ins.held.map(|h| world.items[h.0].clone()), "quantity": ins.held.map_or(0.0, |h| h.1)})
}

fn arg<'a>(args: &'a OrderedJsonValue, name: &str) -> Result<&'a OrderedJsonValue, String> {
    args.get(name).ok_or_else(|| format!("part: a step without {name}: {args}"))
}

fn text<'a>(args: &'a OrderedJsonValue, name: &str) -> Result<&'a str, String> {
    arg(args, name)?.scalar().as_str().ok_or_else(|| format!("part: {name} is not a text: {args}"))
}

fn number(args: &OrderedJsonValue, name: &str) -> Result<f64, String> {
    arg(args, name)?.scalar().as_f64().filter(|x| x.is_finite()).ok_or_else(|| format!("part: {name} is not a number: {args}"))
}

fn tick(args: &OrderedJsonValue, name: &str) -> Result<i64, String> {
    let t = number(args, name)?;
    if t.fract() != 0.0 || t.abs() > 9.0e15 {
        return Err(format!("part: {name} is not a whole tick: {args}"));
    }
    Ok(t as i64)
}

impl Parts {
    fn built(&mut self) -> Result<&mut (World, Labels), String> {
        self.built.as_mut().ok_or_else(|| "part: a step of the build with no config".to_string())
    }

    fn item(world: &World, value: &OrderedJsonValue) -> Result<usize, String> {
        let item: crate::ItemRef = value.decode().map_err(|error| format!("part: item: {error}"))?;
        world.items.iter().position(|i| i == &item).ok_or_else(|| {
            format!("part: no {} in the build", crate::export::item_label_in_error(&Value::Null, &item))
        })
    }

    fn machine(labels: &Labels, id: &str) -> Result<usize, String> {
        labels.machines.iter().position(|m| m == id).ok_or_else(|| format!("part: no {id} in the build"))
    }

    fn inserter(labels: &Labels, id: &str) -> Result<usize, String> {
        labels.inserters.iter().position(|(i, _)| i == id).ok_or_else(|| format!("part: no {id} in the build"))
    }

    fn traffic(&mut self, args: &OrderedJsonValue) -> Result<&mut Traffic, String> {
        let k = number(args, "traffic")?;
        let len = self.traffics.len();
        self.traffics.get_mut(k as usize).filter(|_| k.fract() == 0.0 && k >= 0.0).ok_or_else(|| format!("part: no traffic {k} of {len}"))
    }

    fn step(&mut self, step: &OrderedJsonValue) -> Result<Value, String> {
        let Some([(kind, args)]) = step.object().map(|o| o.0.as_slice()) else {
            return Err(format!("part: a step is an object of one key: {step}"));
        };
        match kind.as_str() {
            "prepare" => {
                let (world, labels) = self.built()?;
                Ok(json!(crate::run::prepare(world, labels)?))
            }
            "fill" => {
                let (world, labels) = self.built()?;
                let ids = arg(args, "held")?.array().ok_or("part: fill held must be an array")?;
                let mut held = vec![false; labels.inserters.len() + labels.drills.len()];
                for id in ids {
                    let name = id.scalar().as_str().ok_or("part: fill held id must be text")?;
                    let index = labels.inserters.iter().map(|(id, _)| id).chain(&labels.drills).position(|id| id == name)
                        .ok_or_else(|| format!("part: fill has no inserter or drill {name}"))?;
                    held[index] = true;
                }
                let made = crate::run::fill(world, labels, &held, 1)?;
                let mut result = json!({"report": crate::contracts::response::fill_value(&made), "tick": world.tick});
                if let Some(orbit) = args.get("orbit") {
                    if !orbit.scalar().is_boolean() { return Err("part: fill orbit must be boolean".into()); }
                    if orbit.scalar() == true {
                        let crate::run::BackpressureFill::Repeat { period, .. } = made else { return Err("part: a capped fill has no orbit".into()) };
                        let mut initial = Default::default();
                        crate::keys::key_into(world, true, &mut initial)?;
                        let mut distinct = std::collections::HashSet::new();
                        let mut key = initial.clone();
                        for _ in 0..period {
                            distinct.insert(key.clone());
                            world.run_tick()?;
                            crate::keys::key_into(world, true, &mut key)?;
                        }
                        result["orbit"] = json!({"distinct":distinct.len(), "returned":key == initial});
                    }
                }
                Ok(result)
            }
            "belt_phase" => {
                let (world, _) = self.built()?;
                let keys = crate::keys::belt_keys(world)?.into_iter().map(|words|
                    words.into_iter().map(|word| format!("{word:x}")).collect::<Vec<_>>()).collect::<Vec<_>>();
                Ok(json!({"period":crate::run::lane_phase_ticks(world), "belts":keys}))
            }
            "machine_outputs" => {
                let (world, labels) = self.built()?;
                let m = &world.machines[Self::machine(labels, text(args, "machine")?)?];
                Ok(json!(m.results.iter().map(|&(item, _)| m.inventory.get(item)).collect::<Vec<_>>()))
            }
            "insert" | "blocked" | "input" => {
                let (world, labels) = self.built()?;
                let m = Self::machine(labels, text(args, "machine")?)?;
                let item = Self::item(world, arg(args, "item")?)?;
                let machine = &mut world.machines[m];
                let slot = machine.slot_of(item);
                match kind.as_str() {
                    "insert" => {
                        let quantity = number(args, "quantity")?;
                        machine.insert_at(slot, item, quantity, &mut world.sched);
                        Ok(Value::Null)
                    }
                    "blocked" => Ok(json!(machine.blocked_at(slot))),
                    _ => {
                        let fuel_only = machine.burner.as_ref().is_some_and(|b| b.fuel_item == item) && !machine.inputs.iter().any(|i| i.item == item);
                        let held = if fuel_only {
                            machine.fuel_inventory.get(item)
                        } else {
                            match machine.ingredient_inventory(item) {
                                world::InvKind::Inventory => machine.inventory.get(item),
                                world::InvKind::SelfIngredients => machine.self_inventory.get(item),
                            }
                        };
                        Ok(json!(held))
                    }
                }
            }
            "hold" => {
                let (world, labels) = self.built()?;
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                let item = Self::item(world, arg(args, "item")?)?;
                let quantity = number(args, "quantity")?;
                let ins = &mut world.inserters[k];
                ins.held = if quantity > 0.0 { Some((item, quantity)) } else { None };
                ins.inventory.set(item, quantity);
                world.sched.alarm(world.sched.member_of[k]);
                Ok(Value::Null)
            }
            "drop" => {
                let (world, labels) = self.built()?;
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                let at = tick(args, "tick")?;
                let World { inserters, machines, containers, belts, sched, .. } = world;
                let ins = &mut inserters[k];
                if ins.held.is_none() {
                    return Err(format!("part: {} drops with an empty hand", labels.inserters[k].0));
                }
                if let Drop::Belt { traffics, .. } = &ins.drop {
                    if traffics.iter().any(|&t| belts.traffics[t].tick > at) {
                        return Err(format!("part: a drop at tick {at} behind its lane's tick"));
                    }
                }
                let mut env = Env { casting: None, machines, containers, belts, sched, rule_read: None, tick: at };
                world::drop_drop(ins, &mut env)?;
                Ok(json!(ins.held.map_or(0.0, |h| h.1)))
            }
            "drop_lanes" => {
                let (world, labels) = self.built()?;
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                match &world.inserters[k].drop {
                    Drop::Belt { traffics, .. } => Ok(json!(traffics.iter().map(|&t| world.belts.traffics[t].positions.len()).collect::<Vec<_>>())),
                    _ => Err(format!("part: {} does not drop on a belt", labels.inserters[k].0)),
                }
            }
            "traffic" => {
                let speed = number(args, "speed")?;
                if speed <= 0.0 {
                    return Err(format!("part: a traffic of speed {speed}"));
                }
                let positions = arg(args, "positions")?
                    .array()
                    .ok_or("part: positions is not a list")?
                    .iter()
                    .map(|p| p.scalar().as_f64().filter(|x| x.is_finite()).ok_or_else(|| format!("part: a position {p}")))
                    .collect::<Result<Vec<f64>, String>>()?;
                self.traffics.push(Traffic { positions, tick: tick(args, "tick")?, ..Traffic::new(speed) });
                Ok(json!(self.traffics.len() - 1))
            }
            "try_place" => {
                let at = tick(args, "tick")?;
                let spot_ticks = number(args, "spot_ticks")?;
                let traffic = self.traffic(args)?;
                if at < traffic.tick {
                    return Err(format!("part: tick {at} behind the traffic's tick {}", traffic.tick));
                }
                Ok(if traffic.try_place(at, spot_ticks) { json!(traffic.positions.last().copied()) } else { Value::Null })
            }
            "stock" | "take" | "snapshot" | "motion" | "taken" | "moving" => self.lone_belt_step(kind, args),
            "scheduler" | "begin" | "end" | "next_update" | "activate" | "deactivate" | "active" => self.scheduler_step(kind, args),
            "hand" => {
                let (world, labels) = self.built()?;
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                let mut hand = hand_of(world, k);
                if args.member("phase").as_bool() == Some(true) {
                    hand["phase"] = json!(world.inserters[k].status as u8);
                }
                hand["picked"] = json!(world.inserters[k].items_picked_up);
                hand["dropped"] = json!(world.inserters[k].items_dropped);
                if args.member("swing").as_bool() == Some(true) {
                    // the tick the hand entered its swing to the sink, null in any other state
                    let ins = &world.inserters[k];
                    hand["swing_entered"] = json!(ins.swing_entered_tick.filter(|_| ins.swing_from == Some(world::InserterPhase::Pickup)));
                }
                Ok(hand)
            }
            "pickup" | "pickup_stock" | "take_moving_stock" | "seed_stock" | "seed_phase" | "seed_moving" | "seed_fed" | "feed" | "line" => self.pickup_step(kind, args),
            "machine_tick" | "machine" | "set" | "add" | "remove" | "energy" | "progress" | "output_insert" | "output_take" => self.machine_step(kind, args),
            "drill_tick" | "drill" | "drill_hold" | "drill_states" | "container_add" | "container_take" | "container_set" | "container" | "container_total" | "container_capacity" | "container_room" | "refuse_container" | "own_slots" | "slots" => self.drill_step(kind, args),
            "timeline_start" | "timeline_read" | "swap_to_always" | "probe_tick" | "tick" | "control" | "inserter_state" | "update" | "drop_room" | "drop_traffic" | "seed_drop" => self.world_step(kind, args),
            "watch_arm" | "arm_waits" | "watch_drops" | "drops" | "observe" | "events" => self.watch_step(kind, args),
            other => Err(format!("part: {other} is not a step the core takes")),
        }
    }

    fn lone_belt_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        match kind {
            "stock" => {
                let (speed, length, stack_size, head_offset) = (number(args, "speed")?, number(args, "length")?, number(args, "stack_size")?, number(args, "head_offset")?);
                if speed <= 0.0 || length <= 0.0 || stack_size <= 0.0 || !(0.0..64.0).contains(&head_offset) {
                    return Err(format!("part: a stock of {args}"));
                }
                // as build/world.rs builds a dead end's stock: the visible stacks and one upstream, each 64 behind the one before
                let n = (length / 64.0).ceil() as usize + 1;
                let stock = (0..n).map(|i| (head_offset + i as f64 * 64.0, stack_size)).collect();
                self.stocks.push(Stock::Backpressure { stock, speed, length, stack_size, head_offset, tick: 0, last_take_tick: f64::NEG_INFINITY });
                Ok(json!(self.stocks.len() - 1))
            }
            "take" | "snapshot" => {
                let at = tick(args, "tick")?;
                let len = self.stocks.len();
                let stock = self.stocks.get_mut(index(args, "stock")?).ok_or_else(|| format!("part: no stock of {len}: {args}"))?;
                if kind == "snapshot" {
                    return Ok(stacks_of(stock, at)?["stacks"].clone());
                }
                if let Stock::Backpressure { tick, .. } = stock {
                    if at < *tick {
                        return Err(format!("part: tick {at} behind the stock's tick {tick}"));
                    }
                }
                Ok(json!(stock.take(at, number(args, "capacity")?)))
            }
            "motion" => {
                let speed = number(args, "speed")?;
                if speed <= 0.0 {
                    return Err(format!("part: a motion of speed {speed}"));
                }
                self.motions.push(Motion { tracked: true, speed, gap: 0.0, moving: false, at: 0 });
                Ok(json!(self.motions.len() - 1))
            }
            _ => {
                let at = tick(args, "tick")?;
                let len = self.motions.len();
                let motion = self.motions.get_mut(index(args, "motion")?).ok_or_else(|| format!("part: no motion of {len}: {args}"))?;
                if at < motion.at {
                    return Err(format!("part: tick {at} behind the line's tick {}", motion.at));
                }
                if kind == "taken" {
                    motion.taken(at, number(args, "stacks")?);
                    Ok(Value::Null)
                } else {
                    Ok(json!(motion.moving_at(at)))
                }
            }
        }
    }

    fn scheduler_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        if kind == "scheduler" {
            let names = |name: &str| -> Result<Vec<String>, String> {
                arg(args, name)?
                    .array()
                    .ok_or_else(|| format!("part: {name} is not a list"))?
                    .iter()
                    .map(|v| v.scalar().as_str().map(str::to_string).ok_or_else(|| format!("part: a member {v}")))
                    .collect()
            };
            let members = names("members")?;
            let active = names("active")?;
            let mut order = Vec::new();
            for a in &active {
                let m = members.iter().position(|n| n == a).ok_or_else(|| format!("part: {a} is no member"))?;
                if order.contains(&m) {
                    return Err(format!("part: {a} twice in the list"));
                }
                order.push(m);
            }
            let list = (0..members.len()).map(|i| Member::new(i, None, None, false, vec![], vec![], vec![])).collect();
            self.scheduler = Some((Scheduling::new(list, 0, members.len(), &order, 0, false, false), members));
            return Ok(Value::Null);
        }
        let (s, members) = self.scheduler.as_mut().ok_or("part: a step of the update list before `scheduler`")?;
        let open = s.remaining_updates().is_some();
        let member = |args: &OrderedJsonValue| -> Result<usize, String> {
            let name = text(args, "member")?;
            members.iter().position(|n| n == name).ok_or_else(|| format!("part: {name} is no member"))
        };
        match kind {
            "begin" if open => Err("part: the update phase is already open".into()),
            "begin" => {
                s.begin_updates();
                Ok(Value::Null)
            }
            "next_update" | "end" if !open => Err("part: no update phase is open".into()),
            "next_update" => Ok(s.next_update_node().map_or(Value::Null, |m| json!(members[m]))),
            "end" if !s.remaining_updates().is_some_and(|r| r.is_empty()) => Err("part: the update phase is not exhausted".into()),
            "end" => {
                s.end_updates();
                Ok(Value::Null)
            }
            "activate" => {
                let m = member(args)?;
                let was = s.nodes[m].active;
                s.activate_node(m);
                Ok(json!(!was))
            }
            "deactivate" => {
                let m = member(args)?;
                let was = s.nodes[m].active;
                s.deactivate_node(m);
                Ok(json!(was))
            }
            _ => Ok(json!(s.nodes[member(args)?].active)),
        }
    }

    fn pickup_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        let (world, labels) = self.built()?;
        let k = Self::inserter(labels, text(args, "inserter")?)?;
        if kind == "pickup" {
            let at = tick(args, "tick")?;
            let World { inserters, machines, containers, belts, sched, .. } = world;
            let ins = &mut inserters[k];
            if let Pickup::Belt { stocks, .. } = &ins.pickup {
                for &s in stocks {
                    if let Stock::Backpressure { tick, .. } = &belts.stocks[s] {
                        if at < *tick {
                            return Err(format!("part: a pickup at tick {at} behind its stock's tick {tick}"));
                        }
                    }
                }
                if ins.arm.as_ref().is_some_and(|a| (at as f64) < a.last_move_tick) {
                    return Err(format!("part: a pickup at tick {at} behind its arm's tick"));
                }
            }
            let mut env = Env { casting: None, machines, containers, belts, sched, rule_read: None, tick: at };
            world::pickup_pickup(ins, &mut env)?;
            return Ok(hand_of(world, k));
        }
        let lane = index(args, "lane")?;
        let s = match &world.inserters[k].pickup {
            Pickup::Belt { stocks, .. } => *stocks.get(lane).ok_or_else(|| format!("part: no lane {lane} at {}", labels.inserters[k].0))?,
            _ => return Err(format!("part: {} takes from no belt", labels.inserters[k].0)),
        };
        let stock = &mut world.belts.stocks[s];
        match kind {
            "take_moving_stock" => {
                if !matches!(stock, Stock::Moving { .. }) {
                    return Err(format!("part: lane {lane} of {} is no moving stock", labels.inserters[k].0));
                }
                Ok(json!(stock.take(tick(args, "tick")?, number(args, "capacity")?)))
            }
            "pickup_stock" => {
                let at = tick(args, "tick")?;
                let mut result = stacks_of(stock, at)?;
                if args.member("taken_at").as_bool() == Some(true) {
                    result["taken_at"] = Value::Bool(stock.has_taken_at(at));
                }
                Ok(result)
            }
            "seed_fed" => {
                // a fed lane of the built stock's speed and reach, holding the stacks given at the world's tick
                let (speed, length) = match stock {
                    Stock::Backpressure { speed, length, .. } | Stock::Moving { speed, length, .. } | Stock::Fed { speed, length, .. } => (*speed, *length),
                    Stock::Reach { .. } => return Err("part: a reach of a shared lane".into()),
                };
                let at = world.tick;
                *stock = Stock::Fed { stacks: Vec::new(), speed, length, dead_end: flag(args, "dead_end")?, tick: at, seeded_at: at, last_take_tick: f64::NEG_INFINITY };
                let mut given = arg(args, "stacks")?.array().ok_or("part: stacks is not a list")?.iter()
                    .map(|s| {
                        let pair: Vec<f64> = s.array().map(|a| a.iter().filter_map(|x| x.scalar().as_f64()).collect()).unwrap_or_default();
                        if pair.len() == 2 { Ok((pair[0], pair[1])) } else { Err(format!("part: a stack is not [position, count]: {s}")) }
                    }).collect::<Result<Vec<(f64, f64)>, String>>()?;
                given.sort_by(|a, b| a.0.partial_cmp(&b.0).expect("a stack position is NaN"));
                for (position, count) in given {
                    if !stock.feed(position, count).map_err(|e| format!("part: {e}"))? {
                        return Err(format!("part: a seeded stack at {position} closer than a stack's spacing to another"));
                    }
                }
                Ok(Value::Null)
            }
            "feed" => {
                let at = world.tick;
                stock.fed_line(at).map_err(|e| format!("part: {e}"))?;
                Ok(json!(stock.feed(number(args, "position")?, number(args, "count")?).map_err(|e| format!("part: {e}"))?))
            }
            "line" => {
                let at = world.tick;
                Ok(json!(stock.fed_line(at).map_err(|e| format!("part: {e}"))?.into_iter().map(|(p, c)| json!([p, c])).collect::<Vec<_>>()))
            }
            "seed_stock" => {
                let head_offset = number(args, "head_offset")?;
                let (speed, length, stack_size) = match stock {
                    Stock::Backpressure { speed, length, stack_size, .. } | Stock::Moving { speed, length, stack_size, .. } => (*speed, *length, *stack_size),
                    Stock::Reach { .. } | Stock::Fed { .. } => return Err("part: a reach of a shared lane or a fed lane".into()),
                };
                if !(0.0..64.0).contains(&head_offset) {
                    return Err(format!("part: a head offset {head_offset}"));
                }
                let n = (length / 64.0).ceil() as usize + 1;
                let stacks = (0..n).map(|i| (head_offset + i as f64 * 64.0, stack_size)).collect();
                *stock = Stock::Backpressure { stock: stacks, speed, length, stack_size, head_offset, tick: 0, last_take_tick: f64::NEG_INFINITY };
                Ok(Value::Null)
            }
            "seed_moving" => {
                // a new BeltPickupLane of the built stock's speed and length, the stack size and phase given (seedPickups)
                let (phase, stack_size) = (number(args, "phase")?, number(args, "stack_size")?);
                let (speed, length) = match stock {
                    Stock::Moving { speed, length, .. } => (*speed, *length),
                    _ => return Err(format!("part: lane {lane} of {} is no moving stock", labels.inserters[k].0)),
                };
                if stack_size <= 0.0 {
                    return Err(format!("part: a stack size {stack_size}"));
                }
                *stock = Stock::Moving { remaining: Vec::new(), speed, length, stack_size, phase: phase * 8.0, last_take_tick: f64::NEG_INFINITY };
                Ok(Value::Null)
            }
            _ => {
                let phase = number(args, "phase")?;
                match stock {
                    Stock::Moving { phase: p, .. } => {
                        *p = phase * 8.0;
                        Ok(Value::Null)
                    }
                    _ => Err(format!("part: lane {lane} of {} is no moving stock", labels.inserters[k].0)),
                }
            }
        }
    }

    fn machine_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        let (world, labels) = self.built()?;
        let m = Self::machine(labels, text(args, "machine")?)?;
        match kind {
            "machine_tick" => {
                if world.machines[m].target.is_some() {
                    return Err(format!("part: {} places its results: it ticks in its world", labels.machines[m]));
                }
                world.machines[m].run_tick(&mut world.sched);
                Ok(Value::Null)
            }
            "machine" => {
                let a = &world.machines[m];
                let (buffer, remaining, fuel) = match &a.burner {
                    Some(b) => (json!(b.energy_buffer_j / 1e6), json!(b.energy_remaining_j / 1e6), json!(a.fuel_inventory.get(b.fuel_item))),
                    None => (Value::Null, Value::Null, Value::Null),
                };
                let mut read = json!({"status": a.status as u8, "progress": a.seconds / a.recipe_seconds, "buffer": buffer, "remaining": remaining, "fuel": fuel,
                    "finished": a.products_finished, "output": a.output_item.map_or(0.0, |item| a.inventory.get(item))});
                if let Some(items) = args.get("stock") {
                    let mut inventory = Vec::new();
                    let mut ingredients = Vec::new();
                    for value in items.array().ok_or("part: machine stock must be an array")? {
                        let item = Self::item(world, value)?;
                        inventory.push(json!({ "item": world.items[item], "quantity": a.inventory.get(item) }));
                        ingredients.push(json!({ "item": world.items[item], "quantity": a.self_inventory.get(item) }));
                    }
                    read["inventory"] = Value::Array(inventory);
                    read["self_ingredients"] = Value::Array(ingredients);
                    read["blocked"] = json!(a.output_blocked());
                    read["crafts"] = json!(a.craft_count);
                    read["started"] = json!(a.crafts_started);
                    read["total_crafted"] = json!(a.total_crafted);
                }
                Ok(read)
            }
            "energy" => {
                let b = world.machines[m].burner.as_mut().ok_or_else(|| format!("part: {} burns nothing", labels.machines[m]))?;
                b.energy_remaining_j = number(args, "remaining")? * 1e6;
                world.machines_changed();
                Ok(Value::Null)
            }
            "progress" => {
                let (progress, bonus) = (number(args, "progress")?, number(args, "bonus")?);
                if !(0.0..1.0).contains(&progress) || bonus < 0.0 {
                    return Err(format!("part: a bar of {progress} or a bonus of {bonus} for {}", labels.machines[m]));
                }
                let a = &mut world.machines[m];
                a.drop_held_craft();
                a.seconds = progress * a.recipe_seconds;
                a.bonus_progress = bonus;
                world.machines_changed();
                Ok(Value::Null)
            }
            "output_insert" => {
                // MachineOutputPort.insert: into the output, and a live insertion tells the source subscribers
                let item = Self::item(world, arg(args, "item")?)?;
                let quantity = number(args, "quantity")?;
                if quantity < 0.0 {
                    return Err(format!("part: an output insert of {quantity}"));
                }
                let a = &mut world.machines[m];
                a.inventory.add(item, quantity);
                if quantity > 0.0 {
                    a.notify_outputs(&mut world.sched);
                }
                world.machines_changed();
                Ok(Value::Null)
            }
            "output_take" => {
                let item = Self::item(world, arg(args, "item")?)?;
                let quantity = number(args, "quantity")?;
                let a = &mut world.machines[m];
                if quantity < 0.0 || a.inventory.get(item) < quantity {
                    return Err(format!("part: an output take of {quantity}"));
                }
                a.take_output(item, quantity, &mut world.sched);
                world.machines_changed();
                Ok(Value::Null)
            }
            _ => {
                let item = Self::item(world, arg(args, "item")?)?;
                let quantity = number(args, "quantity")?;
                let a = &mut world.machines[m];
                let fuel_only = a.burner.as_ref().is_some_and(|b| b.fuel_item == item) && !a.inputs.iter().any(|i| i.item == item);
                let inventory = if fuel_only {
                    &mut a.fuel_inventory
                } else {
                    match a.ingredient_inventory(item) {
                        world::InvKind::Inventory => &mut a.inventory,
                        world::InvKind::SelfIngredients => &mut a.self_inventory,
                    }
                };
                match kind {
                    "set" if quantity >= 0.0 => inventory.set(item, quantity),
                    "add" if quantity >= 0.0 => inventory.add(item, quantity),
                    "remove" if quantity >= 0.0 && inventory.get(item) >= quantity => inventory.remove(item, quantity),
                    _ => return Err(format!("part: cannot {kind} {quantity} in {}", labels.machines[m])),
                }
                world.machines_changed();
                Ok(Value::Null)
            }
        }
    }

    fn container(labels: &Labels, id: &str) -> Result<usize, String> {
        labels.containers.iter().position(|(c, _)| c == id).ok_or_else(|| format!("part: no {id} in the build"))
    }

    fn drill_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        let (world, labels) = self.built()?;
        // a drill's bar, the ore it holds, its DrillStatusCode, and a burner drill's buffer in MJ (null for an electric one)
        let drill_of = |drill: &crate::world::Drill| {
            let mut result = json!({"progress": drill.progress, "held": drill.held.get(drill.item), "status": drill.status, "buffer": drill.energy.map(|e| e.buffer)});
            if args.member("bonus_progress").as_bool() == Some(true) {
                result["bonus"] = json!(drill.bonus);
            }
            result
        };
        match kind {
            "drill_tick" | "drill_hold" | "drill_states" | "drill" => {
                let id = text(args, "drill")?;
                let d = labels.drills.iter().position(|x| x == id).ok_or_else(|| format!("part: no {id} in the build"))?;
                if kind == "drill_hold" {
                    let quantity = number(args, "quantity")?;
                    if quantity < 0.0 { return Err(format!("part: a drill holding {quantity}")); }
                    let drill = &mut world.drills[d];
                    drill.held.set(drill.item, quantity);
                    return Ok(Value::Null);
                }
                if kind == "drill" {
                    return Ok(drill_of(&world.drills[d]));
                }
                if kind == "drill_states" {
                    let Some(states) = world.states.as_ref() else { return Ok(json!({"ticks": [], "states": []})) };
                    let sealed = states.seal(labels, &world.items, 0.0)?;
                    let columns = sealed.entities.iter().find(|(e, kind, _)| e == id && *kind == "drill").map(|(_, _, c)| c);
                    return Ok(match columns {
                        None => json!({"ticks": [], "states": []}),
                        Some(c) => json!({"ticks": c.state_tick, "states": c.state.iter().map(|&s| crate::states::FACTORIO_STATE_NAMES[s as usize]).collect::<Vec<_>>()}),
                    });
                }
                let at = tick(args, "tick")?;
                if at <= world.tick {
                    return Err(format!("part: a drill tick {at} not after the tick {}", world.tick));
                }
                world.drills[d].control = if flag(args, "enabled")? { Control::always() } else { Control::never() };
                if world.states.is_none() {
                    let mut states = crate::states::States::of(world.inserters.len(), world.machines.len(), world.drills.len(), true);
                    states.recording = true;
                    world.states = Some(states);
                }
                world.tick = at;
                world.run_drill(d)?;
                Ok(drill_of(&world.drills[d]))
            }
            "container_total" => {
                let c = Self::container(labels, text(args, "container")?)?;
                Ok(json!(world.containers[c].current_total()))
            }
            "container_capacity" => {
                let id = text(args, "container")?;
                let c = Self::container(labels, id)?;
                match &world.containers[c].kind {
                    ContainerKind::Single { capacity, .. } => Ok(json!(capacity)),
                    _ => Err(format!("part: {id} is not a single-item buffer")),
                }
            }
            "own_slots" => {
                // a car's or a tank's fuel slots, then its ammunition slots: each one's item (null where empty) and count;
                // with `slot` (from 1), `item` and `count`, that slot is set first
                let id = text(args, "container")?;
                let c = Self::container(labels, id)?;
                if !args.member("slot").is_null() {
                    let slot = number(args, "slot")? as usize;
                    let item = Self::item(world, arg(args, "item")?)?;
                    let count = world::SlotCell::count_of(number(args, "count")?).ok_or_else(|| "part: a slot's count is a whole number".to_string())?;
                    let ContainerKind::Slots { own, .. } = &mut world.containers[c].kind else { return Err(format!("part: {id} has no own slots")) };
                    let own = slot.checked_sub(1).and_then(|k| own.get_mut(k)).ok_or_else(|| format!("part: {id} has no own slot {slot}"))?;
                    (own.cell.item, own.cell.count) = ((count > 0).then_some(item), count);
                }
                let own = world.containers[c].own_slots();
                Ok(json!(own.iter().map(|s| json!([s.cell.item.map(|i| &world.items[i]), s.cell.count])).collect::<Vec<_>>()))
            }
            "slots" => {
                // a car's, tank's or cargo wagon's slots in order: each one's item (null where empty) and count
                let id = text(args, "container")?;
                let c = Self::container(labels, id)?;
                let cloned = (args.member("clone").as_bool() == Some(true)).then(|| world.containers[c].clone());
                let container = cloned.as_ref().unwrap_or(&world.containers[c]);
                match &container.kind {
                    ContainerKind::Slots { slots, .. } => {
                        let values = slots.iter().map(|s| {
                            let mut row = vec![json!(s.item.map(|i| &world.items[i])), json!(f64::from(s.count))];
                            if args.member("filters").as_bool() == Some(true) {
                                use world::SlotFilter;
                                row.push(match s.filter {
                                    SlotFilter::Free => Value::Null,
                                    SlotFilter::Blocked => json!({"blocked": true}),
                                    SlotFilter::Only(i) => json!(world.items[i]),
                                });
                            }
                            row
                        }).collect::<Vec<_>>();
                        Ok(json!(values))
                    }
                    _ => Err(format!("part: {id} has no slots")),
                }
            }
            _ => {
                let id = text(args, "container")?;
                let c = Self::container(labels, id)?;
                let item = Self::item(world, arg(args, "item")?)?;
                if kind == "container" {
                    return Ok(json!(world.containers[c].current_quantity(item)));
                }
                if kind == "container_room" {
                    let room = world.containers[c].space_for(item);
                    return Ok(json!({"room": if room.is_infinite() { json!("unbounded") } else { json!(room) },
                        "full": world.containers[c].is_full_for(item)}));
                }
                if kind == "refuse_container" {
                    let refused = &mut world.containers[c].refused;
                    if flag(args, "refused")? {
                        if !refused.contains(&item) { refused.push(item); }
                    } else {
                        refused.retain(|&i| i != item);
                    }
                    world.container_changed(c);
                    world.machines_changed();
                    return Ok(Value::Null);
                }
                let quantity = number(args, "quantity")?;
                let container = &mut world.containers[c];
                match kind {
                    "container_add" => {
                        let room = container.accepts_item(item, quantity);
                        if quantity < 0.0 || (matches!(container.kind, ContainerKind::Slots { .. } | ContainerKind::Weight(_)) && room < quantity) {
                            return Err(format!("part: no room for {quantity} in {id}"));
                        }
                        container.insert(item, quantity)?;
                    }
                    "container_take" => {
                        if quantity < 0.0 || container.inventory.get(item) < quantity {
                            return Err(format!("part: {id} holds less than {quantity}"));
                        }
                        container.take(item, quantity)?;
                    }
                    _ => {
                        if !matches!(container.kind, ContainerKind::Single { .. } | ContainerKind::Constant) || quantity < 0.0 {
                            return Err(format!("part: {id} is set through its slots"));
                        }
                        container.inventory.set(item, quantity);
                    }
                }
                world.container_changed(c);
                world.machines_changed();
                Ok(Value::Null)
            }
        }
    }

    fn world_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        let (world, labels) = self.built.as_mut().ok_or("part: a step of the build with no config")?;
        if kind == "swap_to_always" {
            for (k, ins) in world.inserters.iter_mut().enumerate() {
                crate::run::use_control(ins, Control::always(), false);
                world.sched.alarm(world.sched.member_of[k]);
            }
            world.controls_changed();
            return Ok(Value::Null);
        }
        if kind == "timeline_start" {
            let options = crate::timeline::Options::parse(args)?;
            self.timeline = Some(crate::timeline::Timeline::of(world, labels, &self.listed, &options));
            return Ok(Value::Null);
        }
        if kind == "timeline_read" {
            let timeline = self.timeline.as_ref().ok_or("part: start the probe timeline before reading it")?;
            return Ok(timeline.value(world, number(args, "requested_ticks")?, number(args, "ticks_before_recording")?));
        }
        if kind == "probe_tick" {
            // The unclocked container and drill probes visit machines, then their configured inserters, then drills.
            let at = tick(args, "tick")?;
            if at != world.tick + 1 {
                return Err(format!("part: probe tick {at} must follow tick {}", world.tick));
            }
            world.tick = at;
            if args.member("machines").as_bool() != Some(false) {
                for m in 0..world.machines.len() { world.run_machine(m)?; }
            }
            if args.member("inserters").as_bool() != Some(false) {
                for i in 0..world.world_inserter_order.len() {
                    update_part_inserter(world, world.world_inserter_order[i])?;
                }
            }
            if args.member("drills").as_bool() == Some(true) {
                let order = world.sched.drill_order.clone();
                for place in 0..world.drills.len() { world.run_drill(order.get(place).copied().unwrap_or(place))?; }
            }
            if let Some(timeline) = &mut self.timeline { timeline.record(world); }
            return Ok(json!(at));
        }
        if kind == "tick" {
            if world.states.is_some() {
                return Err("part: a whole tick after a drill's own".into());
            }
            world.run_tick()?;
            return Ok(json!(world.tick));
        }
        let k = Self::inserter(labels, text(args, "inserter")?)?;
        match kind {
            "drop_room" => Ok(json!(world.drop_room_for_stack(k))),
            "inserter_state" => {
                let shown = world::shown_state(&world.inserters[k], &world.machines, &world.containers, Some(world.sched.listing_of(k)));
                Ok(json!(crate::states::FACTORIO_STATE_NAMES[shown as usize]))
            }
            "control" => {
                let mut control = if flag(args, "enabled")? { Control::always() } else { Control::never() };
                control.looks_ahead = flag(args, "looks_ahead")?;
                control.is_game_clock = flag(args, "game_clock")?;
                world.inserters[k].control = control;
                // as a swap of the run does
                world.sched.alarm(world.sched.member_of[k]);
                world.controls_changed();
                Ok(Value::Null)
            }
            "update" => {
                update_part_inserter(world, k)?;
                let ins = &world.inserters[k];
                let mut hand = hand_of(world, k);
                hand["picked"] = json!(ins.items_picked_up);
                hand["dropped"] = json!(ins.items_dropped);
                Ok(hand)
            }
            _ => {
                let t = match &world.inserters[k].drop {
                    Drop::Belt { traffics, .. } => traffics[0],
                    _ => return Err(format!("part: {} does not drop on a belt", labels.inserters[k].0)),
                };
                let at = tick(args, "tick")?;
                let traffic = &mut world.belts.traffics[t];
                if traffic.output_drop.is_some() {
                    return Err("part: a drop onto the output belt".into());
                }
                if kind == "drop_traffic" {
                    if at < traffic.tick {
                        return Err(format!("part: tick {at} behind the traffic's tick {}", traffic.tick));
                    }
                    traffic.advance_to(at);
                    return Ok(json!(traffic.positions));
                }
                let positions = arg(args, "positions")?
                    .array()
                    .ok_or("part: positions is not a list")?
                    .iter()
                    .map(|p| p.scalar().as_f64().filter(|x| x.is_finite()).ok_or_else(|| format!("part: a position {p}")))
                    .collect::<Result<Vec<f64>, String>>()?;
                let mut seeded = Traffic { positions, tick: at, end_units: traffic.end_units, ..Traffic::new(traffic.speed) };
                seeded.register_spot(number(args, "spot_ticks")?);
                *traffic = seeded;
                Ok(Value::Null)
            }
        }
    }

    /// The recorders a part request asks for by name; a request that asks none keeps none
    fn watch_step(&mut self, kind: &str, args: &OrderedJsonValue) -> Result<Value, String> {
        let (world, labels) = self.built()?;
        match kind {
            "watch_arm" => {
                world.belts.arm_waits.get_or_insert_with(Vec::new);
                Ok(Value::Null)
            }
            "arm_waits" => {
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                let waits = world.belts.arm_waits.as_ref().ok_or("part: arm_waits asked with no watch_arm before it")?;
                Ok(json!(waits.iter().filter(|w| w.0 == k).map(|w| w.1).collect::<Vec<_>>()))
            }
            "watch_drops" => {
                world.belts.drop_log.get_or_insert_with(Vec::new);
                Ok(Value::Null)
            }
            "drops" => {
                let k = Self::inserter(labels, text(args, "inserter")?)?;
                let log = world.belts.drop_log.as_ref().ok_or("part: drops asked with no watch_drops before it")?;
                Ok(json!(log.iter().filter(|d| d.inserter == k).map(|d| json!([d.tick, d.lane, d.landing, d.count])).collect::<Vec<_>>()))
            }
            "observe" => {
                world.sched.events.get_or_insert_with(Vec::new);
                Ok(Value::Null)
            }
            _ => {
                // the events since the last `events`, each [kind, inserter, cause]
                let events = world.sched.events.as_mut().ok_or("part: events asked with no observe before it")?;
                let taken = std::mem::take(events);
                Ok(json!(taken
                    .iter()
                    .map(|e| {
                        let inserter = world.sched.members[e.member].inserter;
                        json!([crate::scheduling::EVENT_NAMES[e.kind as usize], labels.inserters[inserter].0, crate::scheduling::CAUSE_NAMES[e.cause as usize]])
                    })
                    .collect::<Vec<_>>()))
            }
        }
    }
}

/// What the steps read of the build without a step: each machine's input limits and fuel slot limit, each inserter's
/// swing and hand by item
fn build_facts(world: &World, labels: &Labels) -> Value {
    let machines: Vec<Value> = world
        .machines
        .iter()
        .zip(&labels.machines)
        .map(|(m, id)| {
            let inputs: Vec<Value> = m.inputs.iter().map(|i| json!({"item": world.items[i.item], "limit": i.limit})).collect();
            json!({"id": id, "inputs": inputs, "fuel_limit": m.burner.as_ref().map(|b| b.fuel_limit)})
        })
        .collect();
    let inserters: Vec<Value> = world
        .inserters
        .iter()
        .zip(&labels.inserters)
        .map(|(ins, (id, _))| {
            let hands: Vec<Value> = ins.items.iter().map(|&i| json!({"item": world.items[i], "hand": ins.hand_size_of[i]})).collect();
            // a belt pickup's lanes as built: each stock's length (1/256 tile), and the arm's target radius by whole
            // position (empty for an arm that turns and extends, but at a bend that names its lines)
            let belt_pickup = match &ins.pickup {
                Pickup::Belt { stocks, radius, .. } => {
                    let lengths: Vec<Value> = stocks
                        .iter()
                        .map(|&s| match &world.belts.stocks[s] {
                            Stock::Backpressure { length, .. } | Stock::Moving { length, .. } | Stock::Fed { length, .. } => json!(length),
                            Stock::Reach { length, .. } => json!(length),
                        })
                        .collect();
                    let measured = ins.arm.is_some() || radius.is_mapped_bend();
                    json!({"lengths": lengths, "radius": if measured { radius.rows(stocks.len()) } else { Default::default() }})
                }
                _ => Value::Null,
            };
            json!({"id": id, "swing_ticks": ins.swing_ticks, "hands": hands, "belt_pickup": belt_pickup, "swings_part_hands": ins.swings_part_hands})
        })
        .collect();
    // the World's inserter order (`World.of`), which the request's taker order sets
    let world_order: Vec<&str> = world.world_inserter_order.iter().map(|&k| labels.inserters[k].0.as_str()).collect();
    json!({"machines": machines, "inserters": inserters, "world_order": world_order})
}

/// The part world normally starts all inserters enabled. A replay may install the config's actual clocks.
fn part_options(options_text: &str) -> Result<(config::TakerOrder, bool, bool), String> {
    let value: crate::serialization::OrderedJsonValue = serde_json::from_str(options_text).map_err(|e| format!("options text: {e}"))?;
    let options = value.object().ok_or("part: expected an options object")?;
    if let Some((key,_)) = options.0.iter().find(|(k,_)| k != "competing_takers_order" && k != "configured_controls" && k != "any_belt_pickup") {
        return Err(format!("part: unsupported option {key}"));
    }
    let flag = |name: &str| options.get(name).map(|v| v.scalar().as_bool().ok_or(format!("part: {name} must be boolean"))).transpose().map(|v| v.unwrap_or(false));
    // any_belt_pickup: the build with no belt pickup refused for its inserter, for a replay of a game recording
    Ok((config::TakerOrder::of(options.get("competing_takers_order"))?, flag("configured_controls")?, flag("any_belt_pickup")?))
}

/// The answer text of a part request, or why it is refused; `config` is the parsed config (None for a config of null)
pub fn answer(config: Option<&config::Config>, options_text: &str, steps: &[OrderedJsonValue], data: &config::FactorioGameData, radius: &RadiusTable) -> Result<String, String> {
    let (order, controlled, any_belt_pickup) = part_options(options_text)?;
    let mut listed = Vec::new();
    // the planner's drop ticks of each inserter, as the plan's build gives them
    let mut drop_ticks: Vec<(String, f64)> = Vec::new();
    let built = match config {
        None if controlled => return Err("part: configured controls without a config".into()),
        None if order != config::TakerOrder::DESCENDING => return Err("part: a taker order without a config".into()),
        None => None,
        Some(cfg) => {
            let build = if any_belt_pickup { crate::build::build_of_any_belt_pickup(cfg, data)? } else { config::build_of(cfg, data)? };
            if steps.iter().any(|step| step.get("timeline_start").is_some()) { listed = build.inserters_listed(); }
            drop_ticks = build.plan_build().inserters.iter().filter_map(|a| a.drop_ticks.clone().ok().map(|ticks| (a.key.clone(), ticks))).collect();
            Some(config::world_of_in(&build, data, radius, controlled, order, &[])?)
        }
    };
    let mut parts = Parts { built, listed, timeline: None, traffics: Vec::new(), stocks: Vec::new(), motions: Vec::new(), scheduler: None };
    let answers = steps.iter().map(|step| parts.step(step)).collect::<Result<Vec<_>, _>>()?;
    let mut build = parts.built.as_ref().map_or_else(|| Value::Object(Map::new()), |(w, l)| build_facts(w, l));
    if let Some(inserters) = build.get_mut("inserters").and_then(Value::as_array_mut) {
        for inserter in inserters {
            let ticks = drop_ticks.iter().find(|(key, _)| inserter["id"] == key.as_str()).map(|(_, ticks)| *ticks);
            inserter["plan_drop_ticks"] = json!(ticks);
        }
    }
    Ok(crate::contracts::response::KindAnswer::Part { build, answers }.text())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_radius() -> RadiusTable {
        RadiusTable::parse(r#"{"layouts": []}"#).expect("an empty radius table")
    }

    fn lone(steps: Value) -> Result<Value, String> {
        answer(None, "{}", &serde_json::from_value::<Vec<crate::serialization::OrderedJsonValue>>(steps).unwrap(), &config::FactorioGameData::default(), &no_radius()).map(|text| serde_json::from_str(&text).expect("an answer text"))
    }

    #[test]
    fn an_empty_turbo_lane_takes_a_stack_at_0_1_2_4_6_ticks() {
        // a stack each tick it has room, from tick 0 to 8 on an empty lane at turbo speed (32 a tick), spot 3.5 ticks
        let mut steps = vec![json!({"traffic": {"speed": 32, "tick": 0, "positions": []}})];
        steps.extend((0..=8).map(|t| json!({"try_place": {"traffic": 0, "tick": t, "spot_ticks": 3.5}})));
        let answer = lone(Value::Array(steps)).expect("answered");
        let placed: Vec<i64> = answer["answers"].as_array().unwrap()[1..].iter().zip(0..).filter(|(a, _)| !a.is_null()).map(|(_, t)| t).collect();
        assert_eq!(placed, vec![0, 1, 2, 4, 6, 8]);
        assert_eq!(answer["answers"][1], json!(144.0));
    }

    #[test]
    fn a_step_the_core_does_not_take_and_a_build_step_without_a_config_are_refused() {
        assert!(lone(json!([{"swing": {}}])).is_err_and(|e| e.contains("swing is not a step")));
        assert!(lone(json!([{"blocked": {"machine": "m", "item": {"name": "i", "quality": "normal"}}}])).is_err_and(|e| e.contains("no config")));
        assert!(lone(json!([{"try_place": {"traffic": 0, "tick": 0, "spot_ticks": 1}}])).is_err_and(|e| e.contains("no traffic")));
        assert!(answer(None, r#"{"cold_start":true}"#, &[], &config::FactorioGameData::default(), &no_radius()).is_err_and(|e| e.contains("unsupported option cold_start")));
        assert!(answer(None, r#"{"competing_takers_order":"ascending"}"#, &[], &config::FactorioGameData::default(), &no_radius()).is_err_and(|e| e.contains("without a config")));
        assert!(answer(None, r#"{"competing_takers_order":"sideways"}"#, &[], &config::FactorioGameData::default(), &no_radius()).is_err_and(|e| e.contains("does not know")));
    }

    #[test]
    fn a_lone_stock_keeps_a_partial_stack_and_gives_one_stack_a_tick() {
        // a transport belt (8 a tick), half a tile, stacks of 4 (backpressure-pickup-lane.test.ts)
        let mut steps = vec![json!({"stock": {"speed": 8, "length": 128, "stack_size": 4, "head_offset": 0}})];
        steps.push(json!({"take": {"stock": 0, "tick": 0, "capacity": 2}}));
        steps.push(json!({"snapshot": {"stock": 0, "tick": 0}}));
        steps.extend([(0, 4), (1, 4), (2, 4)].map(|(t, c)| json!({"take": {"stock": 0, "tick": t, "capacity": c}})));
        let answer = lone(Value::Array(steps)).expect("answered");
        assert_eq!(answer["answers"], json!([0, 2.0, [[0.0, 4.0], [64.0, 2.0]], 0.0, 2.0, 4.0]));
        let back = lone(json!([{"stock": {"speed": 8, "length": 128, "stack_size": 4, "head_offset": 0}}, {"take": {"stock": 0, "tick": 2, "capacity": 4}},
            {"snapshot": {"stock": 0, "tick": 1}}]));
        assert!(back.is_err_and(|e| e.contains("behind")));
    }

    #[test]
    fn a_lone_update_list_says_what_each_step_changed() {
        let answer = lone(json!([
            {"scheduler": {"members": ["a", "b", "c"], "active": ["b"]}},
            {"activate": {"member": "a"}}, {"activate": {"member": "a"}}, {"begin": {}}, {"next_update": {}},
            {"deactivate": {"member": "b"}}, {"next_update": {}}, {"end": {}}, {"active": {"member": "b"}}
        ]))
        .expect("answered");
        assert_eq!(answer["answers"], json!([null, true, false, null, "a", true, null, null, false]));
        assert!(lone(json!([{"scheduler": {"members": ["a"], "active": []}}, {"end": {}}])).is_err_and(|e| e.contains("no update phase")));
    }

    #[test]
    fn a_lone_turbo_line_moves_two_ticks_a_stack() {
        let mut steps = vec![json!({"motion": {"speed": 32}})];
        for t in 0..20 {
            steps.push(json!({"taken": {"motion": 0, "tick": t, "stacks": if t == 10 { 1 } else { 0 }}}));
            steps.push(json!({"moving": {"motion": 0, "tick": t}}));
        }
        let answer = lone(Value::Array(steps)).expect("answered");
        let moving: Vec<i64> = (0..20).filter(|&t| answer["answers"][2 + 2 * t as usize] == json!(true)).collect();
        assert_eq!(moving, vec![10, 11, 12]);
    }

    #[test]
    fn a_part_request_is_its_own_kind() {
        use crate::request::{Request,Operation};
        assert!(matches!(Request::read(r#"{"kind":"part","config":"null","options":"{}","steps":[]}"#).map(|r|r.operation), Ok(Operation::Part(_))));
        assert!(Request::read(r#"{"kind":"part","config":"null","options":"{}"}"#).is_err_and(|e|e.contains("steps")));
        assert!(Request::read(r#"{"kind":"part","config":"null","options":"{}","steps":[],"members":{}}"#).is_err_and(|e|e.contains("members or copies")));
    }
}
