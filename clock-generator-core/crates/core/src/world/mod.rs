//! The world of one run: a port of the TypeScript engine's subset that a chest-fed electric machine runs
//! through. Each function names the TypeScript it mirrors (files under clock-generator/src/simulation unless named);
//! the order of every step and every double operation is the TypeScript's.
#![forbid(unsafe_code)]

mod container;
pub(crate) mod clone_bytes;
pub(crate) mod control;
mod drill;
pub(crate) mod inserter;
mod machine;

pub use container::{Container, ContainerKind, OwnSlot, SlotCell, SlotFilter};
pub use control::{
    clock_ask, next_change_after, next_due, Base, ClockMemo, Control, ControlKind, FloatClock, MachineInput,
    Node, NodeMemo,
};
pub(crate) use drill::advance_bar;
pub use drill::{Drill, SuppliedBurner, DRILL_DISABLED_BY_CONTROL_BEHAVIOR, DRILL_WAITING_FOR_SPACE, DRILL_WORKING};
pub use inserter::{
    hand_reason, inserter_end_of_tick, phase_rule, phase_step, shown_state, sleep_reason, Drop, Env,
    Inserter, InserterPhase, Pickup, SleepReason, Transition, DISABLED, DROP, IDLE, PICKUP, SWING, TARGET_FULL,
    WAITING_FOR_SINK,
};
pub use machine::{
    Burner, ByProduct, CraftNeed, FluidByproduct, InputView, InvKind, Machine, MachineStatus, OutputView, Slot, FULL_OUTPUT, ITEM_INGREDIENT_SHORTAGE,
    NO_FUEL, WORKING,
};

pub(crate) use inserter::{drop_drop, pickup_pickup};
mod inventory;
pub(crate) mod update;
pub(crate) mod belts;
pub(crate) mod repeat_key;
pub(crate) mod scheduling;
pub(crate) mod silo;
#[cfg(feature = "wakecount")]
pub(crate) mod wakecount;

pub use inventory::{Inventory, Item};
pub use update::{MachineSeal, WakeTable};
pub use crate::recording::transfers::{Leads, TransferRecord, Transfers};
use crate::belts::Belts;
use crate::scheduling::Scheduling;

/// Where a machine places its results (Placement's target): a machine through its placement port
/// (machine-placement-port.ts: per result, the inventory and the stop a placer fills the ingredient to, None for an item
/// it does not craft with) or a container through its own port
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Target {
    Machine { machine: usize, inputs: Vec<Option<(InvKind, f64)>> },
    /// `trunk_only`: nothing goes into the own slots of a car or a tank. So for a machine at both and for a drill at a tank:
    /// what the game does there is not recorded
    Container { container: usize, trunk_only: bool },
    Belt { belt: usize, lane: usize, spot: f64, stack: f64 },
}

/// The world of one run (world.ts World, with the context's lists)
#[derive(Debug, Clone)]
pub struct World {
    pub tick: i64,
    pub items: Vec<crate::ItemRef>,
    pub containers: Vec<Container>,
    pub machines: Vec<Machine>,
    /// The connected pools that supply stock-driven casters.
    pub(crate) casting: Option<crate::fluid::pacing::CastingStock>,
    /// In the context's order (the state key's)
    pub inserters: Vec<Inserter>,
    /// World.inserters: takers first, the order of the tick observers and Wakes
    pub world_inserter_order: Vec<usize>,
    /// World.drills, in the state registry's order
    pub drills: Vec<Drill>,
    pub sched: Scheduling,
    pub belts: Belts,
    /// Entry closes and opens of shared lanes, (tick, lane, open), applied after the tick they name
    pub disturb: Vec<(i64, usize, bool)>,
    /// The pickups counted from the take, where a run counts them (execution/run.rs)
    pub leads: Option<Leads>,
    /// The transfers the run's history records, where a run counts them (execution/run.rs)
    pub transfers: Option<Transfers>,
    /// The state transitions the run's history records, where the run asks for them (recording/states.rs)
    pub states: Option<crate::states::States>,
    /// What the lanes verdict reads of a run of the copies, where the run asks for it (recording/copies.rs)
    pub copies_record: Option<Box<crate::copies_record::CopiesRecord>>,
    /// What the lane check's run of one copy alone reads, where the run asks for it (recording/drops.rs)
    pub drops_record: Option<Box<crate::drops_record::DropsRecord>>,
    pub timetable: Option<Vec<crate::timetable::Record>>,
    /// The wake list's due ticks (a cache, not state)
    pub wakes: WakeTable,
}

#[cfg(test)]
mod machine_pass_tests;

#[cfg(test)]
mod machine_visit_tests;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    mod part_hand;
    mod physical_slots;

    pub(super) fn game_clock(window_cycle_ticks: i64, starts: Vec<i64>, ends: Vec<i64>, offset: i64) -> Control {
        Control {
            is_game_clock: true,
            looks_ahead: true,
            decider_build_order: None,
            kind: ControlKind::Clock { window_cycle_ticks, scale: 1, starts, ends, offset, dark_until: 0, memo: ClockMemo::default() },
        }
    }

    fn fixture_world(config: serde_json::Value) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        let config = config_of_value(config).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::builtin();
        world_of(&build_of(&config, &data).unwrap(), &data, &radius, false).unwrap().0
    }

    /// A machine whose seeds fill their stack holds a finished craft and sleeps until the seed arm's window. With the feature
    /// `wakecheck` every tick compares the sleeping machine with a whole visit
    #[test]
    fn a_held_by_product_craft_sleeps_until_its_hand_comes() {
        let ref_of = |item: &str| serde_json::json!({"name": item, "quality": "normal"});
        let void = |id: u32| serde_json::json!({"id": id, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true});
        let source = serde_json::json!({"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": ref_of("jellynut"), "request_count": 200}]});
        let arm = |id: u32, from: &serde_json::Value, to: &serde_json::Value, item: &str| {
            serde_json::json!({"id": id, "source": from, "sink": to, "stack_size": 16, "filters": [ref_of(item)]})
        };
        let (machine, at) = (serde_json::json!({"type": "machine", "id": 1}), |id: u32| serde_json::json!({"type": "chest", "id": id}));
        let mut world = fixture_world(serde_json::json!({
            "setpoint": {"item": {"name": "jelly", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "jellynut-processing", "quality": "normal"}, "crafting_speed": 12, "productivity": 50}],
            "chests": [source, void(2), void(3)], "belts": [],
            "inserters": [arm(1, &at(1), &machine, "jellynut"), arm(2, &machine, &at(2), "jelly"), arm(3, &machine, &at(3), "jellynut-seed")],
        }));
        let seed = world.items.iter().position(|i| i.name == "jellynut-seed").unwrap();
        for arm in &mut world.inserters {
            let takes_seeds = matches!(&arm.pickup, Pickup::Machine { offered, .. } if offered.contains(&seed));
            let control = if takes_seeds { game_clock(20_000, vec![15_000], vec![15_050], 0) } else { Control::always() };
            crate::run::use_control(arm, control, false);
        }
        let jelly = world.items.iter().position(|i| i.name == "jelly").unwrap();
        let jelly_arm = world.inserters.iter().position(|a| matches!(&a.pickup, Pickup::Machine { offered, .. } if offered.contains(&jelly))).unwrap();
        let (mut held_ticks, mut held_before, mut let_out) = (0, false, 0);
        for tick in 1..=20_000 {
            let (seeds, jelly_arm_slept) = (world.machines[0].inventory.get(seed), !world.sched.nodes[world.sched.member_of[jelly_arm]].active);
            world.run_tick().unwrap();
            let m = &world.machines[0];
            if held_before && !m.holds_products() {
                // the craft comes out in the tick of the seed take and wakes the arm that waits for its jelly
                assert!(m.inventory.get(seed) < seeds && jelly_arm_slept, "tick {tick}");
                assert!(world.sched.nodes[world.sched.member_of[jelly_arm]].active, "tick {tick}: the jelly wakes its arm");
                let_out += 1;
            }
            assert!(m.inventory.get(seed) <= 10.0);
            if m.holds_products() {
                assert_eq!(m.pending_output, 4.0, "tick {tick}");
                // the visit that finished the craft began as a working one
                assert!(!held_before || m.status == MachineStatus::FullOutput, "tick {tick}");
                held_ticks += 1;
            }
            held_before = m.holds_products();
            if tick == 14_900 {
                assert!(m.holds_products() && m.inventory.get(seed) == 10.0);
            }
            if tick == 15_200 {
                assert!(!m.holds_products() && m.inventory.get(seed) < 10.0, "the hand let the craft out");
            }
        }
        assert!(held_ticks > 3000 && let_out > 0, "{held_ticks}, let out {let_out}");
    }

    #[test]
    fn ore_melting_pays_fluid_on_completion_and_stops_without_inputs() {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        let config = config_of_value(serde_json::json!({
            "setpoint": {"item": {"name": "molten-iron", "quality": "normal"},"items_per_second":75,"copies":1},
            "machines": [{"id":1,"recipe":{"name": "iron-ore-melting", "quality": "normal"},"prototype":"foundry","crafting_speed":4,"productivity":50}],
            "inserters": [],
            "belts": []
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let world = build_of(&config, &data)
            .and_then(|build| world_of(&build, &data, &RadiusTable::builtin(), false))
            .map(|(world, _)| world);
        assert!(world.is_ok(), "ore melting world refused: {:?}", world.err());
        let mut world = world.unwrap();
        let ore = world.items.iter().position(|item| item.name == "iron-ore").unwrap();
        let calcite = world.items.iter().position(|item| item.name == "calcite").unwrap();
        let m = &mut world.machines[0];
        let mut sched = no_scheduling();
        for _ in 0..480 { m.work(&mut sched); }
        assert_eq!(m.total_crafted, 0.0);
        m.inventory.add(ore, 50.0);
        m.inventory.add(calcite, 1.0);
        for _ in 0..479 { m.work(&mut sched); }
        assert_eq!(m.total_crafted, 0.0);
        // Progress is accumulated in seconds. Check both ticks at the floating-point boundary.
        for _ in 0..2 {
            m.work(&mut sched);
            assert_eq!(m.total_crafted, if m.craft_count == 0 { 0.0 } else { 500.0 });
        }
        assert_eq!(m.total_crafted, 500.0);
        for _ in 0..480 { m.work(&mut sched); }
        assert_eq!(m.total_crafted, 500.0);
        m.inventory.add(ore, 50.0);
        m.inventory.add(calcite, 1.0);
        for _ in 0..481 { m.work(&mut sched); }
        assert_eq!(m.total_crafted, 1500.0);
    }

    #[test]
    fn lava_fluid_payouts_stop_when_the_stone_outlet_closes_and_resume_when_it_opens() {
        use serde_json::json;
        let config = json!({
            "setpoint": {"item": {"name": "molten-iron", "quality": "normal"},"items_per_second":37.5,"copies":1},
            "machines": [{"id":1,"recipe":{"name": "molten-iron-from-lava", "quality": "normal"},"prototype":"foundry","crafting_speed":4,"productivity":50}],
            "chests": [
                {"id":1,"type":"infinity-chest","item_filter":[{"item_name": {"name": "calcite", "quality": "normal"},"request_count":10}]},
                {"id":2,"type":"infinity-chest","item_filter":[],"remove_unfiltered_items":true}
            ],
            "inserters": [
                {"id":1,"prototype":"bulk-inserter","quality":"normal","stack_size":1,"source":{"type":"chest","id":1},"sink":{"type":"machine","id":1}},
                {"id":2,"prototype":"bulk-inserter","quality":"normal","stack_size":5,"source":{"type":"machine","id":1},"sink":{"type":"chest","id":2}}
            ],
            "belts":[]
        });
        let mut world = fixture_world(config);
        let stone = world.items.iter().position(|item| item.name == "stone").unwrap();
        let mut stock = crate::stock::Stock::of(&world, None).unwrap();
        assert!(stock.machines[0].fluid_produced.is_some(), "the lava foundry must track its molten iron");
        let calcite = world.items.iter().position(|item| item.name == "calcite").unwrap();
        let taker = world.inserters.iter().position(|inserter| inserter.items.contains(&stone)).unwrap();
        world.inserters[taker].control = game_clock(30_000, vec![12_000], vec![29_999], 0);
        let advance = |world: &mut World, stock: &mut crate::stock::Stock, ticks| {
            for _ in 0..ticks {
                world.run_tick().unwrap();
                stock.record(world);
            }
        };
        let fluid = |stock: &crate::stock::Stock| stock.machines[0].fluid_produced.as_ref().unwrap().last().unwrap();
        advance(&mut world, &mut stock, 8_000);
        let machine = &world.machines[0];
        assert!(machine.output_blocked());
        assert!(machine.inventory.get(stone) > 0.0);
        assert!(world.containers[0].inventory.get(calcite) > 0.0);
        assert_eq!(stock.machines[0].outputs.len(), 1);
        assert_eq!(world.inserters[taker].items_dropped, 0.0);
        assert!(fluid(&stock) >= 750.0);
        let stopped = (machine.crafts_started, fluid(&stock), machine.inventory.get(stone));
        advance(&mut world, &mut stock, 1_200);
        let machine = &world.machines[0];
        assert_eq!((machine.crafts_started, fluid(&stock), machine.inventory.get(stone)), stopped);
        advance(&mut world, &mut stock, 3_500);
        assert!(world.inserters[taker].items_dropped > 0.0);
        assert!(world.machines[0].crafts_started > stopped.0);
        assert!(fluid(&stock) > stopped.1);
    }

    pub(crate) fn belt_machine(recipe: &str, stack_size: u8) -> World {
        fixture_world(serde_json::json!({
            "setpoint":{"item":crate::ItemRef::normal(recipe),"items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":{"name": recipe, "quality": "normal"},"crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient": {"name": "iron-plate", "quality": "normal"},"stack_size":4,"lane_end":{"kind":"dead_end"}},{"ingredient": null,"stack_size":4}]},
                     {"id":2,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient":crate::ItemRef::normal(recipe),"stack_size":4},{"ingredient":crate::ItemRef::normal(recipe),"stack_size":4}]}],
            "inserters":[{"id":1,"source":{"type":"belt","id":1,"pickup_length":1},"sink":{"type":"machine","id":1},
                          "stack_size":stack_size,"filters": [{"name": "iron-plate", "quality": "normal"}]},
                         {"id":2,"source":{"type":"machine","id":1},"sink":{"type":"belt","id":2},
                          "stack_size":16,"filters":[crate::ItemRef::normal(recipe)]}]
        }))
    }

    #[test]
    fn swapping_control_mid_pickup_retains_the_hand_arm_and_lane_stock() {
        let raw = include_str!("../../../../../clock-generator/tests/game/mechanics/belt-pickup/fixtures/different-items/config.json");
        let mut config: serde_json::Value = serde_json::from_str(raw).unwrap();
        config.as_object_mut().unwrap().remove("format"); // the file loader strips the envelope field
        let mut w = fixture_world(config);
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        while w.tick < 600 && (w.inserters[k].status != InserterPhase::Pickup || w.inserters[k].held.is_none()) { w.run_tick().unwrap(); }
        let ins = &mut w.inserters[k];
        assert_eq!(ins.status, InserterPhase::Pickup);
        let held = ins.held.expect("a hand in pickup");
        let arm = ins.arm.as_ref().expect("the pickup arm");
        let position = (arm.extension, arm.radius, arm.last_move_tick);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        let lanes = stocks.clone();
        let before: Vec<_> = lanes.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect();
        ins.pickup_ticks = 3;
        ins.window_opened = true;
        ins.ticks_in_pickup = 4;
        ins.belt_grab_decided = false;
        ins.drop_ticks = 5;
        ins.saw_sink_blocked = true;
        ins.window_opens = true;
        ins.swing_entered_tick = Some(7);
        ins.swing_from = Some(InserterPhase::Pickup);
        crate::run::use_control(ins, Control::always(), false);
        assert_eq!((ins.phase, ins.status, ins.held), (InserterPhase::Idle, InserterPhase::Pickup, Some(held)));
        assert!(ins.after_swap && ins.belt_grab_decided);
        assert_eq!((ins.pickup_ticks, ins.ticks_in_pickup, ins.drop_ticks), (0,0,0));
        assert!(!ins.window_opened && !ins.saw_sink_blocked && !ins.window_opens);
        assert_eq!((ins.swing_entered_tick, ins.swing_from), (None,None));
        let arm = ins.arm.as_ref().unwrap();
        assert_eq!((arm.extension, arm.radius, arm.last_move_tick), position);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        assert_eq!(stocks, &lanes);
        assert_eq!(stocks.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect::<Vec<_>>(), before);
    }

    /// The 2.1.21 machine-unblock cases from hand.test.ts. Each call asks the idle rule again, keeping its
    /// scratch as in the original observation: the preceding machine tick and the earlier taker's update
    /// are supplied explicitly, so neither a subsequent phase nor an extra world tick moves the observation.
    pub(super) fn clearing_a_machine(from_belt: bool) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use serde_json::json;
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "transport-belt", "quality": "normal"},"items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":{"name": "iron-gear-wheel", "quality": "normal"},"crafting_speed":1,"productivity":0},
                        {"id":2,"recipe":{"name": "transport-belt", "quality": "normal"},"crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                "lanes":[{"ingredient": {"name": "iron-gear-wheel", "quality": "normal"},"stack_size":4,"lane_end":{"kind":"dead_end"}},{"ingredient": null,"stack_size":4}]}],
            "inserters":[{"id":1,"source":{"type": if from_belt {"belt"} else {"machine"},"id":1},
                "sink":{"type":"machine","id":2},"stack_size":16,"filters": [{"name": "iron-gear-wheel", "quality": "normal"}]}]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::builtin();
        let build = build_of(&config, &data).unwrap();
        let mut w = world_of(&build, &data, &radius, false).unwrap().0;
        let gear = w.machines[0].output_item.unwrap();
        w.machines[0].inventory.set(gear, 50.0);
        w.inserters[0].notification_scheduling = false;
        w
    }

    /// The wake list's write count: every add, set and remove counts one, whatever it writes; a
    /// constant inventory's writes count none
    #[test]
    fn every_write_of_an_inventory_is_counted() {
        let mut a = Inventory { records: vec![], constant: false, writes: 0 };
        a.add(0, 2.0);
        a.add(0, 0.0);
        a.set(1, 0.0);
        a.remove(0, 0.0);
        a.remove(0, 2.0);
        assert_eq!(a.writes, 5);
        let mut c = Inventory { records: vec![(0, 5.0)], constant: true, writes: 0 };
        c.add(0, 1.0);
        c.set(0, 1.0);
        c.remove(0, 1.0);
        assert_eq!((c.writes, c.get(0)), (0, 5.0));
    }

    /// A machine asleep: one short of its ingredients, after one visit that wrote nothing it sleeps (its seal is kept);
    /// a hand's write into its inventory wakes it, and its next visit starts the craft as the full walk does
    #[test]
    fn a_machine_sleeps_until_its_inventory_is_written() {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory.set(0, 1.0);
        let mut world = world_of(vec![m], vec![]);
        world.run_tick().unwrap();
        world.run_tick().unwrap();
        assert!(world.wakes.machines[0].is_some(), "a machine short of its ingredients sleeps");
        assert_eq!(world.machines[0].status, MachineStatus::ItemIngredientShortage);
        world.run_tick().unwrap();
        assert_eq!(world.machines[0].status, MachineStatus::ItemIngredientShortage);
        world.machines[0].inventory.add(0, 1.0);
        world.run_tick().unwrap();
        assert_eq!(world.machines[0].status, MachineStatus::Working);
        assert!(world.wakes.machines[0].is_none());
    }

    /// A run of the copies with no taker (the reference run of `judgedOnOutputBelt`, shared-lane-verdict.ts 1156):
    /// `copiesRunOf` reads its ticker's tick, the last tick run; `copyLaneTakes`' `last_tick`, the takers' latest, is 0
    #[test]
    fn a_copies_record_with_no_taker_keeps_the_runs_last_tick() {
        let mut world = world_of(vec![], vec![]);
        world.copies_record = Some(Box::new(crate::copies_record::CopiesRecord::ticker_only()));
        for _ in 0..7 {
            world.run_tick().unwrap();
        }
        let record = world.copies_record.take().unwrap();
        let value = serde_json::to_value(record.member(&world.items, Default::default())).unwrap();
        assert_eq!((value["last_tick"].as_i64(), value["run_last_tick"].as_i64()), (Some(0), Some(7)));
        assert_eq!(world.tick, 7);
    }

    /// A world can be shared between threads: no cache in it needs a shared write
    #[test]
    fn a_world_can_be_shared_between_threads() {
        fn shared<T: Send + Sync>() {}
        shared::<World>();
    }

    pub(super) fn electric_machine() -> Machine {
        Machine {
            bonus_margin: None,
            inventory: Inventory { records: vec![(1, 0.0), (0, 0.0), (2, 0.0)], constant: false, writes: 0 },
            fuel_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            self_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            seconds: 0.0, craft_count: 0, crafts_emptied: 0, crafts_started: 0, total_crafted: 0.0, status: MachineStatus::ItemIngredientShortage,
            recipe_seconds: 10.0, crafting_speed: 90.372, powered_share: 1.0, burner: None,
            craft_needs: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            craft_takes: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            craft_held: false, pending_output: 0.0, products_finished: 0, bonus_progress: 0.0, carry: vec![-1.0], output_item: Some(2), output_near: 2, output_amount: 1.0,
            output_stack_size: 100.0, amount_per_bonus: 1.0, bonus_per_craft: 3.0, ingredients_blocked_at: 12.0,
            output_by_chance: None, places_results: false, discards_overflow: false, results: vec![(2, 100.0)], by_products: vec![], fluid_byproduct: None, casting_input: None,
            target: None, counts_own_output: false,
            inputs: vec![InputView { item: 1, limit: 240.0, self_kept: false, near: 0 }, InputView { item: 0, limit: 24.0, self_kept: false, near: 0 }],
            output_views: vec![OutputView { item: 2, blocked_at: 12.0, near: 2 }], slots: vec![Slot::Ingredient(0), Slot::Ingredient(1)], slot_of: vec![(1, 0), (0, 1)], self_ingredients: vec![],
            output_blocked_after_last_tick: false, finished_craft_in_last_tick: false, started_craft_in_last_tick: false,
            window_opening_take_decider: None, crafts_seen: 0, starts_seen: 0, results_placed: 0.0,
            input_subscribers: vec![], output_subscribers: vec![],
        }
    }

    pub(super) fn no_scheduling() -> Scheduling {
        Scheduling::new(vec![], 0, 0, &[], 0, false, false)
    }

    // ---- mirrored from src/simulation/components/energy.test.ts ("BurnerEnergy") ----
    // a tick of work takes 1/120 MJ (in joules here); a nutrient (item 3) is 2 MJ. The crafting's answers: a craft underway keeps the
    // machine working; with none underway and no ingredients it does not
    pub(super) const PER_TICK: f64 = 1e6 / 120.0;
    pub(super) const BUFFER_TICKS: f64 = 16.0 / 15.0;

    pub(super) fn burner_machine(nutrients: f64) -> Machine {
        let mut m = electric_machine();
        m.fuel_inventory.add(3, nutrients);
        m.burner = Some(Burner {
            energy_remaining_j: 0.0, energy_buffer_j: 0.0, fuel_taken: 0.0, fuel_put_in: 0.0, fuel_item: 3, fuel_value_j: 2e6,
            energy_per_tick: PER_TICK, buffer_ticks: BUFFER_TICKS, fuel_limit: 2.0,
        });
        m
    }

    pub(super) fn keeps_working(m: &mut Machine, keeps: bool) {
        m.seconds = if keeps { 1.0 } else { 0.0 };
    }

    /// iron gear wheels: 2 plates a craft, 0.5 s (items 0 plate, 1 gear); the bar fed productivity / 100 a craft
    pub(super) fn gear_machine(crafting_speed: f64, productivity: f64) -> Machine {
        let mut m = electric_machine();
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 };
        m.recipe_seconds = 0.5;
        m.crafting_speed = crafting_speed;
        m.craft_needs = vec![CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }];
        m.craft_takes = m.craft_needs.clone();
        m.output_item = Some(1);
        m.bonus_per_craft = productivity / 100.0;
        m.inputs = vec![InputView { item: 0, limit: 4.0, self_kept: false, near: 0 }];
        m.output_views = vec![OutputView { item: 1, blocked_at: 6.0, near: 1 }];
        m.slots = vec![Slot::Ingredient(0)];
        m.slot_of = vec![(0, 0)];
        m
    }

    // ---- mirrored from container-storage.test.ts and placement.test.ts ----

    pub(super) fn buffer_chest(capacity: f64) -> Container {
        Container { kind: ContainerKind::Single { item: 0, capacity }, inventory: Inventory { records: vec![(0, 0.0)], constant: false, writes: 0 }, withheld: vec![], refused: vec![] }
    }

    pub(super) fn slot_chest(slots: Vec<(Option<Item>, f64)>) -> Container {
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: slots.iter().map(|&(item, count)| SlotCell { filter: SlotFilter::Free, item, count: SlotCell::count_of(count).unwrap() }).collect(),
                stack_sizes: vec![50, 50],
                put_in: vec![],
                gives: vec![],
                own: vec![],
            },
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        for (item, count) in slots {
            if let Some(item) = item {
                chest.inventory.add(item, count);
            }
        }
        chest
    }

    /// A machine places into a slot chest as far as its slots have room for the item (`SlotStorage.accepts`,
    /// slot-storage.ts 66-68): the room of the item, not of the chest
    #[test]
    fn places_into_a_slot_chest_by_the_room_of_its_slots() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 70.0);
        source.results = vec![(1, 50.0)];
        source.target = Some(Target::Container { container: 0, trunk_only: true });
        let mut world = world_of(vec![source], vec![slot_chest(vec![(Some(1), 30.0), (None, 0.0)])]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.containers[0].inventory.get(1), world.machines[0].results_placed), (0.0, 100.0, 70.0));
        world.machines[0].inventory.add(1, 5.0);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (5.0, 70.0));
    }

    #[test]
    fn repeat_key_relations_keep_numeric_order_and_control_projections() {
        use std::hash::{DefaultHasher, Hash, Hasher};

        let relation = |mut a: World, mut b: World, fill: bool, equal: bool| {
            let mut left = Default::default();
            let mut right = Default::default();
            crate::keys::key_into(&mut a, fill, &mut left).unwrap();
            crate::keys::key_into(&mut b, fill, &mut right).unwrap();
            assert_eq!(left == right, equal);
            if equal {
                let (mut x, mut y) = (DefaultHasher::new(), DefaultHasher::new());
                left.hash(&mut x);
                right.hash(&mut y);
                assert_eq!(x.finish(), y.finish());
            }
        };
        let sample = |pending, bar, inventory, self_inventory| {
            let mut m = gear_machine(1.0, 0.0);
            m.pending_output = pending;
            m.bonus_progress = bar;
            m.inventory.records = inventory;
            m.self_inventory.records = self_inventory;
            world_of(vec![m], vec![])
        };
        let plain = |x| sample(x, 0.0, vec![], vec![]);
        relation(plain(-0.0), plain(0.0), true, true);
        relation(plain(f64::NAN), plain(f64::from_bits(0x7ff8_0000_0000_0031)), false, true);
        relation(plain(f64::NAN), plain(f64::INFINITY), false, false);
        relation(plain(f64::NEG_INFINITY), plain(f64::INFINITY), false, false);
        let quantity = |x| sample(0.0, 0.0, vec![(0, x)], vec![]);
        relation(quantity(f64::NEG_INFINITY), quantity(f64::NAN), false, true);
        relation(quantity(f64::INFINITY), quantity(f64::NEG_INFINITY), true, true);
        let bar = |x| sample(0.0, x, vec![], vec![]);
        relation(bar(0.0), bar(0.49e-9), false, true);
        relation(bar(0.0), bar(0.51e-9), false, false);
        let items = vec![(0, 0.0), (1, 9.0)];
        let reversed = vec![(1, 9.0), (0, 0.0)];
        let inventory = |v| sample(0.0, 0.0, v, vec![]);
        relation(inventory(items.clone()), inventory(reversed.clone()), false, true);
        relation(inventory(items.clone()), inventory(vec![(1, 9.0)]), false, false);
        let self_inventory = |v| sample(0.0, 0.0, vec![], v);
        relation(self_inventory(items), self_inventory(reversed), false, false);
        let controlled = |latched, span| {
            let mut world = belt_machine("iron-gear-wheel", 16);
            world.inserters[0].control.kind = ControlKind::Planned(vec![
                Node::All(vec![1, 4]), Node::Latched { latched, base: 2, release: 3 },
                Node::Fixed(true), Node::Fixed(false),
                Node::SpanBudget { items: 1.0, span_ticks: 1.0, exact_span: None, slack: 0.0, span: Some(span), allowed: 0.0, start: 0 },
            ]);
            world
        };
        relation(controlled(false, 4.0), controlled(true, 244.0), true, true);
        relation(controlled(false, 4.0), controlled(true, 4.0), false, false);
        relation(controlled(false, 4.0), controlled(false, 244.0), false, false);
    }

    /// The key splits states the totals do not: two slot layouts of the same 60 items (slotKey), two carries of a
    /// machine otherwise alike; the same layout and carry give the same key
    #[test]
    fn the_key_holds_the_slot_layout_and_the_carry() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let mut a = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        let mut b = world_of(vec![], vec![slot_chest(vec![(Some(0), 10.0), (Some(0), 50.0), (None, 0.0)])]);
        let mut c = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        assert_eq!(a.containers[0].inventory.get(0), b.containers[0].inventory.get(0));
        assert_ne!(key(&mut a), key(&mut b));
        assert_eq!(key(&mut a), key(&mut c));
        let carrying = |carry: f64| {
            let mut m = gear_machine(1.0, 0.0);
            m.carry = vec![carry];
            world_of(vec![m], vec![])
        };
        assert_ne!(key(&mut carrying(0.25)), key(&mut carrying(0.5)));
        assert_eq!(key(&mut carrying(0.25)), key(&mut carrying(0.25)));
    }

    /// A rocket silo's key, as the TypeScript gives it: no slot and one emptied slot key alike (`slotKey` "" both, the totals `[["lithium",0]]`
    /// both); two emptied slots key apart from one ("|")
    #[test]
    fn a_silo_keys_no_slot_as_one_empty_slot() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let silo = || Container {
            kind: ContainerKind::Weight(crate::silo::WeightSlots {
                slots: vec![],
                stack_sizes: vec![50, 100],
                weights: vec![Some(2500.0 * 65536.0), Some(1000.0 * 65536.0)],
                lift: 1_000_000.0 * 65536.0,
                used: 0.0,
                put_in: vec![0, 1],
                gives: vec![0, 1],
                slot_cap: 0,
            }),
            inventory: Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        let mut new = world_of(vec![], vec![silo()]);
        let mut one_empty = world_of(vec![], vec![silo()]);
        one_empty.containers[0].insert(0, 10.0).unwrap();
        one_empty.containers[0].take(0, 10.0).unwrap();
        let mut two_empty = world_of(vec![], vec![silo()]);
        two_empty.containers[0].insert(1, 10.0).unwrap();
        two_empty.containers[0].insert(0, 10.0).unwrap();
        two_empty.containers[0].take(0, 10.0).unwrap();
        two_empty.containers[0].take(1, 10.0).unwrap();
        let ContainerKind::Weight(w) = &two_empty.containers[0].kind else { unreachable!() };
        assert_eq!(w.slots.len(), 2);
        assert_eq!(key(&mut new), key(&mut one_empty));
        assert_ne!(key(&mut one_empty), key(&mut two_empty));
    }

    pub(super) fn world_of(machines: Vec<Machine>, containers: Vec<Container>) -> World {
        World {
            casting: None,
            tick: 0, items: vec![], containers, machines, inserters: vec![], world_inserter_order: vec![], drills: vec![],
            sched: no_scheduling(), belts: Belts::default(), disturb: vec![], leads: None, transfers: None, states: None, copies_record: None,
            drops_record: None,
        timetable: None,
            wakes: WakeTable::default(),
        }
    }

    /// "places what waits at its source as far as the target accepts it, and counts what it placed": into a machine up to
    /// the stop; at the stop nothing more goes in
    #[test]
    fn ts_places_into_a_machine_up_to_the_stop() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 30.0);
        source.target = Some(Target::Machine { machine: 1, inputs: vec![Some((InvKind::Inventory, 64.0))] });
        source.results = vec![(1, 200.0)];
        let mut target = gear_machine(1.0, 0.0);
        target.inventory.add(1, 52.0);
        let mut world = world_of(vec![source, target], vec![]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[1].inventory.get(1), world.machines[0].results_placed), (18.0, 64.0, 12.0));
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (18.0, 12.0));
    }

    /// "places into a container through its drop port, each result in its order, as far as it has room"; "places nothing
    /// without a target"
    #[test]
    fn ts_places_into_a_container_as_far_as_it_has_room() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(0, 7.0);
        source.results = vec![(0, 200.0), (1, 200.0)];
        source.target = Some(Target::Container { container: 0, trunk_only: true });
        let mut world = world_of(vec![source], vec![buffer_chest(5.0)]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(0), world.containers[0].inventory.get(0), world.machines[0].results_placed), (2.0, 5.0, 5.0));
        world.machines[0].target = None;
        world.place(0).unwrap();
        assert_eq!(world.machines[0].inventory.get(0), 2.0);
    }

    #[test]
    fn the_output_block_stops_the_inserters_not_the_craft() {
        let mut m = electric_machine();
        m.inventory.add(2, 12.0);
        assert!(m.output_blocked());
        assert!(m.blocked_at(0) && m.blocked_at(1) && m.takes_nothing());
        m.inventory.add(1, 40.0);
        m.inventory.add(0, 4.0);
        assert_eq!(m.status_rule(), MachineStatus::Working);
    }
}
