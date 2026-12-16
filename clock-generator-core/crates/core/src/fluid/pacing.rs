//! The fluid portion of a published clock plan, for one copy.
use crate::contracts::config::Config;
use crate::fraction::Fraction;
use crate::game_data::FactorioGameData;
use crate::plan::{PlanBuild, Setpoint, per_craft};
use crate::world::{ControlKind, Pickup, World};
use fraction::ToPrimitive;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    Boundary, Candidate, Direction, InputPort, Issue, Machine, MachineState, OutputPort, Period,
    Pool, Quota, capacity, passive_pool, recipe_fluids, timeline::{Timeline, downstream_capacity},
};

type Res<T> = Result<T, String>;

#[derive(Deserialize)]
struct TopologyMachine {
    machine_id: u64,
    recipe: String,
    boxes: Vec<TopologyBox>,
}

#[derive(Deserialize)]
struct TopologyBox {
    id: String,
    system: String,
    fluid: String,
    role: String,
}

#[derive(Deserialize)]
struct Declaration {
    id: String,
    pool: String,
    direction: String,
    units_per_second: Value,
}

pub(crate) struct Layout {
    pub resolved: Value,
    pools: Vec<Pool>,
    machines: Vec<Machine>,
    boundaries: Vec<Boundary>,
}

fn fraction(value: f64) -> Result<Fraction, Issue> {
    Fraction::parse(value).map_err(|_| Issue::Precision)
}

pub(crate) fn issue(why: Issue) -> String {
    format!("fluid_topology: {why:?}")
}

impl Layout {
    pub fn resolve(config: &Config, data: &FactorioGameData) -> Result<Option<Self>, Issue> {
        let Some(topology) = config.fluid_topology.as_ref() else {
            return Ok(None);
        };
        if config.setpoint.counts.as_deref() == Some("destroyed") {
            return Ok(None);
        }
        let fluid = config.setpoint.item.name.as_str();
        if !config
            .machines
            .iter()
            .any(|machine| capacity::recipe_role(&machine.recipe.name, fluid) == Some("output"))
        {
            return Ok(None);
        }
        let rows: Vec<TopologyMachine> = serde_json::from_value(topology["machines"].clone())
            .map_err(|_| Issue::UnsupportedPath)?;
        let mut machines = Vec::new();
        for member in rows
            .iter()
            .filter(|row| row.boxes.iter().any(|local| local.fluid == fluid))
        {
            let config = config
                .machines
                .iter()
                .find(|machine| machine.id == member.machine_id)
                .ok_or(Issue::StaleTopology)?;
            if config.recipe.name != member.recipe {
                return Err(Issue::StaleTopology);
            }
            let recipe = recipe_fluids(data, &config.recipe.name)?;
            let [local] = member.boxes.as_slice() else {
                return Err(Issue::UnsupportedRecipe);
            };
            let mut machine = Machine {
                id: format!("machine:{}", member.machine_id),
                inputs: vec![],
                outputs: vec![],
                quota: Quota {
                    ordinary: 0,
                    bonus: 0,
                    start_limit: 0,
                    completion_limit: 0,
                },
                productivity: fraction(config.productivity)?
                    .div(&Fraction::whole(100))
                    .map_err(|_| Issue::Precision)?,
                opening: MachineState::default(),
            };
            match (
                local.role.as_str(),
                recipe.inputs.as_slice(),
                recipe.outputs.as_slice(),
            ) {
                ("input", [input], []) if input.fluid == fluid => machine.inputs.push(InputPort {
                    pool: local.system.clone(),
                    box_id: local.id.clone(),
                    fluid: input.fluid.clone(),
                    amount: input.amount,
                }),
                ("output", [], [output]) if output.fluid == fluid => {
                    machine.outputs.push(OutputPort {
                        pool: local.system.clone(),
                        box_id: local.id.clone(),
                        fluid: output.fluid.clone(),
                        ordinary: output.ordinary,
                        bonus: output.bonus,
                    })
                }
                _ => return Err(Issue::UnsupportedRecipe),
            }
            machines.push(machine);
        }
        if !machines.iter().any(|machine| !machine.outputs.is_empty()) {
            return Ok(None);
        }
        let boundary_segments = topology["boundaries"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|boundary| boundary["segment"].as_str())
            .collect::<Vec<_>>();
        let has_boundary = machines
            .iter()
            .flat_map(|machine| &machine.outputs)
            .any(|output| {
                topology["declared_boundaries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|boundary| boundary["pool"] == output.pool)
                    || topology["segments"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|segment| {
                            segment["system"] == output.pool
                                && segment["id"]
                                    .as_str()
                                    .is_some_and(|id| boundary_segments.contains(&id))
                        })
            });
        let mut has_consumer = false;
        for machine in &config.machines {
            let recipe = recipe_fluids(data, &machine.recipe.name)?;
            let consumes = recipe.inputs.iter().any(|input| input.fluid == fluid);
            has_consumer |= consumes;
            if consumes || recipe.outputs.iter().any(|output| output.fluid == fluid) {
                if !machines
                    .iter()
                    .any(|entry| entry.id == format!("machine:{}", machine.id))
                {
                    return Err(Issue::StaleTopology);
                }
            }
        }
        if !has_consumer && !has_boundary {
            return Ok(None);
        }
        if config.setpoint.copies
            .is_some_and(|copies| copies > 1.0)
            && config
                .belts
                .iter()
                .flat_map(|belt| &belt.lanes)
                .any(|lane| {
                    lane.sharing
                        .as_ref()
                        .is_none_or(|sharing| sharing.scalar() != "per_copy")
                })
        {
            return Err(Issue::SharedLanes);
        }
        let mut pool_ids = Vec::new();
        for machine in &machines {
            let pool = machine
                .inputs
                .first()
                .map(|port| &port.pool)
                .unwrap_or_else(|| &machine.outputs[0].pool);
            if !pool_ids.contains(&pool) {
                pool_ids.push(pool);
            }
        }
        let declarations: Vec<Declaration> = topology
            .get("declared_boundaries")
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| Issue::UnresolvedBoundary)?
            .unwrap_or_default();
        let boundaries = declarations
            .into_iter()
            .map(|entry| {
                if !pool_ids.iter().any(|pool| **pool == entry.pool) {
                    return Err(Issue::InvalidPort);
                }
                let direction = match entry.direction.as_str() {
                    "input" => Direction::Input,
                    "output" => Direction::Output,
                    _ => return Err(Issue::UnresolvedBoundary),
                };
                let rate = if let Some(rate) = entry.units_per_second.as_f64() {
                    fraction(rate)?
                } else {
                    let (n, d) = crate::planning::plan::rate_pair_of(&entry.units_per_second)
                        .ok_or(Issue::UnresolvedBoundary)?;
                    Fraction::of(n, d).map_err(|_| Issue::Precision)?
                };
                let units_per_tick = rate
                    .div(&Fraction::whole(60))
                    .map_err(|_| Issue::Precision)?;
                Ok(Boundary {
                    id: entry.id,
                    pool: entry.pool,
                    direction,
                    units_per_tick: Some(units_per_tick),
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        for pool in &pool_ids {
            // Check unsupported transport and undeclared boundaries before resolving capacities.
            passive_pool(topology, pool, Fraction::whole(0), &boundaries)?;
            check_edges(topology, pool, &boundaries)?;
        }
        let resolved = capacity::resolve(topology, &config.machines, fluid)?;
        let pools = pool_ids
            .into_iter()
            .map(|pool| passive_pool(&resolved, pool, Fraction::whole(0), &boundaries))
            .collect::<Result<_, _>>()?;
        Ok(Some(Self {
            resolved,
            pools,
            machines,
            boundaries,
        }))
    }
}

fn check_edges(topology: &Value, pool: &str, boundaries: &[Boundary]) -> Result<(), Issue> {
    let segments = topology["segments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|segment| segment["system"] == pool);
    let mut box_ids = Vec::new();
    let mut segment_ids = Vec::new();
    for segment in segments {
        segment_ids.extend(segment["id"].as_str());
        box_ids.extend(
            segment["storage"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|storage| storage["id"].as_str()),
        );
        box_ids.extend(
            segment["boxes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
    }
    for diagnostic in topology["diagnostics"].as_array().into_iter().flatten() {
        let reason = diagnostic["reason"].as_str();
        let names_box = diagnostic["box"].as_str().is_some_and(|id| box_ids.contains(&id));
        let names_segment = diagnostic["segment"].as_str().is_some_and(|id| segment_ids.contains(&id));
        if !names_box && !names_segment {
            continue;
        }
        if matches!(reason, Some("open-end" | "selection-cut")) {
            let id = diagnostic["entity_number"].to_string();
            if !boundaries
                .iter()
                .any(|boundary| boundary.pool == pool && boundary.id == id)
            {
                return Err(Issue::UnresolvedBoundary);
            }
        }
        if matches!(
            reason,
            Some("missing-geometry" | "ambiguous-port" | "incompatible-fluid" | "pipeline-extent")
        ) {
            return Err(Issue::UnsupportedPath);
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub(crate) struct Pacing {
    /// One quota of ordinary starts per planning base cycle, before applying the phase multiplier.
    pub crafts: Vec<(String, Fraction)>,
    pub caster_shares: Vec<(String, f64)>,
    pools: Vec<Pool>,
    machines: Vec<Machine>,
    boundaries: Vec<Boundary>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum CastingPort {
    Producer { pool: usize, limit: f64 },
    Consumer { pool: usize, amount: f64, free: bool },
}

#[derive(Clone, Debug)]
pub(crate) struct CastingStock {
    pub ports: Vec<Option<CastingPort>>,
    pub pools: Vec<CastingPool>,
    pub phase_fixed: Vec<bool>,
    pub dry: Vec<bool>,
    pub denied_pickups: u64,
}

#[derive(Clone, Debug)]
pub(crate) struct CastingPool {
    pub available: f64,
    pub paid: f64,
    boundary_flow: f64,
    downstream: f64,
    allowance: f64,
}

impl CastingStock {
    pub fn denies_pickup(&mut self, machine: usize) -> bool {
        let Some(CastingPort::Producer { pool, limit }) = self.ports[machine] else { return false };
        let stock = &self.pools[pool];
        let stock_with_allowance = stock.available + stock.paid + stock.allowance;
        // Available and paid can each move by the radius of the state comparison.
        crate::execution::repeat_certificate::note_margin((stock_with_allowance + 1e-9 - (stock.downstream + limit)) / 2.0);
        if stock_with_allowance + 1e-9 < stock.downstream + limit {
            return false;
        }
        self.denied_pickups += 1;
        true
    }

    pub fn fix_phase(&mut self, machine: usize, pool: usize, draw: f64) {
        if !self.phase_fixed[machine] {
            self.phase_fixed[machine] = true;
            self.pools[pool].allowance -= draw;
        }
    }

    pub fn advance(&mut self) {
        for pool in &mut self.pools {
            // A payout goes into the producer's box first. Casters can draw it on the next tick.
            let next = pool.available + pool.paid + pool.boundary_flow;
            crate::execution::repeat_certificate::note_margin(next / 2.0);
            pool.available = next.max(0.0);
            pool.paid = 0.0;
        }
    }
}

impl Pacing {
    pub fn of(layout: &Layout, build: &PlanBuild, target: &Setpoint, ticks: Fraction) -> Res<Self> {
        let wanted = match target.exact {
            Some((n, d)) => Fraction::of(n, d)?,
            None => Fraction::parse(target.items_per_second)?,
        }
        .div(&Fraction::parse(60.0 * target.copies)?)?;
        let mut rows = Vec::new();
        let mut fixed = Fraction::whole(0);
        let mut room = Fraction::whole(0);
        for pool in &layout.pools {
            let mut producers = Vec::new();
            let mut casters = Vec::new();
            for machine in &layout.machines {
                let matched_output = machine.outputs.first().filter(|port| port.pool == pool.id);
                let matched_input = machine.inputs.first().filter(|port| port.pool == pool.id);
                if matched_output.is_none() && matched_input.is_none() {
                    continue;
                }
                let solid = build
                    .machine(&machine.id)
                    .ok_or_else(|| issue(Issue::InvalidPort))?;
                let cadence = Fraction::parse(solid.crafting_speed)?
                    .div(&Fraction::parse(solid.energy_required * 60.0)?)?;
                if let Some(output) = matched_output {
                    let amount = output
                        .ordinary
                        .add(&output.bonus.mul(&machine.productivity)?)?;
                    producers.push((machine.id.clone(), amount, cadence.mul(&amount)?));
                }
                if let Some(input) = matched_input {
                    let plates = per_craft(&solid.outputs[0], solid.productivity)?;
                    let hands = build.build_output_inserters_of(solid)?;
                    let capacity = hands.iter().try_fold(Fraction::whole(0), |sum, arm| {
                        sum.add(
                            &Fraction::parse(arm.hand_for(solid.main()))?
                                .div(&Fraction::parse(arm.swing_ticks)?)?,
                        )
                    })?;
                    let rate = min(cadence, capacity.div(&plates)?);
                    casters.push((
                        machine.id.clone(),
                        input.amount,
                        rate.mul(&input.amount)?,
                        cadence,
                    ));
                }
            }
            let external = layout
                .boundaries
                .iter()
                .filter(|boundary| boundary.pool == pool.id)
                .try_fold(Fraction::whole(0), |sum, boundary| {
                    let rate = boundary
                        .units_per_tick
                        .ok_or_else(|| issue(Issue::UnresolvedBoundary))?;
                    match boundary.direction {
                        Direction::Input => sum.sub(&rate),
                        Direction::Output => sum.add(&rate),
                    }
                })?;
            let producer_limit = producers
                .iter()
                .try_fold(Fraction::whole(0), |sum, (_, _, cap)| sum.add(cap))?;
            let caster_limit = casters
                .iter()
                .try_fold(Fraction::whole(0), |sum, (_, _, cap, _)| sum.add(cap))?;
            let minimum = max(Fraction::whole(0), external);
            let maximum = min(producer_limit, caster_limit.add(&external)?);
            if less(maximum, minimum) || producers.is_empty() {
                return Err(issue(Issue::InfeasibleQuota));
            }
            let available = maximum.sub(&minimum)?;
            fixed = fixed.add(&minimum)?;
            room = room.add(&available)?;
            rows.push((
                producers,
                casters,
                external,
                producer_limit,
                caster_limit,
                minimum,
                available,
            ));
        }
        let variable = wanted.sub(&fixed)?;
        if variable.numerator() < 0.0 || less(room, variable) {
            return Err(issue(Issue::InfeasibleQuota));
        }
        let proportion = if room.numerator() == 0.0 {
            Fraction::whole(0)
        } else {
            variable.div(&room)?
        };
        let mut crafts = Vec::new();
        let mut caster_shares = Vec::new();
        for (producers, casters, external, producer_limit, caster_limit, minimum, available) in rows
        {
            let production = minimum.add(&available.mul(&proportion)?)?;
            let consumption = production.sub(&external)?;
            for (id, amount, capacity) in producers {
                let rate = production
                    .mul(&capacity.div(&producer_limit)?)?
                    .div(&amount)?;
                crafts.push((id, rate.mul(&ticks)?));
            }
            for (id, amount, capacity, cadence) in casters {
                let rate = if consumption.numerator() == 0.0 {
                    Fraction::whole(0)
                } else {
                    consumption
                        .mul(&capacity.div(&caster_limit)?)?
                        .div(&amount)?
                };
                caster_shares.push((id.clone(), rate.div(&cadence)?.to_decimal()));
                crafts.push((id, rate.mul(&ticks)?));
            }
        }
        Ok(Self {
            crafts,
            caster_shares,
            pools: layout.pools.clone(),
            machines: layout.machines.clone(),
            boundaries: layout.boundaries.clone(),
        })
    }

    pub fn candidate(&self, ticks: u32, cycles: Fraction) -> Res<Candidate> {
        let mut machines = self.machines.clone();
        for machine in &mut machines {
            let (_, per_cycle) = self
                .crafts
                .iter()
                .find(|(id, _)| id == &machine.id)
                .ok_or_else(|| issue(Issue::InvalidPort))?;
            let count = per_cycle.mul(&cycles)?;
            let ordinary = whole_count(count)?;
            let bonus = whole_count(count.mul(&machine.productivity)?)?;
            machine.quota = Quota {
                ordinary,
                bonus,
                start_limit: ordinary,
                completion_limit: ordinary,
            };
        }
        Ok(Candidate {
            period: Period {
                repeat_ticks: ticks,
                repeats: 1,
            },
            pools: self.pools.clone(),
            machines,
            boundaries: self.boundaries.clone(),
        })
    }

    pub fn check_planned(&self, ticks: Fraction, cycles: f64) -> Res<()> {
        let candidate = self.candidate(whole_count(ticks)?, Fraction::parse(cycles)?)?;
        let judged = super::judge(&candidate).map_err(issue)?;
        if judged.verdict != super::Verdict::Steady {
            return Err(issue(Issue::InfeasibleQuota));
        }
        Ok(())
    }

    pub fn set_caster_cadence(&self, world: &mut World, labels: &[String]) -> Res<()> {
        for (id, share) in &self.caster_shares {
            let index = labels
                .iter()
                .position(|label| label == id)
                .ok_or_else(|| issue(Issue::InvalidPort))?;
            world.machines[index].powered_share = *share;
        }
        world.machines_changed();
        Ok(())
    }

    /// Export-only pools have no live caster to draw their stock.
    pub fn start_casting_stock(&self, world: &mut World, labels: &[String]) -> Res<()> {
        let mut active = vec![false; self.pools.len()];
        let mut allowances = vec![0.0; self.pools.len()];
        let mut ports = vec![None; world.machines.len()];
        for machine in &self.machines {
            let index = labels.iter().position(|id| id == &machine.id)
                .ok_or_else(|| issue(Issue::InvalidPort))?;
            let pool_of = |id: &str| self.pools.iter().position(|pool| pool.id == id)
                .ok_or_else(|| issue(Issue::InvalidPort));
            if let Some(input) = machine.inputs.first() {
                let pool = pool_of(&input.pool)?;
                let amount = input.amount.to_decimal();
                active[pool] = true;
                allowances[pool] += amount;
                let free = world.inserters.iter().any(|arm|
                    matches!(arm.pickup, Pickup::Machine { machine, .. } if machine == index)
                        && matches!(arm.control.kind, ControlKind::Always));
                if free {
                    world.machines[index].powered_share = 1.0;
                }
                ports[index] = Some(CastingPort::Consumer { pool, amount, free });
            } else if let Some(output) = machine.outputs.first() {
                let producer = &world.machines[index];
                let multiplier = crate::build::overload_multiplier(producer.crafting_speed, producer.recipe_seconds);
                ports[index] = Some(CastingPort::Producer {
                    pool: pool_of(&output.pool)?, limit: output.ordinary.to_decimal() * f64::from(multiplier),
                });
            }
        }
        if !active.iter().any(|&active| active) {
            return Ok(());
        }
        for port in &mut ports {
            if matches!(port, Some(CastingPort::Producer { pool, .. }) if !active[*pool]) {
                *port = None;
            }
        }
        let pools = self.pools.iter().enumerate().map(|(index, pool)| {
            let boundary_flow = self.boundaries.iter().filter(|boundary| active[index] && boundary.pool == pool.id).map(|boundary| {
                let flow = boundary.units_per_tick.expect("a resolved fluid boundary").to_decimal();
                match boundary.direction {
                    Direction::Input => flow,
                    Direction::Output => -flow,
                }
            }).sum();
            let downstream = downstream_capacity(pool, &self.machines).map_err(issue)?
                .to_f64().ok_or_else(|| issue(Issue::Precision))?;
            Ok(CastingPool { available: 0.0, paid: 0.0, boundary_flow, downstream, allowance: allowances[index] })
        }).collect::<Res<Vec<_>>>()?;
        world.casting = Some(CastingStock {
            ports, pools, phase_fixed: vec![false; world.machines.len()],
            dry: vec![false; world.machines.len()], denied_pickups: 0,
        });
        world.machines_changed();
        Ok(())
    }

    pub fn record_timeline(&self, world: &World, labels: &[String], live: bool) -> Res<Option<Box<Timeline>>> {
        use crate::world::Target;
        let direct_feeds = world.machines.iter().filter_map(|machine| machine.target.as_ref())
            .chain(world.drills.iter().map(|drill| &drill.target))
            .any(|target| matches!(target, Target::Machine { machine, .. }
                if self.machines.iter().any(|m| m.id == labels[*machine] && !m.outputs.is_empty())));
        let export_only = self.machines.iter().flat_map(|m| &m.outputs).any(|output|
            !self.machines.iter().flat_map(|m| &m.inputs).any(|input| input.pool == output.pool));
        if !direct_feeds && !export_only {
            return Ok(None);
        }
        Timeline::new(&self.pools, &self.machines, &self.boundaries, world, labels, live)
            .map(|timeline| Some(Box::new(timeline))).map_err(issue)
    }

    pub fn capture(&self, world: &World, labels: &[String]) -> Res<Vec<Counts>> {
        self.machines
            .iter()
            .map(|machine| {
                let index = labels
                    .iter()
                    .position(|label| label == &machine.id)
                    .ok_or_else(|| issue(Issue::InvalidPort))?;
                let actual = &world.machines[index];
                let stock = actual
                    .inventory
                    .records
                    .iter()
                    .map(|&(item, quantity)| (world.items[item].clone(), quantity))
                    .collect();
                Ok(Counts {
                    starts: actual.crafts_started,
                    completions: actual.craft_count,
                    payouts: actual.products_finished,
                    craft_phase: actual.seconds / actual.recipe_seconds,
                    bonus_phase: actual.bonus_progress,
                    stock,
                    dry: world.casting.as_ref().is_some_and(|casting| casting.dry[index]),
                })
            })
            .collect()
    }

    pub fn observed_balance(
        &self,
        ticks: u32,
        base_cycle: Fraction,
        opening: &[Counts],
        closing: &[Counts],
    ) -> Res<Observed> {
        let cycles = Fraction::whole(ticks.into()).div(&base_cycle)?;
        let mut candidate = self.candidate(ticks, cycles)?;
        let mut matches = true;
        let mut observation = Vec::new();
        for ((machine, start), end) in candidate.machines.iter_mut().zip(opening).zip(closing) {
            let count = |value| u32::try_from(value).map_err(|_| issue(Issue::InvalidPeriod));
            let starts = count(end.starts - start.starts)?;
            let completions = count(end.completions - start.completions)?;
            let bonus = count(end.payouts - start.payouts - i64::from(completions))?;
            // A dry caster's counter already reflects the shortage. Let the balance
            // replay ask for its quota so it can explain how much fluid was missing.
            if !end.dry {
                machine.quota.start_limit = starts;
                machine.quota.completion_limit = completions;
            }
            let bonus_progress = machine
                .productivity
                .mul(&Fraction::whole(start.completions))?;
            machine.opening.in_progress = count(start.starts - start.completions)?;
            machine.opening.bonus_phase =
                bonus_progress.sub(&Fraction::whole(bonus_progress.to_decimal().floor() as i64))?;
            matches &= starts == machine.quota.ordinary
                && completions == machine.quota.ordinary
                && bonus == machine.quota.bonus
                && end.starts - end.completions == start.starts - start.completions
                && (end.craft_phase - start.craft_phase).abs() <= 1e-8
                && (end.bonus_phase - start.bonus_phase).abs() <= 1e-8;
            observation.push(json!({
                "id": machine.id, "starts": starts, "completions": completions, "bonus_paid": bonus,
                "craft_phase": [start.craft_phase, end.craft_phase], "bonus_phase": [start.bonus_phase, end.bonus_phase],
                "opening_items": start.stock, "closing_items": end.stock,
            }));
        }
        let judged = super::judge(&candidate).map_err(issue)?;
        let drawn = judged
            .first
            .pools
            .iter()
            .map(|pool| pool.draw.to_decimal() - pool.imported.to_decimal())
            .sum();
        let holds = matches && judged.verdict == super::Verdict::Steady;
        let mut balance = balance_json(&judged);
        balance["observation"] = json!(observation);
        if !matches && judged.verdict == super::Verdict::Steady {
            balance["verdict"] = json!("Constrained");
        }
        // Replay the observed production cut with stored fluid to show how much draw the buffer still covers.
        if judged.first.pools.iter().any(|pool| {
            pool.opening == Fraction::whole(0)
                && pool.closing == pool.opening
                && pool.shortfall.is_some()
        }) {
            let mut stocked = candidate.clone();
            for (pool, first) in stocked.pools.iter_mut().zip(&judged.first.pools) {
                if first.opening == Fraction::whole(0) && first.shortfall.is_some() {
                    pool.opening = first.capacity;
                }
            }
            balance["draining_buffer"] = balance_json(&super::judge(&stocked).map_err(issue)?);
        }
        if judged
            .first
            .pools
            .iter()
            .any(|pool| pool.closing != pool.opening)
        {
            for (pool, first) in candidate.pools.iter_mut().zip(&judged.first.pools) {
                if first.closing != first.opening {
                    pool.opening = if less(first.opening, first.closing) {
                        first.capacity
                    } else {
                        Fraction::whole(0)
                    };
                }
            }
            let at_boundary = super::judge(&candidate).map_err(issue)?;
            balance["exhausted_buffer"] = balance_json(&at_boundary);
        }
        Ok(Observed {
            balance,
            drawn,
            holds,
        })
    }

    pub fn phase_multiplier(&self) -> Res<Vec<f64>> {
        self.machines
            .iter()
            .flat_map(|machine| {
                self.crafts
                    .iter()
                    .find(|(id, _)| id == &machine.id)
                    .map(|(_, count)| {
                        count
                            .mul(&machine.productivity)
                            .map(|bonus| [count.denominator(), bonus.denominator()])
                    })
            })
            .collect::<Res<Vec<_>>>()
            .map(|denominators| denominators.into_iter().flatten().collect())
    }
}

pub(crate) struct Counts {
    starts: i64,
    completions: i64,
    payouts: i64,
    craft_phase: f64,
    bonus_phase: f64,
    stock: Vec<(crate::ItemRef, f64)>,
    dry: bool,
}

pub(crate) struct Observed {
    pub balance: Value,
    pub drawn: f64,
    pub holds: bool,
}

fn balance_json(judged: &super::Judgement) -> Value {
    let period = |period: &super::PeriodResult| {
        let pools: Vec<_> = period
            .pools
            .iter()
            .map(|pool| {
                json!({
                    "id": pool.id,
                    "capacity": pool.capacity.to_decimal(),
                    "opening": pool.opening.to_decimal(),
                    "closing": pool.closing.to_decimal(),
                    "made": pool.made.to_decimal(),
                    "used": pool.used.to_decimal(),
                    "imported": pool.imported.to_decimal(),
                    "exported": pool.exported.to_decimal(),
                    "draw": pool.draw.to_decimal(),
                    "starvation": pool.shortfall.map(|entry| entry.amount.to_decimal()),
                    "output_blockage": pool.blockage.map(|entry| entry.amount.to_decimal()),
                })
            })
            .collect();
        let machines: Vec<_> = period
            .machines
            .iter()
            .map(|machine| {
                json!({
                    "id": machine.id,
                    "starts": machine.starts,
                    "completions": machine.completions,
                    "ordinary_paid": machine.ordinary_paid,
                    "bonus_paid": machine.bonus_paid,
                })
            })
            .collect();
        json!({ "pools": pools, "machines": machines, "met_quotas": period.met_quotas })
    };
    json!({
        "period_ticks": judged.period_ticks,
        "verdict": format!("{:?}", judged.verdict),
        "first": period(&judged.first),
        "second": period(&judged.second),
    })
}

fn whole_count(value: Fraction) -> Res<u32> {
    if value.denominator() != 1.0 || !(0.0..=u32::MAX as f64).contains(&value.numerator()) {
        return Err(issue(Issue::InvalidPeriod));
    }
    Ok(value.numerator() as u32)
}

fn min(a: Fraction, b: Fraction) -> Fraction {
    if less(a, b) { a } else { b }
}

fn max(a: Fraction, b: Fraction) -> Fraction {
    if less(a, b) { b } else { a }
}

fn less(a: Fraction, b: Fraction) -> bool {
    a.numerator() as i128 * (b.denominator() as i128)
        < b.numerator() as i128 * (a.denominator() as i128)
}


#[cfg(test)]
mod casting_stock_tests {
    use super::*;

    #[test]
    fn cut_keys_use_raw_available_and_paid_fluid() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.casting = Some(CastingStock {
            ports: vec![None], pools: vec![CastingPool { available: 0.5, paid: 0.5, boundary_flow: 0.0,
                downstream: 0.0, allowance: 0.0 }],
            phase_fixed: vec![false], dry: vec![false], denied_pickups: 0,
        });
        let key = |world: &mut World| {
            let (mut rounded, mut raw) = (crate::keys::StateKey::default(), Vec::new());
            crate::world::repeat_key::cut_key_into(world, &mut rounded, &mut raw).unwrap();
            (rounded, raw)
        };
        let (rounded, raw) = key(&mut world);
        let changes: [fn(&mut CastingPool); 2] = [|pool| pool.available += 1e-14, |pool| pool.paid += 1e-14];
        for change in changes {
            let mut later = world.clone();
            change(&mut later.casting.as_mut().unwrap().pools[0]);
            let (next_rounded, next_raw) = key(&mut later);
            assert_eq!(next_rounded, rounded);
            assert_ne!(next_raw, raw);
        }
    }

    #[test]
    fn a_pending_payout_counts_at_pickup_and_a_dry_spell_removes_one_draw_of_allowance() {
        let mut stock = CastingStock {
            ports: vec![Some(CastingPort::Producer { pool: 0, limit: 1000.0 }),
                Some(CastingPort::Consumer { pool: 0, amount: 20.0, free: true })],
            pools: vec![CastingPool { available: 800.0, paid: 500.0, boundary_flow: 0.0,
                downstream: 320.0, allowance: 20.0 }],
            phase_fixed: vec![false, false],
            dry: vec![false, false],
            denied_pickups: 0,
        };
        assert!(stock.denies_pickup(0));
        stock.advance();
        assert!(stock.denies_pickup(0));
        stock.fix_phase(1, 0, 20.0);
        assert!(!stock.denies_pickup(0));
        stock.pools[0].available += 20.0;
        assert!(stock.denies_pickup(0));

        stock.pools[0].available = 0.0;
        stock.pools[0].downstream = 12_000.0;
        stock.pools[0].allowance = 1_000.0;
        assert!(!stock.denies_pickup(0));
        assert_eq!(stock.denied_pickups, 3);
    }
}
