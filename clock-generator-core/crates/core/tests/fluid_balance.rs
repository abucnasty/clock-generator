use engine::fluid::*;
use engine::fraction::Fraction;

fn units(amount: i64) -> Fraction {
    Fraction::whole(amount)
}

fn pool(id: &str, opening: i64, capacity: i64) -> Pool {
    Pool {
        id: id.into(),
        fluid: id.split('-').next().unwrap().into(),
        opening: units(opening),
        boxes: Vec::new(),
        segments: vec![Volume {
            id: format!("{id}:segment"),
            amount: Some(units(capacity)),
        }],
    }
}

fn box_in(pool: &mut Pool, id: &str) {
    pool.boxes.push(Volume {
        id: id.into(),
        amount: Some(units(0)),
    });
}

fn machine(id: &str, ordinary: u32) -> Machine {
    Machine {
        id: id.into(),
        inputs: Vec::new(),
        outputs: Vec::new(),
        quota: Quota {
            ordinary,
            bonus: 0,
            start_limit: ordinary,
            completion_limit: ordinary,
        },
        productivity: units(0),
        opening: MachineState::default(),
    }
}

fn melter(pool: &mut Pool, id: &str, ordinary: u32, amount: i64) -> Machine {
    box_in(pool, id);
    let mut machine = machine(id, ordinary);
    machine.outputs.push(OutputPort {
        pool: pool.id.clone(),
        box_id: id.into(),
        fluid: pool.fluid.clone(),
        ordinary: units(amount),
        bonus: units(amount),
    });
    machine
}

fn caster(pool: &mut Pool, id: &str, ordinary: u32, amount: i64) -> Machine {
    box_in(pool, id);
    let mut machine = machine(id, ordinary);
    machine.inputs.push(InputPort {
        pool: pool.id.clone(),
        box_id: id.into(),
        fluid: pool.fluid.clone(),
        amount: units(amount),
    });
    machine
}

fn candidate(pools: Vec<Pool>, machines: Vec<Machine>) -> Candidate {
    Candidate {
        period: Period {
            repeat_ticks: 1_200,
            repeats: 6,
        },
        pools,
        machines,
        boundaries: Vec::new(),
    }
}

fn conservation(result: &PeriodResult) {
    for pool in &result.pools {
        assert!(
            pool.opening.to_decimal() >= 0.0
                && pool.opening.to_decimal() <= pool.capacity.to_decimal()
        );
        assert!(
            pool.closing.to_decimal() >= 0.0
                && pool.closing.to_decimal() <= pool.capacity.to_decimal()
        );
        assert_eq!(
            pool.opening
                .add(&pool.made)
                .unwrap()
                .add(&pool.imported)
                .unwrap()
                .sub(&pool.used)
                .unwrap()
                .sub(&pool.exported)
                .unwrap(),
            pool.closing,
        );
    }
    for machine in &result.machines {
        for port in machine.inputs.iter().chain(&machine.outputs) {
            assert_eq!(
                port.planned,
                port.actual.add(&port.rejected).unwrap(),
                "{} port {}",
                machine.id,
                port.box_id
            );
        }
    }
}

#[test]
fn fluid_starvation_keeps_thirty_starts_and_rejects_five() {
    let mut iron = pool("iron", 100, 1_000);
    let melter = melter(&mut iron, "melter", 1, 500);
    let caster = caster(&mut iron, "caster", 35, 20);
    let result = judge(&candidate(vec![iron], vec![melter, caster])).unwrap();
    assert_eq!(result.verdict, Verdict::Constrained);
    let caster = &result.first.machines[1];
    assert_eq!((caster.starts, caster.completions), (30, 30));
    assert_eq!(
        (
            caster.inputs[0].planned,
            caster.inputs[0].actual,
            caster.inputs[0].rejected
        ),
        (units(700), units(600), units(100))
    );
    assert_eq!(result.first.pools[0].closing, units(0));
    assert_eq!(result.second.machines[1].starts, 25);
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_output_blockage_leaves_one_whole_payout_pending_on_the_melter() {
    let mut iron = pool("iron", 900, 1_000);
    let mut feed = pool("feed", 100, 100);
    let mut melter = melter(&mut iron, "melter", 2, 500);
    box_in(&mut feed, "melter-input");
    melter.inputs.push(InputPort {
        pool: feed.id.clone(),
        box_id: "melter-input".into(),
        fluid: feed.fluid.clone(),
        amount: units(10),
    });
    let caster = caster(&mut iron, "caster", 20, 20);
    let result = judge(&candidate(vec![iron, feed], vec![melter, caster])).unwrap();
    let producer = &result.first.machines[0];
    assert_eq!(
        (
            producer.starts,
            producer.completions,
            producer.ordinary_paid
        ),
        (2, 2, 1)
    );
    assert_eq!(producer.closing.pending_ordinary, 1);
    assert_eq!(producer.outputs[0].rejected, units(500));
    assert_eq!(result.first.pools[0].closing, units(1_000));
    assert_eq!(
        result.first.pools[0].blockage,
        Some(Shortfall {
            amount: units(500),
            cause: ConstraintCause::OutputBlockage,
        }),
    );
    assert_eq!(result.first.pools[1].used, units(20));
    let producer = &result.second.machines[0];
    assert_eq!(
        (
            producer.starts,
            producer.completions,
            producer.ordinary_paid
        ),
        (0, 0, 0)
    );
    assert_eq!(producer.closing.pending_ordinary, 1);
    assert_eq!(producer.closing.in_progress, 0);
    assert_eq!(result.second.pools[1].used, units(0));
    conservation(&result.first);
    conservation(&result.second);
}

fn foundry_with_bonus(copper_capacity: i64) -> Candidate {
    let mut iron = pool("iron", 40, 100);
    let mut copper = pool("copper", 0, copper_capacity);
    let mut foundry = caster(&mut iron, "in", 4, 10);
    foundry.quota.bonus = 2;
    foundry.productivity = Fraction::of(1.0, 2.0).unwrap();
    box_in(&mut copper, "out");
    foundry.outputs.push(OutputPort {
        pool: copper.id.clone(),
        box_id: "out".into(),
        fluid: copper.fluid.clone(),
        ordinary: units(100),
        bonus: units(500),
    });
    candidate(vec![iron, copper], vec![foundry])
}

#[test]
fn fluid_blocked_bonus_stops_later_starts_and_their_input_debits() {
    let result = judge(&foundry_with_bonus(500)).unwrap();
    let first = &result.first.machines[0];
    assert_eq!(
        (
            first.starts,
            first.completions,
            first.ordinary_paid,
            first.bonus_paid
        ),
        (2, 2, 2, 0)
    );
    assert_eq!(first.closing.pending_bonus, 1);
    assert_eq!(result.first.pools[0].used, units(20));
    assert_eq!(result.first.pools[1].made, units(200));
    let second = &result.second.machines[0];
    assert_eq!(
        (second.starts, second.completions, second.bonus_paid),
        (0, 0, 0)
    );
    assert_eq!(second.closing.pending_bonus, 1);
    assert_eq!(result.second.pools[0].used, units(0));
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_budget_pays_the_second_crafts_bonus_before_the_third_crafts_ordinary() {
    let result = judge(&foundry_with_bonus(700)).unwrap();
    let first = &result.first.machines[0];
    assert_eq!(
        (
            first.starts,
            first.completions,
            first.ordinary_paid,
            first.bonus_paid
        ),
        (3, 3, 2, 1)
    );
    assert_eq!(
        (first.closing.pending_ordinary, first.closing.pending_bonus),
        (1, 0)
    );
    assert_eq!(result.first.pools[0].used, units(30));
    assert_eq!(result.first.pools[1].closing, units(700));
    assert_eq!(result.second.machines[0].starts, 0);
    assert_eq!(result.second.machines[0].closing.pending_ordinary, 1);
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_craft_cannot_pay_its_bonus_while_its_ordinary_payout_is_held() {
    let mut copper = pool("copper", 0, 500);
    let mut foundry = melter(&mut copper, "foundry", 1, 600);
    foundry.outputs[0].bonus = units(100);
    foundry.quota.bonus = 1;
    foundry.productivity = units(1);
    let result = judge(&candidate(vec![copper], vec![foundry])).unwrap();
    let first = &result.first.machines[0];
    assert_eq!((first.ordinary_paid, first.bonus_paid), (0, 0));
    assert_eq!(
        (first.closing.pending_ordinary, first.closing.pending_bonus),
        (1, 1)
    );
    assert_eq!(result.first.pools[0].made, units(0));
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_balanced_candidate_meets_both_repeats_and_counts_each_transfer_once() {
    let mut iron = pool("iron", 60, 1_000);
    let mut melter = melter(&mut iron, "melter", 4, 500);
    melter.quota.bonus = 2;
    melter.productivity = Fraction::of(1.0, 2.0).unwrap();
    let mut caster = caster(&mut iron, "caster", 150, 20);
    caster.quota.bonus = 75;
    caster.productivity = melter.productivity;
    let result = judge(&candidate(vec![iron], vec![melter, caster])).unwrap();
    assert_eq!(
        (result.period_ticks, result.verdict),
        (7_200, Verdict::Steady)
    );
    for period in [&result.first, &result.second] {
        assert!(period.met_quotas);
        let iron = &period.pools[0];
        assert_eq!(
            (iron.made, iron.used, iron.draw),
            (units(3_000), units(3_000), units(3_000))
        );
        assert_eq!(
            (iron.opening, iron.closing, iron.imported, iron.exported),
            (units(60), units(60), units(0), units(0))
        );
        assert_eq!(period.machines[0].bonus_paid, 2);
        assert_eq!(period.machines[1].bonus_paid, 75);
        conservation(period);
    }
}

#[test]
fn fluid_opening_credit_meets_one_period_and_fails_the_next() {
    let mut iron = pool("iron", 100, 1_000);
    let caster = caster(&mut iron, "caster", 5, 20);
    let result = judge(&candidate(vec![iron], vec![caster])).unwrap();
    assert_eq!(result.verdict, Verdict::FiniteBuffering);
    assert!(result.first.met_quotas);
    assert!(!result.second.met_quotas);
    assert_eq!(result.second.machines[0].inputs[0].rejected, units(100));
}

#[test]
fn fluid_accumulating_surplus_is_finite_even_when_two_repeats_fit() {
    let mut iron = pool("iron", 0, 1_000);
    let melter = melter(&mut iron, "melter", 1, 500);
    let caster = caster(&mut iron, "caster", 20, 20);
    let result = judge(&candidate(vec![iron], vec![melter, caster])).unwrap();
    assert_eq!(result.verdict, Verdict::FiniteBuffering);
    assert!(result.first.met_quotas && result.second.met_quotas);
    assert_eq!(
        (
            result.first.pools[0].closing,
            result.second.pools[0].closing
        ),
        (units(100), units(200))
    );
}

#[test]
fn fluid_disconnected_pools_have_zero_supply_and_zero_sink_independently() {
    let mut source = pool("iron-from-melter", 1_000, 1_000);
    let mut sink = pool("iron-to-caster", 0, 1_000);
    let melter = melter(&mut source, "melter", 1, 500);
    let caster = caster(&mut sink, "caster", 1, 20);
    let result = judge(&candidate(vec![source, sink], vec![melter, caster])).unwrap();
    let first = result.first;
    assert_eq!(first.machines[0].outputs[0].rejected, units(500));
    assert_eq!(first.machines[1].inputs[0].rejected, units(20));
    assert_eq!(
        (first.pools[0].made, first.pools[1].used),
        (units(0), units(0))
    );
    conservation(&first);
}

#[test]
fn fluid_already_eligible_bonus_pays_without_an_ingredient_debit() {
    let mut iron = pool("iron", 20, 1_000);
    let mut copper = pool("copper", 0, 1_000);
    let mut foundry = caster(&mut iron, "in", 0, 20);
    foundry.opening.pending_bonus = 1;
    box_in(&mut copper, "out");
    foundry.outputs.push(OutputPort {
        pool: "copper".into(),
        box_id: "out".into(),
        fluid: "copper".into(),
        ordinary: units(100),
        bonus: units(80),
    });
    let result = judge(&candidate(vec![iron, copper], vec![foundry])).unwrap();
    assert_eq!(result.first.machines[0].bonus_paid, 1);
    assert_eq!(result.first.machines[0].starts, 0);
    assert_eq!(result.first.pools[0].used, units(0));
    assert_eq!(result.first.pools[1].made, units(80));
    assert_eq!(result.second.pools[1].made, units(0));
}

#[test]
fn fluid_shortage_reports_total_and_only_debits_inputs_for_accepted_starts() {
    let mut iron = pool("iron", 80, 1_000);
    let machines = vec![
        caster(&mut iron, "first", 3, 20),
        caster(&mut iron, "last", 2, 20),
    ];
    let result = judge(&candidate(vec![iron], machines)).unwrap();
    assert!(!result.first.met_quotas);
    let mut rejected = units(0);
    for (machine, (port_id, planned)) in result
        .first
        .machines
        .iter()
        .zip([("first", 60), ("last", 40)])
    {
        let port = &machine.inputs[0];
        assert_eq!(port.box_id, port_id);
        assert_eq!(port.planned, units(planned));
        assert_eq!(port.actual, units(i64::from(machine.starts) * 20));
        assert_eq!(port.planned, port.actual.add(&port.rejected).unwrap());
        rejected = rejected.add(&port.rejected).unwrap();
    }
    assert_eq!(result.first.pools[0].used, units(80));
    assert_eq!(
        result.first.pools[0].shortfall,
        Some(Shortfall {
            amount: rejected,
            cause: ConstraintCause::Starvation,
        })
    );
    assert_eq!(rejected, units(20));
    conservation(&result.first);
}

fn foundry_with_two_inputs(mut iron: Pool, mut coolant: Pool) -> Candidate {
    let mut foundry = caster(&mut iron, "iron-in", 2, 20);
    foundry
        .inputs
        .extend(caster(&mut coolant, "coolant-in", 2, 10).inputs);
    candidate(vec![iron, coolant], vec![foundry])
}

#[test]
fn fluid_start_too_large_for_two_pools_reports_starvation_in_both() {
    let result = judge(&foundry_with_two_inputs(
        pool("iron", 19, 19),
        pool("coolant", 9, 9),
    ))
    .unwrap();
    for period in [&result.first, &result.second] {
        assert_eq!(period.machines[0].starts, 0);
        for ((pool, port), missed) in period
            .pools
            .iter()
            .zip(&period.machines[0].inputs)
            .zip([40, 20])
        {
            assert_eq!(
                pool.shortfall,
                Some(Shortfall {
                    amount: units(missed),
                    cause: ConstraintCause::Starvation,
                })
            );
            assert_eq!(port.rejected, units(missed));
            assert_eq!(pool.used, units(0));
        }
        conservation(period);
    }
}

#[test]
fn fluid_two_pools_with_stock_for_one_start_both_report_the_missed_start() {
    let result = judge(&foundry_with_two_inputs(
        pool("iron", 20, 100),
        pool("coolant", 10, 100),
    ))
    .unwrap();
    assert_eq!(result.first.machines[0].starts, 1);
    for (pool, amount) in result.first.pools.iter().zip([20, 10]) {
        assert_eq!(pool.used, units(amount));
        assert_eq!(
            pool.shortfall,
            Some(Shortfall {
                amount: units(amount),
                cause: ConstraintCause::Starvation,
            })
        );
    }
    conservation(&result.first);
}

#[test]
fn fluid_balanced_casters_each_meet_their_port_quota_on_both_repeats() {
    let mut iron = pool("iron", 80, 1_000);
    let machines = vec![
        caster(&mut iron, "first", 3, 20),
        caster(&mut iron, "last", 2, 20),
        melter(&mut iron, "melter", 1, 100),
    ];
    let result = judge(&candidate(vec![iron], machines)).unwrap();
    assert_eq!(result.verdict, Verdict::Steady);
    for period in [&result.first, &result.second] {
        assert!(period.met_quotas);
        for (ports, (id, quota)) in [
            &period.machines[0].inputs,
            &period.machines[1].inputs,
            &period.machines[2].outputs,
        ]
        .into_iter()
        .zip([("first", 60), ("last", 40), ("melter", 100)])
        {
            assert_eq!(ports.len(), 1);
            let port = &ports[0];
            assert_eq!(port.box_id, id);
            assert_eq!(
                (port.planned, port.actual, port.rejected),
                (units(quota), units(quota), units(0))
            );
        }
        assert_eq!(period.pools[0].closing, units(80));
        conservation(period);
    }
}

#[test]
fn fluid_downstream_blockage_releases_another_consumers_upstream_share() {
    let mut a = pool("a", 110, 200);
    let mut b = pool("b", 100, 100);
    let mut coolant = pool("coolant", 100, 100);
    let mut c = caster(&mut a, "c", 4, 20);
    let mut e = caster(&mut a, "e", 4, 20);
    for (machine, box_id) in [(&mut c, "c-coolant"), (&mut e, "e-coolant")] {
        machine
            .inputs
            .extend(caster(&mut coolant, box_id, 4, 10).inputs);
    }
    c.outputs = melter(&mut b, "c-output", 4, 50).outputs;
    let result = judge(&candidate(vec![a, b, coolant], vec![c, e])).unwrap();
    let first = &result.first;
    assert_eq!(first.machines[0].inputs[0].actual, units(20));
    assert_eq!(first.machines[1].inputs[0].actual, units(80));
    assert_eq!(first.machines[1].inputs[0].rejected, units(0));
    assert_eq!(first.pools[0].closing, units(10));
    assert_eq!(first.pools[0].shortfall, None);
    assert_eq!(first.machines[0].closing.pending_ordinary, 1);
    assert_eq!(first.machines[0].inputs[1].actual, units(10));
    assert_eq!(first.machines[1].inputs[1].actual, units(40));
    assert_eq!(first.pools[2].used, units(50));
    assert_eq!(first.pools[2].shortfall, None);
    conservation(first);
    conservation(&result.second);
}

#[test]
fn fluid_declared_import_shares_pool_blockage_with_machine_payouts() {
    let mut iron = pool("iron", 0, 80);
    let melter = melter(&mut iron, "melter", 5, 20);
    let mut candidate = candidate(vec![iron], vec![melter]);
    candidate.boundaries.push(Boundary {
        id: "import".into(),
        pool: "iron".into(),
        direction: Direction::Input,
        units_per_tick: Some(Fraction::of(1.0, 72.0).unwrap()),
    });
    let result = judge(&candidate).unwrap();
    let pool = &result.first.pools[0];
    assert_eq!(
        (pool.made, pool.imported, pool.closing),
        (units(40), units(40), units(80))
    );
    assert_eq!(pool.shortfall, None);
    assert_eq!(
        pool.blockage,
        Some(Shortfall {
            amount: units(120),
            cause: ConstraintCause::OutputBlockage,
        }),
    );
    assert_eq!(
        result.first.boundaries[0].cause,
        Some(ConstraintCause::OutputBlockage)
    );
    let port = &result.first.machines[0].outputs[0];
    assert_eq!(
        (port.planned, port.actual, port.rejected),
        (units(100), units(40), units(60))
    );
    assert_eq!(result.first.machines[0].starts, 3);
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_declared_draw_shares_a_pool_shortage_with_machine_demand() {
    let mut iron = pool("iron", 80, 100);
    let caster = caster(&mut iron, "caster", 5, 20);
    let mut candidate = candidate(vec![iron], vec![caster]);
    candidate.boundaries.push(Boundary {
        id: "draw".into(),
        pool: "iron".into(),
        direction: Direction::Output,
        units_per_tick: Some(Fraction::of(1.0, 72.0).unwrap()),
    });
    let result = judge(&candidate).unwrap();
    let pool = &result.first.pools[0];
    assert_eq!(
        (pool.used, pool.exported, pool.closing),
        (units(40), units(40), units(0))
    );
    assert_eq!(
        pool.shortfall,
        Some(Shortfall {
            amount: units(120),
            cause: ConstraintCause::Starvation,
        })
    );
    assert_eq!(result.first.boundaries[0].planned, units(100));
    assert_eq!(result.first.boundaries[0].actual, units(40));
    assert_eq!(
        result.first.boundaries[0].cause,
        Some(ConstraintCause::Starvation)
    );
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_too_small_for_one_payout_cannot_pass_with_a_balanced_total() {
    let mut iron = pool("iron", 0, 19);
    let melter = melter(&mut iron, "melter", 1, 20);
    let caster = caster(&mut iron, "caster", 1, 20);
    let result = judge(&candidate(vec![iron], vec![melter, caster])).unwrap();
    assert!(!result.first.met_quotas);
    assert_eq!(result.first.machines[0].outputs[0].rejected, units(20));
    assert_eq!(result.first.machines[1].inputs[0].rejected, units(20));
    conservation(&result.first);
}

#[test]
fn fluid_capacity_counts_unique_boxes_and_segments_and_boundary_rates_are_exact() {
    let mut iron = pool("iron", 0, 100);
    let caster = caster(&mut iron, "caster", 150, 20);
    iron.boxes[0].amount = Some(units(60));
    iron.boxes.push(iron.boxes[0].clone());
    iron.segments.push(iron.segments[0].clone());
    let mut candidate = candidate(vec![iron], vec![caster]);
    candidate.boundaries.push(Boundary {
        id: "supply".into(),
        pool: "iron".into(),
        direction: Direction::Input,
        units_per_tick: Some(Fraction::of(5.0, 12.0).unwrap()),
    });
    let result = judge(&candidate).unwrap();
    assert_eq!(result.verdict, Verdict::Steady);
    assert_eq!(result.first.pools[0].capacity, units(160));
    assert_eq!(result.first.pools[0].imported, units(3_000));
    assert_eq!(result.first.pools[0].closing, units(0));
    candidate.boundaries[0].units_per_tick = None;
    assert_eq!(judge(&candidate).unwrap_err(), Issue::UnresolvedBoundary);
    candidate.pools[0].boxes[0].amount = None;
    assert_eq!(judge(&candidate).unwrap_err(), Issue::UnresolvedCapacity);
}

#[test]
fn fluid_reconciling_a_rejected_start_removes_its_completion_and_bonus_offer() {
    let mut iron = pool("iron", 20, 100);
    let mut copper = pool("copper", 0, 1_000);
    let mut machine = caster(&mut iron, "input", 2, 20);
    box_in(&mut copper, "output");
    machine.productivity = Fraction::of(1.0, 2.0).unwrap();
    machine.quota.bonus = 1;
    machine.outputs.push(OutputPort {
        pool: "copper".into(),
        box_id: "output".into(),
        fluid: "copper".into(),
        ordinary: units(100),
        bonus: units(80),
    });
    let result = judge(&candidate(vec![iron, copper], vec![machine])).unwrap();
    let machine = &result.first.machines[0];
    assert_eq!(
        (
            machine.starts,
            machine.completions,
            machine.ordinary_paid,
            machine.bonus_paid
        ),
        (1, 1, 1, 0)
    );
    assert_eq!(machine.closing.pending_bonus, 0);
    assert_eq!(machine.closing.bonus_phase, Fraction::of(1.0, 2.0).unwrap());
    assert_eq!(result.first.pools[1].made, units(100));
    assert_eq!(result.first.pools[1].blockage, None);
    conservation(&result.first);
}

#[test]
fn fluid_solid_limits_bound_craft_offers_before_pool_accounting() {
    let mut iron = pool("iron", 0, 1_000);
    let mut melter = melter(&mut iron, "melter", 2, 500);
    melter.quota.start_limit = 1;
    let caster = caster(&mut iron, "caster", 50, 20);
    let result = judge(&candidate(vec![iron], vec![melter, caster])).unwrap();
    assert!(!result.first.met_quotas);
    assert_eq!(result.first.machines[0].outputs[0].rejected, units(500));
    assert_eq!(result.first.pools[0].blockage, None);
    assert_eq!(result.first.machines[1].starts, 25);
    assert_eq!(result.first.pools[0].made, units(500));
    conservation(&result.first);
}

#[test]
fn fluid_output_blockage_excludes_payouts_lost_to_solid_limits() {
    let mut iron = pool("iron", 0, 40);
    let mut melter = melter(&mut iron, "melter", 5, 20);
    melter.quota.start_limit = 3;
    let result = judge(&candidate(vec![iron], vec![melter])).unwrap();
    let output = &result.first.machines[0].outputs[0];
    assert_eq!(
        (output.planned, output.actual, output.rejected),
        (units(100), units(40), units(60))
    );
    assert_eq!(
        result.first.pools[0].blockage,
        Some(Shortfall {
            amount: units(20),
            cause: ConstraintCause::OutputBlockage,
        }),
    );
    conservation(&result.first);
}

#[test]
fn fluid_coupled_limits_that_keep_oscillating_return_unsolved() {
    let mut feed = pool("feed", 1, 1);
    let mut product = pool("product", 1, 1);
    let mut producer = caster(&mut feed, "producer-feed", 1, 1);
    producer.outputs = melter(&mut product, "product-out", 1, 1).outputs;
    producer.opening.pending_ordinary = 1;
    let mut consumer = caster(&mut feed, "consumer-feed", 1, 1);
    consumer
        .inputs
        .extend(caster(&mut product, "product-in", 1, 1).inputs);

    // The producer takes the shared feed until its pending payout is blocked.
    // This frees feed for the consumer, whose draw then makes room for the producer.
    let candidate = candidate(vec![feed, product], vec![producer, consumer]);
    assert_eq!(judge(&candidate).unwrap_err(), Issue::Unsolved);
}

#[test]
fn fluid_recipe_quantities_keep_ordinary_and_bonus_payouts_typed() {
    let data = serde_json::from_str(include_str!(
        "../../../../clock-generator/resources/data-filtered.json"
    ))
    .unwrap();
    for (melting, casting, fluid) in [
        ("iron-ore-melting", "casting-iron", "molten-iron"),
        ("copper-ore-melting", "casting-copper", "molten-copper"),
    ] {
        assert_eq!(
            recipe_fluids(&data, melting).unwrap(),
            FluidRecipe {
                inputs: vec![],
                outputs: vec![FluidProduct {
                    fluid: fluid.into(),
                    ordinary: units(500),
                    bonus: units(500)
                }],
            }
        );
        assert_eq!(
            recipe_fluids(&data, casting).unwrap(),
            FluidRecipe {
                inputs: vec![FluidIngredient {
                    fluid: fluid.into(),
                    amount: units(20)
                }],
                outputs: vec![],
            }
        );
    }
}

#[test]
fn fluid_connection_evidence_matches_only_its_recorded_conditions_and_rates() {
    // Factorio 2.1.24, final recording: melting-matched and casting-piped.
    let melting = ConnectionConditions {
        version: "2.1.24",
        prototype: "foundry",
        recipe: "iron-ore-melting",
        quality: "legendary",
        direction: Direction::Output,
        live_ports: 1,
        crafting_speed: 276.45,
        box_capacity: 2_250.0,
        segment_capacity: 25_100.0,
        fill: FillConditions::MatchedDrain {
            requested_per_tick: 107.98828125,
            maximum_fill: 0.03818393019566023,
        },
    };
    let casting = ConnectionConditions {
        recipe: "casting-pipe-to-ground",
        direction: Direction::Input,
        box_capacity: 550.0,
        segment_capacity: 25_200.0,
        fill: FillConditions::InfinityFeed {
            filter_fill: 1.0,
            minimum_fill: 0.990143384819939,
            temperature_celsius: 1500.0,
        },
        ..melting
    };
    let observations = [
        Observation {
            conditions: melting,
            mean_per_tick: 107.92768887678783,
        },
        Observation {
            conditions: casting,
            mean_per_tick: 230.37499999867546,
        },
    ];
    for observation in observations {
        let conditions = observation.conditions;
        let mean = observation.mean_per_tick;
        assert_eq!(
            connection_evidence(&conditions, mean, &observations),
            ConnectionEvidence::Observed {
                mean_per_tick: mean
            }
        );
        assert_eq!(
            connection_evidence(&conditions, mean + 0.001, &observations),
            ConnectionEvidence::Unverified
        );
        for different in [
            ConnectionConditions {
                version: "2.1.25",
                ..conditions
            },
            ConnectionConditions {
                recipe: "casting-iron",
                ..conditions
            },
            ConnectionConditions {
                crafting_speed: 4.0,
                ..conditions
            },
            ConnectionConditions {
                live_ports: 2,
                ..conditions
            },
            ConnectionConditions {
                box_capacity: conditions.box_capacity + 100.0,
                ..conditions
            },
            ConnectionConditions {
                segment_capacity: conditions.segment_capacity - 100.0,
                ..conditions
            },
            ConnectionConditions {
                fill: FillConditions::OpenDrain { maximum_fill: 0.0 },
                ..conditions
            },
        ] {
            assert_eq!(
                connection_evidence(&different, mean, &observations),
                ConnectionEvidence::Unverified
            );
        }
        assert_eq!(
            connection_evidence(
                &ConnectionConditions {
                    live_ports: 0,
                    ..conditions
                },
                mean,
                &observations
            ),
            ConnectionEvidence::Disconnected
        );
    }
}

#[test]
fn fluid_pool_rejects_a_wrong_fluid_at_a_named_box() {
    let mut iron = pool("iron", 0, 1_000);
    let mut caster = caster(&mut iron, "caster", 1, 20);
    caster.inputs[0].fluid = "copper".into();
    assert_eq!(
        judge(&candidate(vec![iron], vec![caster])).unwrap_err(),
        Issue::InvalidPort
    );
}

fn topology() -> serde_json::Value {
    serde_json::json!({
        "systems": [{"id": "system:10:1", "fluid": "molten-iron", "segments": ["segment:20:1"]}],
        "segments": [{"id": "segment:20:1", "system": "system:10:1", "fluid": "molten-iron",
                      "capacity": {"kind": "known", "volume": 100}}],
        "machines": [
            {"boxes": [{"id": "10:1", "system": "system:10:1", "fluid": "molten-iron",
                        "capacity": {"kind": "unresolved", "reason": "effective-machine-volume"}}]},
            {"boxes": [{"id": "30:1", "system": "system:10:1", "fluid": "molten-iron",
                        "capacity": {"kind": "known", "volume": 120}}]}
        ],
        "connections": [],
        "pumps": [],
        "boundaries": [],
        "diagnostics": []
    })
}

#[test]
fn fluid_imported_infinity_pipe_is_an_unresolved_boundary() {
    let mut imported = topology();
    imported["boundaries"] = serde_json::json!([{
        "entity_number": 20,
        "kind": "infinity-pipe",
        "segment": "segment:20:1"
    }]);
    assert_eq!(
        passive_pool(&imported, "system:10:1", units(0), &[]).unwrap_err(),
        Issue::UnresolvedBoundary
    );
    imported["boundaries"][0]["segment"] = serde_json::json!("segment:40:1");
    assert!(passive_pool(&imported, "system:10:1", units(0), &[]).is_ok());
}

#[test]
fn fluid_imported_infinity_pipe_accepts_only_its_quantified_boundary() {
    let mut imported = topology();
    imported["boundaries"] = serde_json::json!([{
        "entity_number": 20,
        "kind": "infinity-pipe",
        "segment": "segment:20:1"
    }]);
    let mut boundary = Boundary {
        id: "21".into(),
        pool: "system:10:1".into(),
        direction: Direction::Input,
        units_per_tick: Some(Fraction::of(1.0, 72.0).unwrap()),
    };
    let read = |boundary: &Boundary| {
        passive_pool(
            &imported,
            "system:10:1",
            units(60),
            std::slice::from_ref(boundary),
        )
    };
    assert_eq!(read(&boundary).unwrap_err(), Issue::UnresolvedBoundary);
    boundary.id = "20".into();
    boundary.pool = "other-system".into();
    assert_eq!(read(&boundary).unwrap_err(), Issue::UnresolvedBoundary);
    boundary.pool = "system:10:1".into();
    let rate = boundary.units_per_tick.take();
    assert_eq!(read(&boundary).unwrap_err(), Issue::UnresolvedBoundary);
    boundary.units_per_tick = rate;

    let mut pool = read(&boundary).unwrap();
    pool.boxes[0].amount = Some(units(60));
    let mut candidate = candidate(vec![pool], vec![]);
    candidate.boundaries.push(boundary);
    let result = judge(&candidate).unwrap();
    assert_eq!(result.first.pools[0].imported, units(100));
    assert_eq!(result.first.pools[0].closing, units(160));
    conservation(&result.first);
    conservation(&result.second);
}

#[test]
fn fluid_imported_passive_pool_preserves_known_and_unresolved_storage() {
    let pool = passive_pool(&topology(), "system:10:1", units(60), &[]).unwrap();
    assert_eq!(pool.fluid, "molten-iron");
    assert_eq!(pool.opening, units(60));
    assert_eq!(
        (pool.segments[0].id.as_str(), pool.segments[0].amount),
        ("segment:20:1", Some(units(100)))
    );
    assert_eq!(
        (pool.boxes[0].id.as_str(), pool.boxes[0].amount),
        ("10:1", None)
    );
    assert_eq!(
        (pool.boxes[1].id.as_str(), pool.boxes[1].amount),
        ("30:1", Some(units(120)))
    );
}

#[test]
fn fluid_imported_pool_requires_supported_transfer_and_matching_fluid() {
    let mut imported = topology();
    imported["pumps"] =
        serde_json::json!([{"system": "system:10:1", "from": "segment:20:1", "to": "other"}]);
    assert_eq!(
        passive_pool(&imported, "system:10:1", units(0), &[]).unwrap_err(),
        Issue::UnsupportedPath
    );
    imported["pumps"] = serde_json::json!([]);
    imported["connections"] =
        serde_json::json!([{"segment": "segment:20:1", "terrain_unverified": true}]);
    assert_eq!(
        passive_pool(&imported, "system:10:1", units(0), &[]).unwrap_err(),
        Issue::UnsupportedPath
    );
    imported["connections"] = serde_json::json!([]);
    imported["machines"][0]["boxes"][0]["fluid"] = serde_json::json!("molten-copper");
    assert_eq!(
        passive_pool(&imported, "system:10:1", units(0), &[]).unwrap_err(),
        Issue::InvalidPort
    );
}
