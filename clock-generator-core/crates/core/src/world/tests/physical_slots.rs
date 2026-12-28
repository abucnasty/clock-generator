use super::*;

/// The raw state record covers cell layout, hand scratch, machine and drill stock. The inventory write
/// generations, held-hand counters, result target and scheduler are also observable at a rejected transfer.
fn transfer_snapshot(w: &World) -> (Vec<u64>, Vec<u32>, String) {
    let mut raw = Vec::new();
    crate::record::record(w, &mut raw);
    let writes = w.containers.iter().map(|c| c.inventory.writes)
        .chain(w.inserters.iter().map(|a| a.inventory.writes))
        .chain(w.machines.iter().map(|m| m.inventory.writes))
        .chain(w.drills.iter().map(|d| d.held.writes)).collect();
    (raw.into_iter().map(f64::to_bits).collect(), writes,
        format!("{:?} {:?} {:?}", w.sched, w.machines.iter().map(|m| &m.target).collect::<Vec<_>>(),
            w.inserters.iter().map(|a| (a.held, a.items_picked_up, a.items_dropped)).collect::<Vec<_>>()))
}

#[test]
fn physical_slot_transfers_refuse_before_hand_machine_drill_or_storage_writes() {
    for silo in [false, true] {
        let mut w = clearing_a_machine(false);
        let item = w.inserters[0].items[0];
        let mut c = slot_chest(vec![(None, 0.0)]);
        if silo {
            c.kind = ContainerKind::Weight(crate::silo::WeightSlots {
                slots: vec![], stack_sizes: vec![2; w.items.len()], weights: vec![Some(0.5); w.items.len()],
                lift: 2.0, used: 0.0, put_in: vec![item], gives: vec![item], slot_cap: 3,
            });
        } else if let ContainerKind::Slots { stack_sizes, .. } = &mut c.kind {
            *stack_sizes = vec![4; w.items.len()];
        }
        c.insert(item, 3.0).unwrap();
        w.containers = vec![c];
        w.inserters[0].pickup = Pickup::Container { container: 0, offered: vec![item], pick_order: vec![0], mixed: false };
        w.inserters[0].drop = Drop::Container { container: 0 };
        w.inserters[0].hand_size_of[item] = 0.5;
        let before = transfer_snapshot(&w);
        let env = |w: &mut World, pickup: bool| {
            let mut env = Env { casting: None, machines: &mut w.machines, containers: &mut w.containers, belts: &mut w.belts,
                sched: &mut w.sched, rule_read: None, tick: w.tick };
            if pickup { pickup_pickup(&mut w.inserters[0], &mut env) } else { drop_drop(&mut w.inserters[0], &mut env) }
        };
        assert!(env(&mut w, true).unwrap_err().contains("slot take"));
        assert_eq!(transfer_snapshot(&w), before);
        assert!(w.containers[0].take(item, 0.5).is_err());
        assert_eq!(transfer_snapshot(&w), before);

        w.inserters[0].held = Some((item, 0.5));
        w.inserters[0].inventory.set(item, 0.5);
        let before = transfer_snapshot(&w);
        assert!(env(&mut w, false).unwrap_err().contains("slot add"));
        assert_eq!(transfer_snapshot(&w), before);
        w.inserters[0].held = Some((item, 1.5));
        w.inserters[0].inventory.set(item, 1.5);
        env(&mut w, false).unwrap();
        assert_eq!(w.inserters[0].held, Some((item, 0.5)));
        assert_eq!(w.containers[0].inventory.get(item), 4.0);
        let writes = w.containers[0].inventory.writes;
        env(&mut w, false).unwrap();
        assert_eq!(w.containers[0].inventory.writes, writes);
        w.containers[0].take(item, 1.0).unwrap();

        w.machines[0].results = vec![(item, 50.0)];
        w.machines[0].inventory.set(item, 0.5);
        w.machines[0].target = Some(Target::Container { container: 0, trunk_only: true });
        let before = transfer_snapshot(&w);
        assert!(w.place(0).unwrap_err().contains("slot add"));
        assert_eq!(transfer_snapshot(&w), before);

        w.drills.push(Drill { item, status: DRILL_DISABLED_BY_CONTROL_BEHAVIOR,
            held: Inventory { records: vec![(item, 0.5)], constant: false, writes: 1 },
            progress: 0.25, bonus: 0.125, mining_time: 4.0, step: 0.5, bonus_step: 0.125,
            results_placed: 0.0, target: Target::Container { container: 0, trunk_only: true }, control: Control::always(), energy: None,
            attempted_drop: false, last_update_blocked: false, reports_chest_refusal: false });
        let before = transfer_snapshot(&w);
        assert!(w.run_drill(0).unwrap_err().contains("slot add"));
        assert_eq!(transfer_snapshot(&w), before);
    }
}

#[test]
fn whole_slot_totals_span_multiple_u32_stacks_and_keep_record_words() {
    for weighted in [false, true] {
        let mut c = slot_chest(vec![(None, 0.0); 2]);
        if weighted {
            c.kind = ContainerKind::Weight(crate::silo::WeightSlots {
                slots: vec![], stack_sizes: vec![u32::MAX], weights: vec![Some(0.25)],
                lift: (f64::from(u32::MAX) + 5.0) * 0.25, used: 0.0, put_in: vec![0], gives: vec![0], slot_cap: 3,
            });
        } else if let ContainerKind::Slots { stack_sizes, .. } = &mut c.kind { *stack_sizes = vec![u32::MAX]; }
        let wide = f64::from(u32::MAX) + 1.0;
        c.insert(0, -0.0).unwrap();
        assert_eq!(c.inventory.writes, 1);
        c.insert(0, wide).unwrap();
        let mut w = world_of(vec![], vec![c]);
        w.items = vec![crate::ItemRef::normal("coin")];
        let cells = |w: &World| match &w.containers[0].kind {
            ContainerKind::Weight(s) => s.slots.clone(),
            ContainerKind::Slots { slots, .. } => slots.clone(),
            _ => unreachable!(),
        };
        assert_eq!(cells(&w).iter().map(|s| s.count).collect::<Vec<_>>(), [u32::MAX,1]);
        assert_eq!(w.containers[0].current_total(),wide);
        let words = crate::keys::observed_words(&mut w,false).unwrap();
        assert!(words.contains(&crate::keys::word(f64::from(u32::MAX))));
        if let ContainerKind::Weight(s) = &w.containers[0].kind {
            assert_eq!(s.used, wide * 0.25);
            let recorded = transfer_snapshot(&w).0;
            assert!(recorded.windows(8).any(|v| v == [2.0,s.used,0.0,f64::from(u32::MAX),0.0,1.0,-1.0,-1.0].map(f64::to_bits)));
        }
        w.containers[0].take(0,1.0).unwrap();
        assert_eq!(cells(&w)[1].count,0);
        assert_eq!(cells(&w)[1].item,None);
        w.containers[0].take(0,f64::from(u32::MAX)).unwrap();
        assert_eq!(w.containers[0].current_total().to_bits(),0);
        if let ContainerKind::Weight(s) = &w.containers[0].kind { assert_eq!(s.used,0.0); }
    }
}

#[test]
fn filtered_cell_holding_a_larger_stack_leaves_the_insert_to_the_free_cell() {
    let mut container = Container {
        kind: ContainerKind::Slots {
            slots: vec![
                SlotCell { filter: SlotFilter::Only(0), item: Some(1), count: 2 },
                SlotCell { filter: SlotFilter::Free, item: None, count: 0 },
            ],
            stack_sizes: vec![1, 2], put_in: vec![0], gives: vec![0, 1], own: vec![],
        },
        inventory: Inventory { records: vec![(1, 2.0)], constant: false, writes: 0 },
        withheld: vec![], refused: vec![],
    };
    container.insert(0, 1.0).unwrap();
    let ContainerKind::Slots { slots, .. } = &container.kind else { unreachable!() };
    let cells: Vec<_> = slots.iter().map(|s| (s.item, s.count)).collect();
    let totals = (container.current_quantity(0), container.current_quantity(1));
    assert_eq!((cells, totals), (vec![(Some(1), 2), (Some(0), 1)], (1.0, 2.0)));
}

/// A car with a fuel slot that takes coal (0) and an ammunition slot for magazines (2), beside a trunk of two slots
fn car_with_own_slots() -> Container {
    let mut car = slot_chest(vec![(None, 0.0); 2]);
    let ContainerKind::Slots { stack_sizes, put_in, own, .. } = &mut car.kind else { unreachable!() };
    (*stack_sizes, *put_in) = (vec![50, 100, 100], vec![0, 1, 2]);
    *own = [0, 2].map(|item| OwnSlot { cell: SlotCell { filter: SlotFilter::Free, item: None, count: 0 }, takes: vec![item] }).into();
    car
}

fn own_cells(car: &Container) -> Vec<(Option<Item>, u32)> {
    car.own_slots().iter().map(|s| (s.cell.item, s.cell.count)).collect()
}

#[test]
fn a_car_fills_its_own_slots_first_and_nothing_takes_from_them() {
    let mut car = car_with_own_slots();
    assert_eq!((car.space_for(0), car.accepts_in_trunk(0, 500.0), car.space_for(1)), (150.0, 100.0, 200.0));
    // all of it into the fuel slot: the trunk stays empty, and the write counts, for the room is another
    car.insert(0, 46.0).unwrap();
    assert_eq!((own_cells(&car), car.current_total(), car.is_empty(), car.inventory.writes), (vec![(Some(0), 46), (None, 0)], 0.0, true, 1));
    // one hand is divided
    car.insert(0, 16.0).unwrap();
    assert_eq!((own_cells(&car), car.current_quantity(0)), (vec![(Some(0), 50), (None, 0)], 12.0));
    assert_eq!(car.slot_items_last_first(), [0]);
    assert!(car.take(0, 12.0).is_ok());
    assert!(!car.has(0));
    // what goes into the trunk alone passes the free ammunition slot by
    car.insert_in_trunk(2, 100.0).unwrap();
    assert_eq!((own_cells(&car)[1], car.current_quantity(2)), ((None, 0), 100.0));
    car.insert(1, 100.0).unwrap();
    // a full trunk still takes magazines into the ammunition slot
    assert_eq!((car.accepts_in_trunk(2, 500.0), car.accepts_item(2, 500.0), car.accepts_item(0, 500.0)), (0.0, 100.0, 0.0));
}

/// Two states that differ in a fuel slot alone are not the same state: the run has not come back while the slot fills
#[test]
fn what_an_own_slot_holds_is_in_the_key_the_state_record_and_the_clone() {
    let mut w = clearing_a_machine(false);
    let item = w.inserters[0].items[0];
    let mut car = car_with_own_slots();
    if let ContainerKind::Slots { stack_sizes, own, .. } = &mut car.kind {
        *stack_sizes = vec![50; w.items.len()];
        own[0].takes = vec![item];
    }
    let without = { let mut c = car.clone(); if let ContainerKind::Slots { own, .. } = &mut c.kind { own.clear(); } c };
    w.containers = vec![car];
    let words = |w: &World| crate::keys::observed_words(&mut w.clone(), false).unwrap();
    let mut filled = w.clone();
    filled.containers[0].insert(item, 1.0).unwrap();
    assert_eq!(filled.containers[0].current_total(), 0.0);
    assert_ne!(words(&w), words(&filled));
    assert_ne!(transfer_snapshot(&w).0, transfer_snapshot(&filled).0);
    let mut plain = w.clone();
    plain.containers = vec![without];
    assert!(w.continuation_clone_bytes() > plain.continuation_clone_bytes());
}
