//! The world from a build description (JSON, written by an exporter outside this repository): every value as the
//! TypeScript engine held it before the first tick. Nothing is looked up in game data here.
#![forbid(unsafe_code)]

use crate::belts::{Arm, Belt, Belts, Lane, Motion, SharedCaps, Stock, Traffic};
use crate::output_belt::{End, JoinLine, JoinSplitter, JoinStack, OutputBelt};
use crate::shared_lane::{Feeder, Ratio, SettledHead, SharedLane};
use crate::scheduling::{Member, Scheduling};
use crate::world::*;
use serde_json::Value as Json;

/// The build description's reader: each accessor panics on a missing field or a value of another kind, so a
/// description the exporter did not write is refused, never guessed
pub trait Field {
    fn at(&self, key: &str) -> &Json;
    fn int(&self) -> i64;
    fn usize(&self) -> usize;
    fn bool(&self) -> bool;
    fn str(&self) -> &str;
    fn array(&self) -> &[Json];
    /// A double written as its bit pattern: "0x" and 16 hex digits
    fn f64(&self) -> f64;
}

impl Field for Json {
    fn at(&self, key: &str) -> &Json {
        self.as_object()
            .unwrap_or_else(|| panic!("build description: '{key}' asked of a non-object"))
            .get(key)
            .unwrap_or_else(|| panic!("build description: no field '{key}'"))
    }
    fn int(&self) -> i64 {
        self.as_i64().unwrap_or_else(|| panic!("build description: expected an integer, found {self}"))
    }
    fn usize(&self) -> usize {
        usize::try_from(self.int()).expect("build description: expected a non-negative integer")
    }
    fn bool(&self) -> bool {
        self.as_bool().unwrap_or_else(|| panic!("build description: expected a boolean, found {self}"))
    }
    fn str(&self) -> &str {
        self.as_str().unwrap_or_else(|| panic!("build description: expected a string, found {self}"))
    }
    fn array(&self) -> &[Json] {
        self.as_array().unwrap_or_else(|| panic!("build description: expected an array, found {self}"))
    }
    fn f64(&self) -> f64 {
        let text = self.str();
        let hex = text.strip_prefix("0x").unwrap_or_else(|| panic!("build description: '{text}' is not a bit pattern"));
        assert_eq!(hex.len(), 16, "build description: '{text}' is not 16 hex digits");
        f64::from_bits(u64::from_str_radix(hex, 16).expect("build description: bad hex"))
    }
}

fn parse(text: &str) -> Result<Json, String> {
    serde_json::from_str(text).map_err(|e| e.to_string())
}

fn inventory(json: &Json, constant: bool) -> Inventory {
    Inventory {
        records: json.array().iter().map(|r| (r.array()[0].usize(), r.array()[1].f64())).collect(),
        constant,
        writes: 0,
    }
}

fn inv_kind(json: &Json) -> InvKind {
    match json.str() {
        "inventory" => InvKind::Inventory,
        "self" => InvKind::SelfIngredients,
        other => panic!("build description: a craft's inventory '{other}' is outside the subset"),
    }
}

fn needs(json: &Json, amount: &str) -> Vec<CraftNeed> {
    json.array()
        .iter()
        .map(|n| CraftNeed { inventory: inv_kind(n.at("inventory")), item: n.at("item").usize(), required: n.at(amount).f64() })
        .collect()
}

fn indices(json: &Json) -> Vec<usize> {
    json.array().iter().map(Json::usize).collect()
}

fn opt_f64(json: &Json) -> Option<f64> {
    if json.is_null() {
        None
    } else {
        Some(json.f64())
    }
}

/// A burner's energy (null for an electric machine) with its fuel slot's item and limit from the Ingress
fn burner_of(json: &Json, ingress: &Json) -> Option<Burner> {
    if json.is_null() {
        assert!(ingress.at("fuel_item").is_null(), "build description: a fuel slot on an electric machine");
        return None;
    }
    let fuel_item = json.at("fuel_item").usize();
    assert_eq!(ingress.at("fuel_item").usize(), fuel_item, "build description: the burner's fuel and the fuel slot's");
    Some(Burner {
        energy_remaining_mj: json.at("energy_remaining_mj").f64(),
        energy_buffer_mj: json.at("energy_buffer_mj").f64(),
        fuel_taken: json.at("fuel_taken").f64(),
        fuel_put_in: ingress.at("fuel_put_in").f64(),
        fuel_item,
        fuel_value_mj: json.at("fuel_value_mj").f64(),
        energy_per_tick: json.at("energy_per_tick").f64(),
        buffer_ticks: json.at("buffer_ticks").f64(),
        fuel_limit: ingress.at("fuel_limit").f64(),
    })
}

/// A Placement's target: a machine with its placer inputs per result, or a container
fn target_of(json: &Json) -> Option<Target> {
    if json.is_null() {
        return None;
    }
    Some(match json.at("kind").str() {
        "machine" => Target::Machine {
            machine: json.at("index").usize(),
            inputs: json
                .at("inputs")
                .array()
                .iter()
                .map(|i| if i.is_null() { None } else { Some((inv_kind(i.at("inventory")), i.at("stop").f64())) })
                .collect(),
        },
        "container" => Target::Container { container: json.at("index").usize() },
        other => panic!("build description: a result target '{other}'"),
    })
}

/// An inserter's or a drill's Control
fn control_of(c: &Json) -> Control {
    let kind = match c.at("kind").str() {
        "always" => ControlKind::Always,
        // "clock": a whole-tick window cycle; "subtick_clock": p/q ticks, its windows in whole 1/q ticks
        kind @ ("clock" | "subtick_clock") => ControlKind::Clock {
            window_cycle_ticks: c.at("window_cycle_ticks").int(),
            scale: if kind == "clock" { 1 } else { c.at("scale").int() },
            starts: c.at("starts").array().iter().map(Json::int).collect(),
            ends: c.at("ends").array().iter().map(Json::int).collect(),
            offset: c.at("offset").int(),
            dark_until: c.at("dark_until").int(),
            memo: Default::default(),
        },
        other => panic!("control {other}"),
    };
    Control {
        is_game_clock: c.at("is_game_clock").bool(),
        looks_ahead: c.at("looks_ahead").bool(),
        decider_build_order: opt_f64(c.at("decider_build_order")),
        kind,
    }
}

fn physical_slots(c: &Json, filter: impl Fn(&Json) -> SlotFilter) -> (Vec<SlotCell>, Vec<u32>) {
    let stacks: Vec<_> = c.at("stack_sizes").array().iter().map(|s|
        SlotCell::stack_size(s.f64()).expect("build description: physical slot stack size must be a positive u32")
    ).collect();
    let cells = c.at("slots").array().iter().map(|s| {
        let item = (!s.at("item").is_null()).then(|| s.at("item").usize());
        let count = SlotCell::count_of(s.at("count").f64()).expect("build description: physical slot count must be a nonnegative u32");
        assert!(item.map_or(count == 0, |i| stacks.get(i).is_some_and(|&stack| count <= stack)),
            "build description: physical slot count exceeds its stack");
        SlotCell { filter: filter(s), item, count }
    }).collect();
    (cells, stacks)
}

pub fn world_from_text(text: &str) -> World {
    let json = parse(text).unwrap_or_else(|e| panic!("build description: {e}"));
    world_from_json(&json)
}

pub fn world_from_json(json: &Json) -> World {
    assert_eq!(json.at("format").str(), "clock-generator-build-2", "build description format");
    let items: Vec<String> = json.at("items").array().iter().map(|s| s.str().to_string()).collect();
    let containers = json
        .at("containers")
        .array()
        .iter()
        .map(|c| {
            let kind = match c.at("kind").str() {
                "constant" => ContainerKind::Constant,
                "single" => ContainerKind::Single { item: c.at("item").usize(), capacity: c.at("capacity").f64() },
                "slots" => {
                    let opt = |j: &Json| if j.is_null() { None } else { Some(j.usize()) };
                    // a slot's filter: null (free), an item, or "blocked"
                    let filter = |j: &Json| match j.as_str() {
                        Some("blocked") => SlotFilter::Blocked,
                        _ => opt(j).map_or(SlotFilter::Free, SlotFilter::Only),
                    };
                    let (slots, stack_sizes) = physical_slots(c, |s| filter(s.at("filter")));
                    ContainerKind::Slots {
                        slots, stack_sizes,
                        put_in: indices(c.at("put_in")),
                        gives: indices(c.at("item_filters")),
                    }
                }
                // a rocket silo taken as a chest (world/silo.rs): its rocket inventory's slots, weights in 1/65536 parts
                "weight" => {
                    assert!(c.at("input").array().is_empty(), "build description: a rocket silo's input slots hold items");
                    let (slots, stack_sizes) = physical_slots(c, |_| SlotFilter::Free);
                    ContainerKind::Weight(crate::silo::WeightSlots {
                        slots, stack_sizes,
                        weights: c.at("weights").array().iter().map(|w| if w.is_null() { None } else { Some(w.f64()) }).collect(),
                        lift: c.at("lift").f64(),
                        used: c.at("used").f64(),
                        put_in: indices(c.at("put_in")),
                        gives: indices(c.at("item_filters")),
                        slot_cap: c.at("slot_cap").usize(),
                    })
                }
                other => panic!("build description: a container '{other}' is outside the subset"),
            };
            let constant = matches!(kind, ContainerKind::Constant);
            Container { kind, inventory: inventory(c.at("inventory"), constant), withheld: vec![], refused: vec![] }
        })
        .collect();
    let machines = json
        .at("machines")
        .array()
        .iter()
        .map(|m| {
            let c = m.at("crafting");
            let y = m.at("yield");
            let ing = m.at("ingress");
            let w = m.at("wakes");
            Machine {
                inventory: inventory(m.at("inventory"), false),
                fuel_inventory: inventory(m.at("fuel_inventory"), false),
                self_inventory: inventory(m.at("self_inventory"), false),
                seconds: c.at("seconds").f64(),
                craft_count: c.at("craft_count").int(),
                crafts_started: c.at("crafts_started").int(),
                total_crafted: c.at("total_crafted").f64(),
                status: MachineStatus::from_code(c.at("status").int()).expect("build description: invalid machine status"),
                recipe_seconds: c.at("recipe_seconds").f64(),
                crafting_speed: c.at("crafting_speed").f64(),
                powered_share: c.at("powered_share").f64(),
                craft_needs: needs(c.at("needs"), "required"),
                craft_takes: needs(c.at("takes"), "amount"),
                pending_output: y.at("pending_output").f64(),
                products_finished: y.at("products_finished").int(),
                bonus_progress: y.at("bonus_progress").f64(),
                carry: y.at("carry").array().iter().map(Json::f64).collect(),
                output_item: Some(y.at("output_item").usize()),
                output_amount: y.at("output_amount").f64(),
                output_stack_size: y.at("output_stack_size").f64(),
                amount_per_bonus: y.at("amount_per_bonus").f64(),
                bonus_per_craft: y.at("bonus_per_craft").f64(),
                ingredients_blocked_at: y.at("ingredients_blocked_at").f64(),
                output_by_chance: opt_f64(y.at("output_by_chance")),
                places_results: y.at("places_results").bool(),
                discards_overflow: y.at("discards_overflow").bool(),
                results: y.at("results").array().iter().map(|r| (r.at("item").usize(), r.at("max_stack_size").f64())).collect(),
                casting_input: None,
                fluid_byproduct: None,
                by_products: y
                    .at("by_products")
                    .array()
                    .iter()
                    .map(|b| ByProduct {
                        item: b.at("item").usize(),
                        max_stack_size: b.at("max_stack_size").f64(),
                        amount_per_craft: b.at("amount_per_craft").f64(),
                        carry_slot: b.at("carry_slot").usize(),
                    })
                    .collect(),
                inputs: ing
                    .at("inputs")
                    .array()
                    .iter()
                    .map(|i| InputView { item: i.at("item").usize(), limit: i.at("limit").f64(), self_kept: i.at("self").bool() })
                    .collect(),
                output_views: ing.at("output_views").array().iter().map(|v| (v.at("item").usize(), v.at("blocked_at").f64())).collect(),
                slots: ing
                    .at("slots")
                    .array()
                    .iter()
                    .map(|s| match s.at("kind").str() {
                        "ingredient" => Slot::Ingredient(s.at("input").usize()),
                        "fuel_and_ingredient" => Slot::FuelAndIngredient(s.at("input").usize()),
                        "fuel" => Slot::Fuel,
                        other => panic!("build description: a slot '{other}'"),
                    })
                    .collect(),
                // a build written before the burner has no "burner" field: its exporter refused every machine but an
                // electric one without a fuel slot, so such a machine is electric, not guessed
                burner: c.get("burner").and_then(|b| burner_of(b, ing)),
                slot_of: ing.at("slot_of").array().iter().map(|p| (p.array()[0].usize(), p.array()[1].usize())).collect(),
                self_ingredients: indices(ing.at("self_ingredients")),
                output_blocked_after_last_tick: w.at("output_blocked_after_last_tick").bool(),
                finished_craft_in_last_tick: w.at("finished_craft_in_last_tick").bool(),
                started_craft_in_last_tick: w.at("started_craft_in_last_tick").bool(),
                window_opening_take_decider: opt_f64(w.at("window_opening_take_decider")),
                crafts_seen: w.at("crafts_seen").int(),
                starts_seen: w.at("starts_seen").int(),
                results_placed: m.at("results_placed").f64(),
                target: target_of(m.at("placement").at("target")),
                counts_own_output: m.at("placement").at("counts_own_output").bool(),
                input_subscribers: indices(m.at("input_subscribers")),
                output_subscribers: indices(m.at("output_subscribers")),
            }
        })
        .collect();
    let inserters: Vec<Inserter> = json
        .at("inserters")
        .array()
        .iter()
        .enumerate()
        .map(|(index, ins)| {
            let p = ins.at("pickup");
            let pickup = match p.at("kind").str() {
                "container" => Pickup::Container {
                    container: ins.at("source").at("index").usize(),
                    offered: indices(p.at("offered")),
                    pick_order: indices(p.at("pick_order")),
                    // older builds have only the plain pickup
                    mixed: p.get("mixed").map(Json::bool).unwrap_or(false),
                },
                "machine" => Pickup::Machine { machine: ins.at("source").at("index").usize(), offered: indices(p.at("offered")) },
                "belt" => Pickup::Belt {
                    belt: ins.at("source").at("index").usize(),
                    stocks: indices(p.at("stocks")),
                    lane_order: indices(p.at("lane_order")),
                    radius: crate::belts::PickupRadius::from_rows(if p.at("radius").is_null() {
                        vec![]
                    } else {
                        p.at("radius").array().iter().map(|lane| lane.array().iter().map(Json::f64).collect()).collect()
                    }),
                    side_straight: p.at("side_straight").bool(),
                    sink_is_chest: p.at("sink_is_chest").bool(),
                },
                other => panic!("pickup {other}"),
            };
            let arm = match &ins.at("pickup").as_object().and_then(|o| o.get("arm")) {
                Some(a) if !a.is_null() => Some(Arm {
                    extension: a.at("extension").f64(),
                    radius: opt_f64(a.at("radius")),
                    last_move_tick: a.at("last_move_tick").f64(),
                }),
                _ => None,
            };
            let d = ins.at("drop");
            let drop = match d.at("kind").str() {
                "container" => Drop::Container { container: ins.at("sink").at("index").usize() },
                "machine" => Drop::Machine {
                    machine: ins.at("sink").at("index").usize(),
                    slots: d.at("slots").array().iter().map(|s| s.int() as isize).collect(),
                },
                "belt" => Drop::Belt {
                    belt: ins.at("sink").at("index").usize(),
                    lanes: indices(d.at("lanes")),
                    traffics: indices(d.at("traffics")),
                    spot_ticks: d.at("spot_ticks").f64(),
                    at_spot: d.at("at_spot").bool(),
                    // a description from before the field: every drop is the lane's stack
                    max_stack: d.get("max_stack").map_or(f64::INFINITY, Field::f64),
                },
                other => panic!("drop {other}"),
            };
            let sc = ins.at("scratch");
            let st = ins.at("state");
            Inserter {
                index,
                held: if st.at("held_item").is_null() {
                    None
                } else {
                    Some((st.at("held_item").usize(), st.at("held_quantity").f64()))
                },
                items_picked_up: st.at("items_picked_up").f64(),
                items_dropped: st.at("items_dropped").f64(),
                status: InserterPhase::from_code(st.at("status").int()).expect("build description: invalid inserter status"),
                waits_for_sink: st.at("waits_for_sink").bool(),
                enabled: st.at("enabled").bool(),
                inventory: inventory(st.at("inventory"), false),
                phase: InserterPhase::from_code(ins.at("phase").int()).expect("build description: invalid inserter phase"),
                swings_part_hands: ins.at("swings_part_hands").bool(),
                swing_ticks: ins.at("swing_ticks").int(),
                notification_scheduling: ins.at("notification_scheduling").bool(),
                items: indices(ins.at("items")),
                hand_size_of: ins.at("hand_size_of").array().iter().map(Json::f64).collect(),
                pickup_ticks: sc.at("pickup_ticks").int(),
                window_opened: sc.at("window_opened").bool(),
                ticks_in_pickup: sc.at("ticks_in_pickup").int(),
                drop_ticks: sc.at("drop_ticks").int(),
                saw_sink_blocked: sc.at("saw_sink_blocked").bool(),
                window_opens: sc.at("window_opens").bool(),
                swing_entered_tick: if sc.at("swing_entered_tick").is_null() { None } else { Some(sc.at("swing_entered_tick").int()) },
                swing_from: if sc.at("swing_from").is_null() { None } else { Some(InserterPhase::from_code(sc.at("swing_from").int()).expect("build description: invalid swing origin")) },
                belt_grab_decided: sc.at("belt_grab_decided").bool(),
                after_swap: sc.at("after_swap").bool(),
                from_belt: ins.at("from_belt").bool(),
                arm,
                turning: None,
                pickup,
                drop,
                control: control_of(ins.at("control")),
            }
        })
        .collect();
    // older builds have no drills
    let drills = json
        .get("drills")
        .map(|d| {
            d.array()
                .iter()
                .map(|d| Drill {
                    item: d.at("item").usize(),
                    status: d.at("status").int() as u8,
                    held: inventory(d.at("held"), false),
                    progress: d.at("progress").f64(),
                    bonus: d.at("bonus").f64(),
                    mining_time: d.at("mining_time").f64(),
                    step: d.at("step").f64(),
                    bonus_step: d.at("bonus_step").f64(),
                    results_placed: d.at("results_placed").f64(),
                    // a container by its index; a machine as a machine's placement target
                    target: match d.at("target") {
                        t if t.is_object() => target_of(t).expect("a drill's machine target"),
                        t => Target::Container { container: t.usize() },
                    },
                    control: control_of(d.at("control")),
                    // the exporter writes electric drills only
                    energy: None,
                    reports_chest_refusal: true,
                    // Older descriptions only carry the total successfully placed.
                    attempted_drop: d.at("results_placed").f64() > 0.0,
                    last_update_blocked: false,
                })
                .collect()
        })
        .unwrap_or_default();
    let s = json.at("scheduling");
    let channels = s.at("channels").array().len();
    let opt = |j: &Json| if j.is_null() { None } else { Some(j.usize()) };
    let member_json = s.at("members").array();
    let members: Vec<Member> = member_json
        .iter()
        .map(|m| {
            Member::new(
                m.at("inserter").usize(),
                opt(m.at("machine_source")),
                opt(m.at("machine_sink")),
                m.at("polling_sink").bool(),
                indices(m.at("waits_for_source")),
                indices(m.at("waits_for_both")),
                indices(m.at("waits_for_sink")),
            )
        })
        .collect();
    let leaves_next_update = match s.at("leaves").str() {
        "after-update" => false,
        "next-update" => true,
        other => panic!("leaves {other}"),
    };
    let same_tick = match s.at("woken_in_walk").str() {
        "next-tick" => false,
        "same-tick" => true,
        other => panic!("woken_in_walk {other}"),
    };
    let mut member_of = vec![usize::MAX; inserters.len()];
    for (k, m) in members.iter().enumerate() {
        member_of[m.inserter] = k;
    }
    let active: Vec<usize> = s.at("active_order").array().iter().map(|j| member_of[j.usize()]).collect();
    let mut sched = Scheduling::new(members, channels, inserters.len(), &active, s.at("phase").int(), same_tick, leaves_next_update);
    for (k, m) in member_json.iter().enumerate() {
        sched.members[k].leaving = m.at("leaving").bool();
        sched.nodes[k].pending_phase = m.at("pending_phase").int();
        sched.nodes[k].updated_phase = m.at("updated_phase").int();
    }
    let belts = belts_of(json, items.len());
    // the disturbed variant's schedule: (tick, shared lane, open)
    let disturb = json
        .get("disturb")
        .map(|d| d.array().iter().map(|e| (e.at("tick").int(), e.at("lane").usize(), e.at("open").bool())).collect())
        .unwrap_or_default();
    World {
        casting: None,
        tick: json.at("start_tick").int(),
        items,
        containers,
        machines,
        inserters,
        world_inserter_order: indices(json.at("world_inserter_order")),
        drills,
        sched,
        belts,
        disturb,
        leads: None,
        transfers: None,
        states: None,
        copies_record: None,
        drops_record: None,
        timetable: None,
        wakes: Default::default(),
    }
}

fn ratio(json: &Json) -> Ratio {
    Ratio { numerator: json.at("numerator").f64(), denominator: json.at("denominator").f64() }
}

/// A shared lane as `installSharedLanes` made it and the build left it before the first tick
fn shared_lane_of(l: &Json) -> (SharedLane, SharedCaps) {
    let pair = |p: &Json| (p.array()[0].f64(), p.array()[1].f64());
    let lane = SharedLane {
        speed: l.at("speed").f64(),
        end: l.at("end").f64(),
        stack_size: l.at("stack_size").f64(),
        supply: ratio(l.at("supply")),
        infinite_end: if l.at("infinite_end").is_null() { None } else { Some(ratio(l.at("infinite_end"))) },
        stacks: l.at("stacks").array().iter().map(pair).collect(),
        settled: SettledHead(0),
        supply_bank: l.at("supply_bank").f64(),
        infinite_end_bank: l.at("infinite_end_bank").f64(),
        tick: l.at("tick").int(),
        entry_closed: l.at("entry_closed").bool(),
        feeders: l
            .at("feeders")
            .array()
            .iter()
            .map(|f| Feeder {
                spot: f.at("spot").f64(),
                hand_items: f.at("hand_items").f64(),
                rotation_ticks: f.at("rotation_ticks").f64(),
                away_ticks: f.at("away_ticks").f64(),
                hand: f.at("hand").f64(),
                away: f.at("away").f64(),
            })
            .collect(),
        initial: l.at("initial").f64(),
        supplied: l.at("supplied").f64(),
        drained: l.at("drained").f64(),
        cuts: if l.at("cuts").is_null() { None } else { Some(l.at("cuts").array().iter().map(Json::f64).collect()) },
        active: indices(l.at("active")),
        taken_at: l.at("taken_at").array().iter().map(Json::f64).collect(),
        put_on_at: l.at("put_on_at").array().iter().map(Json::f64).collect(),
    };
    let c = l.at("caps");
    let caps = SharedCaps { stacks: c.at("stacks").usize(), active: c.at("active").usize(), taken_at: c.at("taken_at").usize(), put_on_at: c.at("put_on_at").usize() };
    (lane, caps)
}

fn item_flags(json: &Json, items: usize) -> Vec<bool> {
    let mut flags = vec![false; items];
    for item in indices(json) {
        flags[item] = true;
    }
    flags
}

/// The belts, lanes, traffics and pickup stocks, in the exporter's flat order
fn belts_of(json: &Json, items: usize) -> Belts {
    let belts = json
        .at("belts")
        .array()
        .iter()
        .map(|b| Belt {
            inventory: inventory(b.at("inventory"), true),
            withheld: item_flags(b.at("withheld"), items),
            refused: item_flags(b.at("refused"), items),
            lanes: indices(b.at("lanes")),
        })
        .collect();
    let lanes = json
        .at("lanes")
        .array()
        .iter()
        .map(|l| {
            let m = l.at("motion");
            Lane {
                item: l.at("item").usize(),
                stack_size: l.at("stack_size").f64(),
                shared: l.at("shared").usize(),
                motion: Motion { tracked: m.at("tracked").bool(), speed: m.at("speed").f64(), gap: m.at("gap").f64(), moving: m.at("moving").bool(), at: m.at("at").int() },
            }
        })
        .collect();
    let traffics = json
        .at("traffics")
        .array()
        .iter()
        .map(|t| Traffic {
            positions: t.at("positions").array().iter().map(Json::f64).collect(),
            tick: t.at("tick").int(),
            last_spot_units: t.at("last_spot_units").f64(),
            speed: t.at("speed").f64(),
            end_units: t.get("end_units").filter(|end| !end.is_null()).map(Json::f64),
            // older builds have no output belt drop
            output_drop: t.get("output_drop").and_then(|o| if o.is_null() { None } else { Some(o.int()) }),
        })
        .collect();
    let pair = |p: &Json| (p.array()[0].f64(), p.array()[1].f64());
    let stocks = json
        .at("stocks")
        .array()
        .iter()
        .map(|s| match s.at("kind").str() {
            "backpressure" => Stock::Backpressure {
                stock: s.at("stock").array().iter().map(pair).collect(),
                speed: s.at("speed").f64(),
                length: s.at("length").f64(),
                stack_size: s.at("stack_size").f64(),
                head_offset: s.at("head_offset").f64(),
                tick: s.at("tick").int(),
                last_take_tick: s.at("last_take_tick").f64(),
            },
            "moving" => Stock::Moving {
                remaining: s.at("remaining").array().iter().map(|e| (e.array()[0].int() as f64, e.array()[1].f64())).collect(),
                speed: s.at("speed").f64(),
                length: s.at("length").f64(),
                stack_size: s.at("stack_size").f64(),
                phase: s.at("phase").f64(),
                last_take_tick: s.at("last_take_tick").f64(),
            },
            "reach" => Stock::Reach { lane: s.at("lane").usize(), edge: s.at("edge").f64(), length: s.at("length").f64(), last_take_tick: s.at("last_take_tick").f64() },
            other => panic!("build description: a pickup stock '{other}'"),
        })
        .collect();
    let traffic_cap = json.at("traffic_cap").usize();
    let stock_caps = json.at("stocks").array().iter().map(|s| s.at("cap").usize()).collect();
    let (shared_lanes, shared_caps) = json.get("shared_lanes").map(|l| l.array().iter().map(shared_lane_of).unzip()).unwrap_or_default();
    let output_belt = json.get("output_belt").and_then(|o| if o.is_null() { None } else { Some(output_belt_of(o)) });
    Belts { belts, lanes, traffics, stocks, shared_lanes, traffic_cap, stock_caps, shared_caps, output_belt, arm_waits: None, drop_log: None }
}

/// The output belt run and its join model (the exporter's `outputBeltOf`)
fn output_belt_of(o: &Json) -> OutputBelt {
    let pair = |p: &Json| [p.array()[0].usize(), p.array()[1].usize()];
    let side = |s: &Json| match s.str() {
        "left" => 0,
        "right" => 1,
        other => panic!("build description: a splitter priority '{other}'"),
    };
    let opt = |j: &Json| if j.is_null() { None } else { Some(j.usize()) };
    OutputBelt {
        done: o.at("done").int(),
        next_id: o.at("next_id").int(),
        put: o.at("put").array().iter().map(|p| (p.array()[0].usize(), p.array()[1].int())).collect(),
        put_cap: o.at("put_cap").usize(),
        order: indices(o.at("order")),
        lines: o
            .at("lines")
            .array()
            .iter()
            .map(|l| JoinLine {
                length: l.at("length").int(),
                feeds: opt(l.at("feeds")),
                end: End::of_code(l.at("end").int()),
                side: if l.at("side").is_null() { None } else { Some((l.at("side").at("receiver").usize(), l.at("side").at("point").int())) },
                splitter_input: if l.at("splitter_input").is_null() {
                    None
                } else {
                    Some((l.at("splitter_input").at("splitter").usize(), l.at("splitter_input").at("lane").usize()))
                },
                ups: indices(l.at("ups")),
                senders: indices(l.at("senders")),
                stacks: l.at("stacks").array().iter().map(|s| JoinStack { id: s.array()[0].int(), position: s.array()[1].int() }).collect(),
                cap: l.at("cap").usize(),
            })
            .collect(),
        splitters: o
            .at("splitters")
            .array()
            .iter()
            .map(|s| JoinSplitter {
                inputs: [pair(s.at("inputs").at("left")), pair(s.at("inputs").at("right"))],
                outputs: [pair(s.at("outputs").at("left")), pair(s.at("outputs").at("right"))],
                input_priority: side(s.at("input_priority")),
                output_priority: side(s.at("output_priority")),
            })
            .collect(),
        drops: o.at("drops").array().iter().map(|d| (d.at("at").int(), d.at("line").usize(), d.at("spot").int())).collect(),
        // the description names no infinite end and holds no end change (the exporter refuses one pending)
        ends: Default::default(),
        // nor the hands' state (a described build's drops record none)
        hands: Default::default(),
    }
}

#[cfg(test)]
mod physical_slot_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filtered_cell_holding_a_larger_stack_leaves_the_insert_to_the_free_cell() {
        let mut world = world_from_text(include_str!("../../tests/fixtures/conflicting-slot-filter.json"));
        let container = &mut world.containers[0];
        container.insert(0, 1.0).unwrap();
        let ContainerKind::Slots { slots, .. } = &container.kind else { unreachable!() };
        let cells: Vec<_> = slots.iter().map(|s| (s.item, s.count)).collect();
        let totals = (container.current_quantity(0), container.current_quantity(1));
        assert_eq!((cells, totals), (vec![(Some(1), 2), (Some(0), 1)], (1.0, 2.0)));
    }

    #[test]
    fn physical_slot_hex_fields_admit_only_whole_counts_and_positive_stacks() {
        let hex = |n: f64| format!("0x{:016x}", n.to_bits());
        let read = |count: f64, stack: f64| {
            let shape = json!({"slots":[{"item":0,"count":hex(count)}],"stack_sizes":[hex(stack)]});
            physical_slots(&shape, |_| SlotFilter::Free)
        };
        for n in [0, 65_535, 65_536, 100_000, u32::MAX] {
            let (cells, sizes) = read(f64::from(n), f64::from(u32::MAX));
            assert_eq!(cells[0].count, n);
            assert_eq!(sizes, [u32::MAX]);
        }
        assert_eq!(f64::from(read(-0.0, 1.0).0[0].count).to_bits(), 0);
        for bad in [-1.0, 0.5, f64::from(u32::MAX) + 1.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
            assert!(std::panic::catch_unwind(|| read(bad, f64::from(u32::MAX))).is_err());
            assert!(std::panic::catch_unwind(|| read(0.0, bad)).is_err());
        }
        assert!(std::panic::catch_unwind(|| read(0.0, 0.0)).is_err());
        assert!(std::panic::catch_unwind(|| read(2.0, 1.0)).is_err());
    }
}
