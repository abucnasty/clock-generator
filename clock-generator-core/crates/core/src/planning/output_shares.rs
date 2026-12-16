//! Whole-hand output allocation, mirrored by sequence/cycle/output-shares.ts.
use super::{Fraction, MadeBalance, PlanBuild, PlanMachine, PlanOverrides, Res, Transfer, exact_period, gcd, lcm_of, parse, per_craft, safe_positive};
use crate::execution::{repeat::subtick_period, run::SIMULATION_BUDGET_TICKS};
use crate::RecipeRef;
use std::collections::HashMap;

struct OutputArm<'a> {
    id: &'a str,
    hands: Fraction,
    ticks: f64,
}

struct OutputMachine<'a> {
    id: &'a str,
    rate: Fraction,
    arms: Vec<OutputArm<'a>>,
}

pub(super) struct RecipeShare<'a> {
    machines: Vec<OutputMachine<'a>>,
    rate: Fraction,
}

fn main_product_rate(machine: &PlanMachine) -> Res<Fraction> {
    per_craft(&machine.outputs[0], machine.productivity)?
        .mul(&parse(machine.crafting_speed)?)?.div(&parse(machine.energy_required)?)
}

pub(super) fn recipe_shares_of<'a>(build: &'a PlanBuild, machines: &[&'a PlanMachine], hand: f64) -> Res<Vec<RecipeShare<'a>>> {
    let mut by_recipe = Vec::<(&RecipeRef, Vec<&PlanMachine>)>::new();
    for machine in machines {
        if let Some((_, group)) = by_recipe.iter_mut().find(|(recipe, _)| *recipe == &machine.recipe) {
            group.push(machine);
        } else {
            by_recipe.push((&machine.recipe, vec![machine]));
        }
    }
    let mut shares = Vec::new();
    for (_, mut group) in by_recipe.into_iter().filter(|(_, group)| group.len() > 1) {
        group.sort_by_key(|machine| machine.key.rsplit_once(':').and_then(|(_, id)| id.parse::<u64>().ok()));
        let rates = group.iter().map(|machine| main_product_rate(machine)).collect::<Res<Vec<_>>>()?;
        if rates.iter().all(|rate| *rate == rates[0]) {
            continue;
        }
        let mut outputs = Vec::new();
        let mut sum = Fraction::whole(0);
        for (machine, rate) in group.into_iter().zip(rates) {
            let (feeders, container, takers) = build.output_path_of(machine)?;
            let final_arms = if container.is_some() { &takers } else { &feeders };
            let arm_of = |arm: &'a super::PlanInserter, hands| -> Res<OutputArm<'a>> {
                Ok(OutputArm { id: &arm.key, hands, ticks: arm.pickup_ticks + arm.drop_ticks.clone()? + 2.0 * arm.swing_ticks })
            };
            let each = Fraction::of(1.0, final_arms.len() as f64)?;
            let mut arms = final_arms.iter().map(|arm| arm_of(arm, each)).collect::<Res<Vec<_>>>()?;
            if container.is_some() {
                for arm in &feeders {
                    let hands = Fraction::of(hand, feeders.len() as f64 * arm.hand_for(machine.main()))?;
                    arms.push(arm_of(arm, hands)?);
                }
            }
            outputs.push(OutputMachine { id: &machine.key, rate, arms });
            sum = sum.add(&rate)?;
        }
        shares.push(RecipeShare { machines: outputs, rate: sum });
    }
    Ok(shares)
}

#[cfg(test)]
mod tests {
    use super::{eligible_divisor, recipe_shares_of, Fraction, ShortPeriod, Transfer};
    use crate::config::{build_for_run, config_of_value};
    use serde_json::json;

    #[test]
    fn short_divisors_preserve_the_required_transfer_period() {
        let list = |full, required| (1..=full).filter(|d| eligible_divisor(full as f64, required, *d as f64)).collect::<Vec<_>>();
        assert_eq!(list(121, 11.0), [11]);
        assert_eq!(list(25, 1.0), [1, 5]);
        assert!(list(121, 121.0).is_empty());
    }

    #[test]
    fn a_short_period_still_needs_whole_drill_chest_belt_and_taker_transfers() {
        let mut raw: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../clock-generator/src/crafting/fixtures/short-period-circuit-chain.json"
        )).unwrap();
        raw.as_object_mut().unwrap().remove("format");
        let config = config_of_value(raw).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut build = build_for_run(&config, &data).unwrap().plan_build();
        let iron = config.inserters[0].filters.as_ref().unwrap()[0].clone();
        let transfer = |entity: &str, denominator| {
            let hands = Fraction::of(1.0, denominator).unwrap();
            Transfer { entity: entity.into(), items: vec![(iron.clone(), hands)], total: hands, needed: None, stack: 16.0 }
        };
        let output = ["inserter:8".to_owned()];
        let valid = [transfer("inserter:1", 121.0), transfer("inserter:8", 11.0)];
        let check = |build: &super::PlanBuild, transfers: &[Transfer]| {
            ShortPeriod { build, output: &output, exact: None }.allows(transfers, 11.0).unwrap()
        };
        assert!(check(&build, &valid));
        assert!(!check(&build, &[transfer("inserter:1", 121.0), transfer("inserter:8", 121.0)]));
        assert!(!check(&build, &[valid[0].clone(), transfer("inserter:6", 121.0)]));
        assert!(!check(&build, &[valid[0].clone(), transfer("drill:1", 121.0)]));
        for sink in ["belt:1", "drill:1"] {
            build.inserters.iter_mut().find(|arm| arm.key == "inserter:1").unwrap().sink = sink.into();
            assert!(!check(&build, &valid), "{sink}");
        }
    }

    #[test]
    fn output_shares_keep_recipe_qualities_apart() {
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "iron-gear-wheel"}, "items_per_second": 1, "copies": 1},
            "machines": [
                {"id": 1, "recipe": {"name": "iron-gear-wheel"}, "crafting_speed": 4, "productivity": 0},
                {"id": 2, "recipe": {"name": "iron-gear-wheel", "quality": "uncommon"}, "crafting_speed": 2.5, "productivity": 0}
            ],
            "belts": [],
            "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
            "inserters": [
                {"id": 1, "stack_size": 1, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}},
                {"id": 2, "stack_size": 1, "source": {"type": "machine", "id": 2}, "sink": {"type": "chest", "id": 1}}
            ]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let build = build_for_run(&config, &data).unwrap().plan_build();
        let machines = build.machines.iter().collect::<Vec<_>>();

        assert!(recipe_shares_of(&build, &machines, 1.0).unwrap().is_empty());
    }
}

struct HandLimit<'a, 'b> {
    machine: &'b OutputMachine<'a>,
    cap: f64,
    path: String,
    quantum: f64,
}

fn lcm(a: f64, b: f64) -> f64 {
    a / gcd(a, b) * b
}

fn limit_of<'a, 'b>(machine: &'b OutputMachine<'a>, period: &Fraction, hand: f64) -> Res<HandLimit<'a, 'b>> {
    let mut cap = machine.rate.mul(period)?.div(&parse(60.0 * hand)?)?.to_decimal().floor();
    let mut path = format!("crafting at {} items/s", machine.rate.to_decimal());
    let mut quantum = 1.0;
    for arm in &machine.arms {
        quantum = lcm(quantum, arm.hands.denominator());
        let arm_cap = parse(period.div(&parse(arm.ticks)?)?.to_decimal().floor())?.div(&arm.hands)?.to_decimal().floor();
        if arm_cap < cap {
            cap = arm_cap;
            path = format!("{} at {} ticks/hand", arm.id, arm.ticks);
        }
    }
    Ok(HandLimit { machine, cap, path, quantum })
}

struct Share {
    allocated: f64,
    max: f64,
    deficit: Fraction,
}

fn allocate(group: &RecipeShare, limits: &[HandLimit], demand: f64, quantum: f64) -> Res<Option<Vec<f64>>> {
    if demand % quantum != 0.0 {
        return Ok(None);
    }
    let units = demand / quantum;
    let mut entries = limits.iter().map(|limit| {
        let ideal = limit.machine.rate.mul(&parse(units)?)?.div(&group.rate)?;
        let max = (limit.cap / quantum).floor();
        let allocated = ideal.to_decimal().floor().min(max);
        Ok(Share { allocated, max, deficit: ideal.sub(&parse(allocated)?)? })
    }).collect::<Res<Vec<_>>>()?;
    if entries.iter().map(|entry| entry.max).sum::<f64>() < units {
        return Ok(None);
    }
    let mut left = units - entries.iter().map(|entry| entry.allocated).sum::<f64>();
    while left > 0.0 {
        let mut next: Option<usize> = None;
        for (index, entry) in entries.iter().enumerate() {
            if entry.allocated < entry.max && (next.is_none() || entry.deficit.sub(&entries[next.unwrap()].deficit)?.numerator() > 0.0) {
                next = Some(index);
            }
        }
        let entry = &mut entries[next.expect("the group has space for the residual hand")];
        entry.allocated += 1.0;
        entry.deficit = entry.deficit.sub(&Fraction::whole(1))?;
        left -= 1.0;
    }
    Ok(Some(entries.into_iter().map(|entry| entry.allocated * quantum).collect()))
}

fn divisors(value: f64) -> Vec<f64> {
    let (mut small, mut large) = (Vec::new(), Vec::new());
    let mut at = 1.0;
    while at * at <= value {
        if value % at == 0.0 {
            small.push(at);
            if at * at != value {
                large.push(value / at);
            }
        }
        at += 1.0;
    }
    small.extend(large.into_iter().rev());
    small
}

struct Attempt<'a, 'b> {
    group: &'b RecipeShare<'a>,
    period: Fraction,
    demand: Fraction,
    limits: Vec<HandLimit<'a, 'b>>,
}

impl<'a, 'b> Attempt<'a, 'b> {
    fn at(group: &'b RecipeShare<'a>, swings: &Fraction, cycles: f64, period: Fraction, hand: f64) -> Res<Self> {
        let demand = swings.mul(&parse(group.machines.len() as f64)?)?.mul(&parse(cycles)?)?;
        let limits = group.machines.iter().map(|machine| limit_of(machine, &period, hand)).collect::<Res<_>>()?;
        Ok(Self { group, period, demand, limits })
    }

    fn refusal(&self, why: &str) -> String {
        let demand = if self.demand.denominator() == 1.0 { self.demand.numerator().to_string() }
            else { format!("{}/{}", self.demand.numerator(), self.demand.denominator()) };
        let details = self.limits.iter().map(|limit| {
            let unit = if limit.cap == 1.0 { "hand" } else { "hands" };
            let quantum = if limit.quantum == 1.0 { String::new() } else { format!(", in multiples of {} hands", limit.quantum) };
            format!("{}: {} {unit} ({}{quantum})", limit.machine.id, limit.cap, limit.path)
        }).collect::<Vec<_>>().join(", ");
        format!("Output shares cannot fit {demand} hands in {} ticks. {details}. {why}", self.period.to_decimal())
    }
}

/// The equal ledger uses the ordinary equal split at its own repeat, or the explicit LCM if set.
pub(super) fn check_equal_transfers(
    build: &PlanBuild, groups: &[RecipeShare], swings: &Fraction, ticks: &Fraction, hand: f64,
    exact: Option<(f64, f64)>, overrides: &PlanOverrides, balance: &MadeBalance,
) -> Res<()> {
    let cycles = match overrides.lcm {
        Some(cycles) => cycles,
        None => lcm_of(&balance.transfers, &overrides.ignored_lcm_ingredients, exact)?,
    };
    let period = match exact {
        Some(rate) => exact_period(rate, &[ticks.numerator(), cycles], &[ticks.denominator()], "window cycle")?,
        None => ticks.mul(&parse(cycles)?)?,
    };
    let hands = swings.mul(&parse(cycles)?)?;
    let attempts = groups.iter().map(|group| Attempt::at(group, swings, cycles, period, hand)).collect::<Res<Vec<_>>>()?;
    if !safe_positive(cycles) || period.to_decimal() >= SIMULATION_BUDGET_TICKS
        || subtick_period(period.to_decimal(), exact.map(|_| period)).is_some_and(|(p, _)| p as f64 >= SIMULATION_BUDGET_TICKS)
    {
        return Err(attempts[0].refusal("The equal repeat exceeds the period or counter limit."));
    }
    for attempt in &attempts {
        if hands.denominator() != 1.0 || attempt.limits.iter().any(|limit|
            hands.numerator() > limit.cap || hands.numerator() % limit.quantum != 0.0)
        {
            return Err(attempt.refusal(&format!("Equal shares need {} hands per machine on this repeat.", hands.to_decimal())));
        }
    }
    let first = &attempts[0];
    let cycles = parse(cycles)?;
    for transfer in &balance.transfers {
        for (item, count) in &transfer.items {
            if count.mul(&cycles)?.denominator() != 1.0 {
                return Err(first.refusal(&format!("Equal shares need whole transfers at {} for {}.", transfer.entity, crate::export::item_label_in_error(&serde_json::Value::Null, item))));
            }
        }
        let hands = transfer.total.mul(&cycles)?;
        let cap = if let Some(arm) = build.inserters.iter().find(|arm| arm.key == transfer.entity) {
            let duration = arm.pickup_ticks + arm.drop_ticks.clone()? + 2.0 * arm.swing_ticks;
            period.div(&parse(duration)?)?
        } else if let Some(drill) = build.drills.iter().find(|drill| drill.key == transfer.entity) {
            period.mul(&parse(drill.out_per_tick)?)?.div(&parse(transfer.stack)?)?
        } else {
            return Err(format!("{} is no inserter or drill of the plan", transfer.entity));
        };
        if hands.to_decimal() > cap.to_decimal().floor() {
            return Err(first.refusal(&format!("Equal shares exceed the transfer capacity of {}.", transfer.entity)));
        }
    }
    for (machine, items) in &balance.made {
        let machine = build.machine(machine).expect("the balance has an entry for each machine");
        let required = items.mul(&cycles)?;
        let capacity = main_product_rate(machine)?.mul(&period)?.div(&parse(60.0)?)?;
        if required.sub(&capacity)?.numerator() > 0.0 {
            return Err(first.refusal(&format!("Equal shares exceed the crafting capacity of {}.", machine.key)));
        }
    }
    Ok(())
}

pub(crate) struct ShortPeriod<'a> {
    pub build: &'a PlanBuild,
    pub output: &'a [String],
    pub exact: Option<(f64, f64)>,
}

fn eligible_divisor(whole: f64, required: f64, divisor: f64) -> bool {
    safe_positive(divisor) && divisor < whole && whole % divisor == 0.0 && divisor % required == 0.0
}

impl ShortPeriod<'_> {
    fn bounds(&self, transfers: &[Transfer]) -> Res<(f64, f64)> {
        let mut required = 1.0;
        for transfer in transfers {
            let ingredient_sink = self.build.inserters.iter().find(|arm| arm.key == transfer.entity)
                .and_then(|arm| self.build.machine(&arm.sink))
                .filter(|machine| machine.short_period_ingredients && !self.output.contains(&transfer.entity));
            for (item, fraction) in &transfer.items {
                let allowed = ingredient_sink.is_some_and(|machine| {
                    machine.ingredients.iter().any(|(ingredient, _)| ingredient == item)
                        && machine.fuel.as_ref().is_none_or(|fuel| &fuel.item != item)
                });
                if !allowed {
                    let denominator = fraction.denominator();
                    required = match self.exact {
                        Some(rate) => super::exact_cycle_lcm(required, denominator, rate)?,
                        None => lcm(required, denominator),
                    };
                }
            }
        }
        Ok((lcm_of(transfers, &[], self.exact)?, required))
    }

    pub(crate) fn smallest(&self, transfers: &[Transfer]) -> Res<Option<f64>> {
        let (whole, required) = self.bounds(transfers)?;
        Ok(eligible_divisor(whole, required, required).then_some(required))
    }

    fn allows(&self, transfers: &[Transfer], divisor: f64) -> Res<bool> {
        let (whole, required) = self.bounds(transfers)?;
        Ok(eligible_divisor(whole, required, divisor))
    }
}

pub(super) fn allocate_output_transfers<'a>(
    groups: &[RecipeShare<'a>], swings: &Fraction, ticks: &Fraction, hand: f64, exact: Option<(f64, f64)>, overrides: &PlanOverrides,
    fractional_swings: bool, short: Option<ShortPeriod<'_>>, balance: impl Fn(&HashMap<&'a str, Fraction>) -> Res<Vec<Transfer>>,
) -> Res<Vec<Transfer>> {
    let legacy = balance(&HashMap::new())?;
    if groups.is_empty() {
        if let Some(short) = &short {
            if !short.allows(&legacy, overrides.lcm.expect("a short divisor was set"))? {
                return Err("The short period is not a divisor with whole non-feeder transfers.".into());
            }
        }
        return Ok(legacy);
    }
    let ignored = &overrides.ignored_lcm_ingredients;
    let forced = overrides.lcm;
    let first = match forced { Some(cycles) => cycles, None => lcm_of(&legacy, ignored, exact)? };
    let period_of = |cycles| match exact {
        Some(rate) => exact_period(rate, &[ticks.numerator(), cycles], &[ticks.denominator()], "window cycle"),
        None => ticks.mul(&parse(cycles)?),
    };
    let mut cycles = first;
    let mut last = None;
    while safe_positive(cycles) {
        let period = period_of(cycles)?;
        let over_period = if exact.is_some() {
            period.numerator() as i128 >= period.denominator() as i128 * SIMULATION_BUDGET_TICKS as i128
        } else {
            period.to_decimal() >= SIMULATION_BUDGET_TICKS
        };
        if over_period {
            // Leave an already too-long ordinary repeat to the run's duration rejection.
            if forced.is_none() && !fractional_swings && cycles == first {
                return Ok(legacy);
            }
            break;
        }
        if subtick_period(period.to_decimal(), exact.map(|_| period)).is_some_and(|(p, _)| p as f64 >= SIMULATION_BUDGET_TICKS) {
            break;
        }
        let attempts = groups.iter().map(|group| Attempt::at(group, swings, cycles, period, hand)).collect::<Res<Vec<_>>>()?;
        for batch in divisors(first) {
            let mut shares = HashMap::new();
            for attempt in &attempts {
                last = Some(Attempt::at(attempt.group, swings, cycles, period, hand)?);
                let quantum = attempt.limits.iter().fold(batch, |step, limit| lcm(step, limit.quantum));
                if attempt.demand.denominator() != 1.0 {
                    break;
                }
                let Some(allocation) = allocate(attempt.group, &attempt.limits, attempt.demand.numerator(), quantum)? else { break };
                for (limit, hands) in attempt.limits.iter().zip(allocation) {
                    shares.insert(limit.machine.id, Fraction::of(hands, cycles)?);
                }
            }
            if shares.len() != attempts.iter().map(|attempt| attempt.limits.len()).sum::<usize>() {
                continue;
            }
            let transfers = balance(&shares)?;
            let computed = lcm_of(&transfers, ignored, exact)?;
            let fits = if let Some(short) = &short {
                short.allows(&transfers, cycles)?
            } else if forced.is_some() {
                cycles % computed == 0.0
            } else {
                computed == cycles
            };
            if fits {
                return Ok(transfers);
            }
        }
        let mut too_slow = false;
        for attempt in attempts {
            too_slow |= attempt.group.rate.mul(&period)?.div(&parse(60.0 * hand)?)?.sub(&attempt.demand)?.numerator() < 0.0;
        }
        if forced.is_some() || too_slow {
            break;
        }
        cycles += first;
    }
    let attempt = match last { Some(attempt) => attempt, None => Attempt::at(&groups[0], swings, first, period_of(first)?, hand)? };
    let why = match forced {
        None => {
            let whole_count = if !fractional_swings {
                format!(" Planned at {} whole output swings.", swings.numerator())
            } else {
                String::new()
            };
            format!("No balanced whole-hand repeat fits below the {SIMULATION_BUDGET_TICKS}-tick period and counter limit.{whole_count}")
        }
        Some(cycles) => format!("The forced repeat of {cycles} cycles must also fit the balanced transfers and the {SIMULATION_BUDGET_TICKS}-tick limit."),
    };
    Err(attempt.refusal(&why))
}
