use super::{EventKind, Flow, FreeCaster, Participant, Stock, Timeline, downstream_capacity, exact};
use crate::fluid::{InputPort, Machine, MachineState, OutputPort, Pool, Quota, Volume};
use crate::fraction::{Exact, Fraction};

fn volume(id: &str, amount: i64) -> Volume {
    Volume { id: id.into(), amount: Some(Fraction::whole(amount)) }
}

fn pool(consumers: usize, producers: usize) -> Pool {
    let boxes = (0..producers).map(|i| volume(&format!("output:{i}"), 2_250))
        .chain((0..consumers).map(|i| volume(&format!("input:{i}"), 220)))
        .collect();
    Pool {
        id: "pool".into(), fluid: "molten-iron".into(), opening: Fraction::whole(0),
        boxes, segments: vec![volume("pipe", 100)],
    }
}

fn producer(i: usize) -> Machine {
    Machine {
        id: format!("machine:{i}"),
        productivity: Fraction::of(1.0, 2.0).unwrap(),
        inputs: Vec::new(),
        outputs: vec![OutputPort {
            pool: "pool".into(), box_id: format!("output:{i}"), fluid: "molten-iron".into(),
            ordinary: Fraction::whole(500), bonus: Fraction::whole(500),
        }],
        quota: Quota { ordinary: 0, bonus: 0, start_limit: 0, completion_limit: 0 },
        opening: MachineState::default(),
    }
}

fn timeline() -> Timeline {
    let mut stock = Stock::new(downstream_capacity(&pool(1, 1), &[producer(0)]).unwrap());
    stock.allowance = Exact::from(20_u32);
    let machines = vec![
        Some(Participant { live_pickup: false, pool: 0, flow: Flow::Producer {
            ordinary: Exact::from(500_u32), bonus: Exact::from(500_u32), limit: Exact::from(1_000_u32),
        } }),
        Some(Participant { live_pickup: false, pool: 0, flow: Flow::Consumer { draw: Exact::from(20_u32), free: None } }),
    ];
    Timeline {
        tick: 0, current_machine: None, machines, pools: vec![stock],
        events: Vec::new(), hands: vec![Default::default()],
    }
}

fn pay(timeline: &mut Timeline, ordinary: u32, bonus: bool) {
    timeline.visit_machine(0);
    for _ in 0..ordinary {
        timeline.craft(EventKind::OrdinaryPayout);
    }
    if bonus {
        timeline.craft(EventKind::BonusPayout);
    }
}

fn draw(timeline: &mut Timeline, crafts: u32) {
    timeline.visit_machine(1);
    for _ in 0..crafts {
        timeline.craft(EventKind::Start);
    }
}

// Pay 1,500, draw down to the chosen stock, then drain after the hand's delivery.
fn at_stock(draws: u32) -> Timeline {
    let mut t = timeline();
    t.begin_tick();
    pay(&mut t, 2, true);
    draw(&mut t, draws);
    t
}

#[test]
fn refuses_a_pickup_at_downstream_capacity_plus_the_limit() {
    let mut t = at_stock(9); // 1,320
    t.pickup(0, 0);
    t.drop_hand(0, 0);
    draw(&mut t, 66);
    assert!(!t.deliveries_fit());
}

#[test]
fn one_late_draw_refuses_a_pickup_twenty_below_the_limit() {
    let mut t = at_stock(10); // 1,300, or 980 in the box
    t.pickup(0, 0);
    t.drop_hand(0, 0);
    draw(&mut t, 65);
    assert!(!t.deliveries_fit());
}

fn pickup_after_caster_wait(period: u32) -> Timeline {
    let mut t = at_stock(10); // 980 in the box. There are 75 caster starts in the repeat.
    let Flow::Consumer { free, .. } = &mut t.machines[1].as_mut().unwrap().flow else {
        unreachable!();
    };
    *free = Some(FreeCaster { ticks_per_craft: 48.0, waited_for_fluid: false, starts: 0 });
    t.caster_waited_for_fluid();
    t.pickup(0, 0);
    t.drop_hand(0, 0);
    draw(&mut t, 65);
    t.tick = period;
    t
}

#[test]
fn keeps_a_late_draw_when_a_free_caster_reaches_full_rate_despite_tick_rounding() {
    assert!(!pickup_after_caster_wait(75 * 48).deliveries_fit());
}

#[test]
fn drops_the_late_draw_when_a_free_caster_waits_and_has_spare_craft_time() {
    assert!(pickup_after_caster_wait(75 * 50).deliveries_fit());
}

#[test]
fn includes_payouts_pending_from_before_the_repeat_and_wraps_the_opening_hand() {
    let mut t = timeline();
    t.begin_tick();
    t.drop_hand(0, 0); // Picked up in the preceding repeat.
    pay(&mut t, 1, true); // The preceding repeat's craft pays twice on tick 1.
    draw(&mut t, 1);
    pay(&mut t, 1, false);
    draw(&mut t, 8);
    t.pickup(0, 0); // 1,320 in the pool. This hand drops in the next repeat.
    draw(&mut t, 66);
    assert!(!t.deliveries_fit());
}

#[test]
fn counts_uniform_boundary_flow_before_the_pickup() {
    let mut t = at_stock(11); // 1,280
    t.pools[0].boundary_per_tick = exact(Fraction::whole(20)).unwrap();
    t.begin_tick(); // The first tick's inbound 20 has arrived.
    t.pickup(0, 0);
    t.drop_hand(0, 0);
    draw(&mut t, 64);
    assert!(!t.deliveries_fit());
}

#[test]
fn refuses_a_high_pickup_even_when_the_drop_fits() {
    let mut t = at_stock(9); // 1,320
    t.pickup(0, 0);
    draw(&mut t, 66);
    t.begin_tick();
    t.drop_hand(0, 0); // Empty.
    assert!(!t.deliveries_fit());
}

#[test]
fn accepts_a_low_pickup_even_when_the_box_passes_the_limit_before_the_drop() {
    let mut t = timeline();
    t.begin_tick();
    t.pickup(0, 0); // Empty.
    pay(&mut t, 2, true);
    t.begin_tick();
    t.drop_hand(0, 0); // 1,500
    draw(&mut t, 75);
    assert!(t.deliveries_fit());
}

#[test]
fn accepts_a_pickup_when_the_pool_is_high_but_the_box_has_room() {
    let mut t = at_stock(11); // 1,280 in the shared pool, 960 in the melter.
    t.pickup(0, 0);
    t.drop_hand(0, 0);
    draw(&mut t, 64);
    assert!(t.deliveries_fit());
}

#[test]
fn checks_a_direct_delivery_at_placement() {
    let mut t = at_stock(9);
    t.deliver(0);
    draw(&mut t, 66);
    assert!(!t.deliveries_fit());
}

#[test]
fn excludes_every_producer_box_from_downstream_capacity() {
    let output = downstream_capacity(&pool(1, 2), &[producer(0), producer(1)]).unwrap();
    assert_eq!(output, Exact::from(320_u32));
}

#[test]
fn includes_all_consumer_boxes_in_downstream_capacity() {
    let output = downstream_capacity(&pool(2, 1), &[producer(0)]).unwrap();
    assert_eq!(output, Exact::from(540_u32));
}

#[test]
fn compares_the_same_excess_with_each_melters_own_limit() {
    let mut t = at_stock(9); // 1,320 shared by both melters.
    t.pools[0].downstream_capacity = downstream_capacity(&pool(1, 2), &[producer(0), producer(1)]).unwrap();
    t.machines.push(Some(Participant { live_pickup: false, pool: 0, flow: Flow::Producer {
        ordinary: Exact::from(500_u32), bonus: Exact::from(500_u32), limit: Exact::from(1_500_u32),
    } }));
    let mut fast_only = t.clone();
    fast_only.deliver(2);
    draw(&mut fast_only, 66);
    assert!(fast_only.deliveries_fit());

    t.deliver(2);
    t.deliver(0);
    draw(&mut t, 66);
    assert!(!t.deliveries_fit());
}

#[test]
fn allows_a_late_draw_from_each_caster_sharing_the_pool() {
    use crate::config::{RadiusTable, build_of, config_of_value, world_of};

    let config = config_of_value(serde_json::json!({
        "setpoint": {"item": {"name": "molten-iron", "quality": "normal"}, "items_per_second": 25, "copies": 1},
        "machines": [
            {"id": 1, "recipe": {"name": "iron-ore-melting", "quality": "normal"}, "prototype": "foundry", "crafting_speed": 4, "productivity": 50},
        ],
        "inserters": [],
        "belts": [],
    })).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let (world, _) = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap();

    let caster = |i| Machine {
        id: format!("machine:{}", i + 2),
        inputs: vec![InputPort {
            pool: "pool".into(), box_id: format!("input:{i}"), fluid: "molten-iron".into(), amount: Fraction::whole(20),
        }],
        outputs: Vec::new(),
        quota: Quota { ordinary: 0, bonus: 0, start_limit: 0, completion_limit: 0 },
        productivity: Fraction::whole(0),
        opening: MachineState::default(),
    };
    let machines = [Machine { id: "machine:1".into(), ..producer(0) }, caster(0), caster(1)];
    // Supply the caster starts below. Only the melter's speed and recipe time come from the world.
    let labels = machines.each_ref().map(|machine| machine.id.clone());
    let mut t = Timeline::new(&[pool(2, 1)], &machines, &[], &world, &labels, false).unwrap();
    t.begin_tick();
    pay(&mut t, 2, true);
    // The box holds 960. Both 20-unit draws are needed to reach the limit of 1,000.
    t.deliver(0);
    draw(&mut t, 37);
    t.visit_machine(2);
    for _ in 0..38 {
        t.craft(EventKind::Start);
    }
    assert!(!t.deliveries_fit());
}
