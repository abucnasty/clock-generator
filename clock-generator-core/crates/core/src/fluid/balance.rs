use super::*;
use crate::fraction::Exact;
use fraction::ToPrimitive;
use std::collections::{BTreeMap, HashMap, HashSet};

type Fallible<T> = Result<T, Issue>;

// A failed candidate may couple several pools through the same craft. Bound the number of
// reconciliation steps before handing an unsolved candidate back to the caller.
const MAX_RECONCILIATIONS: usize = 1_024;

fn zero() -> Exact {
    Exact::from(0_u32)
}

fn exact(amount: Fraction) -> Fallible<Exact> {
    amount.nonnegative_exact().ok_or(Issue::Precision)
}

fn units(amount: &Exact) -> Fallible<Fraction> {
    Fraction::from_exact_checked(amount).ok_or(Issue::Precision)
}

fn count(amount: &Exact) -> Fallible<u32> {
    let n = amount.numer().ok_or(Issue::Precision)?;
    let d = amount.denom().ok_or(Issue::Precision)?;
    (n / d).to_u32().ok_or(Issue::Precision)
}

fn sum_counts(a: u32, b: u32) -> Fallible<u32> {
    a.checked_add(b).ok_or(Issue::Precision)
}

struct Port<'a> {
    box_id: &'a str,
    pool: usize,
    amount: Exact,
    bonus: Exact,
}

#[derive(Default)]
struct Batch {
    used: Exact,
    ordinary: Exact,
    bonus: Exact,
}

impl Batch {
    fn made(&self, work: &Work) -> Exact {
        &self.ordinary * Exact::from(work.ordinary_paid)
            + &self.bonus * Exact::from(work.bonus_paid)
    }
}

struct Participant<'a> {
    spec: &'a Machine,
    inputs: Vec<Port<'a>>,
    outputs: Vec<Port<'a>>,
    batches: BTreeMap<usize, Batch>,
    productivity: Exact,
}

struct Edge<'a> {
    spec: &'a Boundary,
    pool: usize,
    planned: Exact,
}

struct Model<'a> {
    pools: &'a [Pool],
    capacities: Vec<Exact>,
    participants: Vec<Participant<'a>>,
    edges: Vec<Edge<'a>>,
}

pub(super) fn add_volumes<'a>(
    parts: impl IntoIterator<Item = &'a Volume>,
    pool: usize,
    members: &mut HashMap<&'a str, (usize, Fraction)>,
) -> Fallible<Exact> {
    let mut total = zero();
    for part in parts {
        let value = part.amount.ok_or(Issue::UnresolvedCapacity)?;
        match members.get(part.id.as_str()) {
            Some(&(previous_pool, previous_value))
                if previous_pool == pool && previous_value == value => {}
            Some(_) => return Err(Issue::ConflictingVolume),
            None => {
                members.insert(&part.id, (pool, value));
                total += exact(value)?;
            }
        }
    }
    Ok(total)
}

impl<'a> Model<'a> {
    fn compile(candidate: &'a Candidate, ticks: u32) -> Fallible<Self> {
        let mut ids = HashMap::new();
        let mut boxes = HashMap::new();
        let mut segments = HashMap::new();
        let mut capacities = Vec::new();
        for (index, pool) in candidate.pools.iter().enumerate() {
            if pool.fluid.is_empty() {
                return Err(Issue::InvalidPort);
            }
            if ids.insert(pool.id.as_str(), index).is_some() {
                return Err(Issue::ConflictingVolume);
            }
            let capacity = add_volumes(&pool.boxes, index, &mut boxes)?
                + add_volumes(&pool.segments, index, &mut segments)?;
            let opening = pool
                .opening
                .nonnegative_exact()
                .ok_or(Issue::InvalidOpening)?;
            if opening > capacity {
                return Err(Issue::InvalidOpening);
            }
            capacities.push(capacity);
        }

        let pool_index = |id: &str| ids.get(id).copied().ok_or(Issue::InvalidPort);
        let mut machine_ids = HashSet::new();
        let mut used_boxes = HashSet::new();
        let mut participants = Vec::new();
        for machine in &candidate.machines {
            if !machine_ids.insert(machine.id.as_str()) {
                return Err(Issue::InvalidPort);
            }
            let mut port =
                |pool: &str, box_id: &'a str, fluid: &str, amount, bonus| -> Fallible<Port<'a>> {
                    let pool = pool_index(pool)?;
                    if fluid != candidate.pools[pool].fluid
                        || boxes.get(box_id).map(|&(index, _)| index) != Some(pool)
                        || !used_boxes.insert(box_id)
                    {
                        return Err(Issue::InvalidPort);
                    }
                    let amount = exact(amount)?;
                    if amount == zero() {
                        return Err(Issue::InvalidPort);
                    }
                    Ok(Port {
                        box_id,
                        pool,
                        amount,
                        bonus: exact(bonus)?,
                    })
                };
            let inputs = machine
                .inputs
                .iter()
                .map(|i| port(&i.pool, &i.box_id, &i.fluid, i.amount, Fraction::whole(0)))
                .collect::<Fallible<Vec<_>>>()?;
            let outputs = machine
                .outputs
                .iter()
                .map(|o| port(&o.pool, &o.box_id, &o.fluid, o.ordinary, o.bonus))
                .collect::<Fallible<Vec<_>>>()?;
            let mut batches = BTreeMap::<_, Batch>::new();
            for input in &inputs {
                batches.entry(input.pool).or_default().used += &input.amount;
            }
            for output in &outputs {
                let batch = batches.entry(output.pool).or_default();
                batch.ordinary += &output.amount;
                batch.bonus += &output.bonus;
            }
            // A self-feeding fluid recipe requires a within-craft ordering of its debit and payout.
            if batches
                .values()
                .any(|b| b.used > zero() && b.ordinary > zero())
            {
                return Err(Issue::UnsupportedPath);
            }
            let productivity = exact(machine.productivity)?;
            let phase = machine
                .opening
                .bonus_phase
                .nonnegative_exact()
                .ok_or(Issue::InvalidOpening)?;
            if phase >= Exact::from(1_u32) || machine.opening.in_progress > 1 {
                return Err(Issue::InvalidOpening);
            }
            if &productivity * Exact::from(machine.quota.ordinary)
                != Exact::from(machine.quota.bonus)
            {
                return Err(Issue::InvalidPeriod);
            }
            participants.push(Participant {
                spec: machine,
                inputs,
                outputs,
                batches,
                productivity,
            });
        }

        let mut boundary_ids = HashSet::new();
        let mut edges = Vec::new();
        for spec in &candidate.boundaries {
            if !boundary_ids.insert(spec.id.as_str()) {
                return Err(Issue::InvalidPort);
            }
            let planned =
                exact(spec.units_per_tick.ok_or(Issue::UnresolvedBoundary)?)? * Exact::from(ticks);
            edges.push(Edge {
                spec,
                pool: pool_index(&spec.pool)?,
                planned,
            });
        }
        Ok(Self {
            pools: &candidate.pools,
            capacities,
            participants,
            edges,
        })
    }
}

#[derive(Default)]
struct Ledger {
    made: Exact,
    used: Exact,
    imported: Exact,
    exported: Exact,
}

impl Ledger {
    fn closing(&self, opening: &Exact) -> Exact {
        let available = &(opening + &self.made) + &self.imported;
        &available - &(&self.used + &self.exported)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct MachineLimits {
    starts: u32,
    ordinary: u32,
    bonus: u32,
}

impl Default for MachineLimits {
    fn default() -> Self {
        Self {
            starts: u32::MAX,
            ordinary: u32::MAX,
            bonus: u32::MAX,
        }
    }
}

impl MachineLimits {
    fn restrict(&mut self, other: &Self) {
        self.starts = self.starts.min(other.starts);
        self.ordinary = self.ordinary.min(other.ordinary);
        self.bonus = self.bonus.min(other.bonus);
    }
}

#[derive(Clone, Default, PartialEq, Eq)]
struct PoolLimits {
    machines: BTreeMap<usize, MachineLimits>,
    boundaries: BTreeMap<usize, Exact>,
}

struct Work {
    starts: u32,
    completions: u32,
    ordinary_offer: u32,
    bonus_offer: u32,
    ordinary_limit: u32,
    bonus_limit: u32,
    ordinary_paid: u32,
    bonus_paid: u32,
    phase: Exact,
}

impl Work {
    fn new(machine: &Participant<'_>, opening: &MachineState, limits: MachineLimits) -> Self {
        let quota = machine.spec.quota;
        // At most one started craft can cross the period boundary.
        let completion_bound = quota
            .completion_limit
            .saturating_add(1 - opening.in_progress);
        Self {
            starts: quota
                .ordinary
                .min(quota.start_limit)
                .min(completion_bound)
                .min(limits.starts),
            completions: 0,
            ordinary_offer: 0,
            bonus_offer: 0,
            ordinary_limit: limits.ordinary,
            bonus_limit: limits.bonus,
            ordinary_paid: 0,
            bonus_paid: 0,
            phase: zero(),
        }
    }

    fn refresh(&mut self, machine: &Participant<'_>, opening: &MachineState) -> Fallible<()> {
        self.refresh_offers(machine, opening, u32::MAX)?;
        if let Some(blocked_after) = self.blocked_after(machine, opening)? {
            // A started craft may leave its result pending. No later craft can start
            // while that result is blocked, including a result from the previous period.
            self.starts = self
                .starts
                .min(blocked_after.saturating_sub(opening.in_progress));
            self.refresh_offers(machine, opening, blocked_after)?;
        }
        Ok(())
    }

    fn refresh_offers(
        &mut self,
        machine: &Participant<'_>,
        opening: &MachineState,
        completion_cap: u32,
    ) -> Fallible<()> {
        let quota = machine.spec.quota;
        self.completions = quota
            .ordinary
            .min(quota.completion_limit)
            .min(completion_cap)
            .min(sum_counts(opening.in_progress, self.starts)?);
        self.ordinary_offer = sum_counts(opening.pending_ordinary, self.completions)?;
        // Across a phase-closed repeat, work added to the productivity bar is the
        // completed craft count times the effective productivity.
        let opening_phase = exact(opening.bonus_phase)?;
        let earned = &opening_phase + &machine.productivity * Exact::from(self.completions);
        let new_bonuses = count(&earned)?;
        self.phase = earned - Exact::from(new_bonuses);
        self.bonus_offer = sum_counts(opening.pending_bonus, new_bonuses)?;
        self.ordinary_paid = self.ordinary_limit.min(self.ordinary_offer);
        // A craft pays its ordinary result before any bonus it earns.
        let payable_bonus = if self.ordinary_paid < opening.pending_ordinary {
            0
        } else if self.ordinary_paid < self.ordinary_offer {
            let paid_crafts = self.ordinary_paid - opening.pending_ordinary;
            let bonuses =
                count(&(&opening_phase + &machine.productivity * Exact::from(paid_crafts)))?;
            sum_counts(opening.pending_bonus, bonuses)?
        } else {
            self.bonus_offer
        };
        self.bonus_paid = self.bonus_limit.min(payable_bonus);
        Ok(())
    }

    fn blocked_after(
        &self,
        machine: &Participant<'_>,
        opening: &MachineState,
    ) -> Fallible<Option<u32>> {
        if self.ordinary_paid < opening.pending_ordinary || self.bonus_paid < opening.pending_bonus
        {
            return Ok(Some(0));
        }
        let first_blocked_ordinary = (self.ordinary_paid < self.ordinary_offer)
            .then(|| self.ordinary_paid - opening.pending_ordinary + 1);
        if self.bonus_paid == self.bonus_offer {
            return Ok(first_blocked_ordinary);
        }
        // Locate the craft that earns the first bonus that cannot be paid.
        let until_bonus =
            Exact::from(self.bonus_paid - opening.pending_bonus + 1) - exact(opening.bonus_phase)?;
        let first_blocked_bonus =
            room_to_remove(&until_bonus, &machine.productivity, self.completions);
        Ok(Some(
            first_blocked_ordinary
                .unwrap_or(u32::MAX)
                .min(first_blocked_bonus),
        ))
    }

    fn closing(&self, opening: &MachineState) -> Fallible<MachineState> {
        let in_progress = sum_counts(opening.in_progress, self.starts)? - self.completions;
        // A solid-side completion bound must not allow multiple crafts to wait in progress.
        if in_progress > 1 {
            return Err(Issue::Unsolved);
        }
        Ok(MachineState {
            in_progress,
            pending_ordinary: self.ordinary_offer - self.ordinary_paid,
            pending_bonus: self.bonus_offer - self.bonus_paid,
            bonus_phase: units(&self.phase)?,
        })
    }
}

struct Allocation {
    work: Vec<Work>,
    boundaries: Vec<Exact>,
    ledgers: Vec<Ledger>,
}

fn affordable(volume: &Exact, amount: &Exact, offered: u32) -> Fallible<u32> {
    if amount == &zero() {
        return Ok(offered);
    }
    count(&(volume / amount).min(Exact::from(offered)))
}

fn payout_share(
    machine: &Participant<'_>,
    work: &Work,
    opening: &MachineState,
    batch: &Batch,
    budget: &Exact,
) -> Fallible<(Exact, MachineLimits)> {
    let offered = batch.made(work);
    if offered <= *budget {
        return Ok((offered, MachineLimits::default()));
    }
    let pending_ordinary = affordable(
        budget,
        &batch.ordinary,
        opening.pending_ordinary.min(work.ordinary_paid),
    )?;
    let ordinary_cost = &batch.ordinary * Exact::from(pending_ordinary);
    if pending_ordinary < opening.pending_ordinary {
        return Ok((
            ordinary_cost,
            MachineLimits {
                ordinary: pending_ordinary,
                ..Default::default()
            },
        ));
    }
    let pending_bonus = affordable(
        &(budget - &ordinary_cost),
        &batch.bonus,
        opening.pending_bonus.min(work.bonus_paid),
    )?;
    let pending_cost = ordinary_cost + &batch.bonus * Exact::from(pending_bonus);
    if pending_bonus < opening.pending_bonus {
        return Ok((
            pending_cost,
            MachineLimits {
                bonus: pending_bonus,
                ..Default::default()
            },
        ));
    }

    let remaining = budget - &pending_cost;
    let phase = exact(opening.bonus_phase)?;
    let offered_crafts = work.ordinary_paid - pending_ordinary;
    let offered_bonus = work.bonus_paid - pending_bonus;
    let bonuses_through = |crafts| -> Fallible<u32> {
        Ok(count(&(&phase + &machine.productivity * Exact::from(crafts)))?.min(offered_bonus))
    };
    // To pay the ordinary result of craft n, all earlier ordinary and bonus
    // results must fit. Search the prefix in whole crafts without stepping ticks.
    let (mut paid_crafts, mut upper) = (0, offered_crafts);
    while paid_crafts < upper {
        let crafts = upper - (upper - paid_crafts) / 2;
        let cost = &batch.ordinary * Exact::from(crafts)
            + &batch.bonus * Exact::from(bonuses_through(crafts - 1)?);
        if cost <= remaining {
            paid_crafts = crafts;
        } else {
            upper = crafts - 1;
        }
    }
    let ordinary_cost = &batch.ordinary * Exact::from(paid_crafts);
    let earned_bonus = bonuses_through(paid_crafts)?;
    let paid_bonus = affordable(&(&remaining - &ordinary_cost), &batch.bonus, earned_bonus)?;
    let paid = pending_cost + ordinary_cost + &batch.bonus * Exact::from(paid_bonus);
    let mut limits = MachineLimits::default();
    if paid_bonus < earned_bonus {
        limits.bonus = pending_bonus + paid_bonus;
    } else {
        limits.ordinary = pending_ordinary + paid_crafts;
    }
    Ok((paid, limits))
}

fn room_to_remove(excess: &Exact, per_batch: &Exact, available: u32) -> u32 {
    if per_batch == &zero() || available == 0 {
        return 0;
    }
    let batches = excess / per_batch;
    let (n, d) = (batches.numer().unwrap(), batches.denom().unwrap());
    let ceil = (n / d)
        .to_u32()
        .unwrap_or(u32::MAX)
        .saturating_add(u32::from(n % d != 0_u64.into()));
    ceil.min(available)
}

impl Model<'_> {
    fn ledger(&self, work: &[Work], boundaries: &[Exact]) -> Vec<Ledger> {
        let mut ledgers: Vec<_> = self.pools.iter().map(|_| Ledger::default()).collect();
        for (machine, work) in self.participants.iter().zip(work) {
            for (&pool, batch) in &machine.batches {
                ledgers[pool].used += &batch.used * Exact::from(work.starts);
                ledgers[pool].made += batch.made(work);
            }
        }
        for (edge, amount) in self.edges.iter().zip(boundaries) {
            match edge.spec.direction {
                Direction::Input => ledgers[edge.pool].imported += amount,
                Direction::Output => ledgers[edge.pool].exported += amount,
            }
        }
        ledgers
    }

    fn batch_limits(&self) -> Vec<PoolLimits> {
        let mut limits = vec![PoolLimits::default(); self.pools.len()];
        for (index, machine) in self.participants.iter().enumerate() {
            for (&pool, batch) in &machine.batches {
                let capacity = &self.capacities[pool];
                let mut machine_limits = MachineLimits::default();
                if &batch.used > capacity {
                    machine_limits.starts = 0;
                }
                if &batch.ordinary > capacity {
                    machine_limits.ordinary = 0;
                }
                if &batch.bonus > capacity {
                    machine_limits.bonus = 0;
                }
                if machine_limits != MachineLimits::default() {
                    limits[pool].machines.insert(index, machine_limits);
                }
            }
        }
        limits
    }

    fn allocate(
        &self,
        states: &[MachineState],
        limits: &[PoolLimits],
        replacement: Option<(usize, &PoolLimits)>,
    ) -> Fallible<Allocation> {
        let mut machine_limits = vec![MachineLimits::default(); self.participants.len()];
        let mut boundaries: Vec<_> = self.edges.iter().map(|edge| edge.planned.clone()).collect();
        for (pool, limits) in limits.iter().enumerate() {
            let limits = match replacement {
                Some((index, replacement)) if pool == index => replacement,
                _ => limits,
            };
            for (&index, limit) in &limits.machines {
                machine_limits[index].restrict(limit);
            }
            for (&index, limit) in &limits.boundaries {
                boundaries[index] = limit.clone();
            }
        }
        let work = self
            .participants
            .iter()
            .zip(states)
            .zip(machine_limits)
            .map(|((machine, opening), limits)| {
                let mut work = Work::new(machine, opening, limits);
                work.refresh(machine, opening)?;
                Ok(work)
            })
            .collect::<Fallible<Vec<_>>>()?;
        let ledgers = self.ledger(&work, &boundaries);
        Ok(Allocation {
            work,
            boundaries,
            ledgers,
        })
    }

    /// Split the available volume in proportion to each machine and declared
    /// boundary quota. After rounding to whole machine batches, offer the
    /// remainder to machines and then boundaries in candidate order. Both the
    /// split and the remainder order are period reporting conventions.
    fn reconcile_shortage(
        &self,
        pool: usize,
        ledger: &Ledger,
        closing: &Exact,
        work: &[Work],
        limits: &mut PoolLimits,
    ) -> Fallible<()> {
        let demand = &ledger.used + &ledger.exported;
        let available = &demand + closing;
        let share = &available / &demand;
        let mut remaining = available - &ledger.exported * &share;
        let mut shares = Vec::new();
        for (index, (machine, work)) in self.participants.iter().zip(work).enumerate() {
            if let Some(batch) = machine
                .batches
                .get(&pool)
                .filter(|batch| batch.used > zero())
            {
                let kept = count(&(&share * Exact::from(work.starts)))?;
                remaining -= &batch.used * Exact::from(kept);
                shares.push((index, &batch.used, work.starts, kept));
            }
        }
        for (index, amount, starts, kept) in shares {
            let restored = affordable(&remaining, amount, starts - kept)?;
            remaining -= amount * Exact::from(restored);
            if kept + restored < starts {
                limits.machines.entry(index).or_default().starts = kept + restored;
            }
        }
        self.restore_boundaries(pool, Direction::Output, &share, remaining, limits);
        Ok(())
    }

    /// Share space with declared imports by the same convention as shortage.
    /// A machine that encounters a blocked payout may make fewer later payouts
    /// than its share would fit. Use its refreshed production before sharing
    /// the remaining space.
    fn reconcile_overflow(
        &self,
        pool: usize,
        ledger: &Ledger,
        closing: &Exact,
        work: &[Work],
        states: &[MachineState],
        limits: &mut PoolLimits,
    ) -> Fallible<()> {
        let supply = &ledger.made + &ledger.imported;
        let space = &supply - &(closing - &self.capacities[pool]);
        let share = &space / &supply;
        let mut remaining = space - &ledger.imported * &share;
        let producers = self.participants.iter().zip(work).zip(states).enumerate();
        let mut shares = Vec::new();
        for (index, ((machine, work), state)) in producers {
            let Some(batch) = machine.batches.get(&pool) else {
                continue;
            };
            let offered = batch.made(work);
            if offered > zero() {
                let (paid, cap) = payout_share(machine, work, state, batch, &(&offered * &share))?;
                remaining -= &paid;
                shares.push((index, machine, work, state, batch, paid, cap));
            }
        }
        for (index, machine, work, state, batch, paid, cap) in shares {
            let (expanded, expanded_cap) =
                payout_share(machine, work, state, batch, &(&paid + &remaining))?;
            let cap = if expanded > paid {
                remaining -= expanded - paid;
                expanded_cap
            } else {
                cap
            };
            if cap != MachineLimits::default() {
                limits.machines.entry(index).or_default().restrict(&cap);
            }
        }
        self.restore_boundaries(pool, Direction::Input, &share, remaining, limits);
        Ok(())
    }

    fn restore_boundaries(
        &self,
        pool: usize,
        direction: Direction,
        share: &Exact,
        mut remaining: Exact,
        limits: &mut PoolLimits,
    ) {
        for (index, edge) in self.edges.iter().enumerate() {
            if edge.pool != pool || edge.spec.direction != direction {
                continue;
            }
            let retained = &edge.planned * share;
            let restored = (&edge.planned - &retained).min(remaining.clone());
            remaining -= &restored;
            let actual = retained + restored;
            if actual < edge.planned {
                limits.boundaries.insert(index, actual);
            }
        }
    }

    fn run(&self, stock: &[Exact], states: &[MachineState]) -> Fallible<PeriodResult> {
        let batches = self.batch_limits();
        let mut limits = batches.clone();
        let mut allocation = self.allocate(states, &limits, None)?;
        for _ in 0..=MAX_RECONCILIATIONS {
            let mut changed = false;
            for (pool, opening) in stock.iter().enumerate() {
                let capacity = &self.capacities[pool];
                let mut next = batches[pool].clone();
                let probe;
                let unconstrained = if limits[pool] == next {
                    &allocation
                } else {
                    // Rebuild from the candidate with only this pool's volume
                    // limits removed. Other pools can change the demand or
                    // supply that previously justified a cut here.
                    probe = self.allocate(states, &limits, Some((pool, &next)))?;
                    &probe
                };
                let ledger = &unconstrained.ledgers[pool];
                let closing = ledger.closing(opening);
                if closing < zero() {
                    self.reconcile_shortage(
                        pool,
                        ledger,
                        &closing,
                        &unconstrained.work,
                        &mut next,
                    )?;
                } else if closing > *capacity {
                    self.reconcile_overflow(
                        pool,
                        ledger,
                        &closing,
                        &unconstrained.work,
                        states,
                        &mut next,
                    )?;
                }
                if next != limits[pool] {
                    limits[pool] = next;
                    allocation = self.allocate(states, &limits, None)?;
                    changed = true;
                }
            }
            if !changed {
                let feasible = allocation
                    .ledgers
                    .iter()
                    .zip(stock)
                    .zip(&self.capacities)
                    .all(|((ledger, opening), capacity)| {
                        let closing = ledger.closing(opening);
                        closing >= zero() && closing <= *capacity
                    });
                if feasible {
                    return self.report(stock, states, allocation, &limits);
                }
                break;
            }
        }
        Err(Issue::Unsolved)
    }

    fn report(
        &self,
        stock: &[Exact],
        states: &[MachineState],
        allocation: Allocation,
        limits: &[PoolLimits],
    ) -> Fallible<PeriodResult> {
        let Allocation {
            work,
            boundaries,
            ledgers,
        } = allocation;
        let mut shortfalls = vec![zero(); self.pools.len()];
        let mut blockages = vec![zero(); self.pools.len()];
        for (edge, actual) in self.edges.iter().zip(&boundaries) {
            match edge.spec.direction {
                Direction::Input => blockages[edge.pool] += &edge.planned - actual,
                Direction::Output => shortfalls[edge.pool] += &edge.planned - actual,
            }
        }
        let mut met_quotas = true;
        let mut machines = Vec::new();
        for (index, ((machine, work), opening)) in
            self.participants.iter().zip(work).zip(states).enumerate()
        {
            let quota = machine.spec.quota;
            let ordinary = sum_counts(quota.ordinary, opening.pending_ordinary)?;
            let bonus = sum_counts(quota.bonus, opening.pending_bonus)?;
            met_quotas &= work.starts == quota.ordinary
                && work.completions == quota.ordinary
                && work.ordinary_paid == ordinary
                && work.bonus_paid == bonus;

            let mut fed = Work::new(
                machine,
                opening,
                MachineLimits {
                    ordinary: work.ordinary_limit,
                    bonus: work.bonus_limit,
                    ..Default::default()
                },
            );
            fed.refresh(machine, opening)?;
            let missed = fed.starts - work.starts;
            for (&pool, batch) in &machine.batches {
                if missed > 0 && batch.used > zero() {
                    // Each ingredient pool can independently limit these starts.
                    // Keep the actual transfers of the other participants fixed.
                    let extra = if batch.used > self.capacities[pool] {
                        0
                    } else {
                        affordable(&ledgers[pool].closing(&stock[pool]), &batch.used, missed)?
                    };
                    shortfalls[pool] += &batch.used * Exact::from(missed - extra);
                }
                let Some(cap) = limits[pool].machines.get(&index) else {
                    continue;
                };
                if cap.ordinary == u32::MAX && cap.bonus == u32::MAX {
                    continue;
                }
                // Keep every start limit and the other pools' payout limits.
                let mut uncapped_limits = MachineLimits {
                    starts: cap.starts,
                    ..Default::default()
                };
                for (other_pool, other_limits) in limits.iter().enumerate() {
                    if other_pool == pool {
                        continue;
                    }
                    if let Some(other_cap) = other_limits.machines.get(&index) {
                        uncapped_limits.restrict(other_cap);
                    }
                }
                let mut uncapped = Work::new(machine, opening, uncapped_limits);
                uncapped.refresh(machine, opening)?;
                blockages[pool] += batch.made(&uncapped) - batch.made(&work);
            }
            let inputs = machine
                .inputs
                .iter()
                .map(|port| {
                    Ok(PortResult {
                        box_id: port.box_id.into(),
                        planned: units(&(&port.amount * Exact::from(quota.ordinary)))?,
                        actual: units(&(&port.amount * Exact::from(work.starts)))?,
                        rejected: units(
                            &(&port.amount * Exact::from(quota.ordinary - work.starts)),
                        )?,
                    })
                })
                .collect::<Fallible<Vec<_>>>()?;
            let outputs = machine
                .outputs
                .iter()
                .map(|port| {
                    let amount = |ordinary, bonus| {
                        units(
                            &(&port.amount * Exact::from(ordinary)
                                + &port.bonus * Exact::from(bonus)),
                        )
                    };
                    Ok(PortResult {
                        box_id: port.box_id.into(),
                        planned: amount(ordinary, bonus)?,
                        actual: amount(work.ordinary_paid, work.bonus_paid)?,
                        rejected: amount(ordinary - work.ordinary_paid, bonus - work.bonus_paid)?,
                    })
                })
                .collect::<Fallible<Vec<_>>>()?;
            machines.push(MachineResult {
                id: machine.spec.id.clone(),
                starts: work.starts,
                completions: work.completions,
                ordinary_paid: work.ordinary_paid,
                bonus_paid: work.bonus_paid,
                closing: work.closing(opening)?,
                inputs,
                outputs,
            });
        }
        let constraint = |amount: Exact, cause| {
            if amount > zero() {
                Ok(Some(Shortfall {
                    amount: units(&amount)?,
                    cause,
                }))
            } else {
                Ok(None)
            }
        };
        let pools = self
            .pools
            .iter()
            .zip(&self.capacities)
            .zip(stock)
            .zip(ledgers)
            .zip(shortfalls)
            .zip(blockages)
            .map(
                |(((((pool, capacity), opening), ledger), shortfall), blockage)| {
                    Ok(PoolResult {
                        id: pool.id.clone(),
                        capacity: units(capacity)?,
                        opening: units(opening)?,
                        made: units(&ledger.made)?,
                        used: units(&ledger.used)?,
                        imported: units(&ledger.imported)?,
                        exported: units(&ledger.exported)?,
                        closing: units(&ledger.closing(opening))?,
                        draw: units(&(&ledger.used + &ledger.exported))?,
                        shortfall: constraint(shortfall, ConstraintCause::Starvation)?,
                        blockage: constraint(blockage, ConstraintCause::OutputBlockage)?,
                    })
                },
            )
            .collect::<Fallible<Vec<_>>>()?;
        let boundaries = self
            .edges
            .iter()
            .zip(boundaries)
            .map(|(edge, actual)| {
                met_quotas &= actual == edge.planned;
                Ok(BoundaryResult {
                    id: edge.spec.id.clone(),
                    planned: units(&edge.planned)?,
                    actual: units(&actual)?,
                    cause: (actual < edge.planned).then_some(match edge.spec.direction {
                        Direction::Input => ConstraintCause::OutputBlockage,
                        Direction::Output => ConstraintCause::Starvation,
                    }),
                })
            })
            .collect::<Fallible<Vec<_>>>()?;
        Ok(PeriodResult {
            pools,
            machines,
            boundaries,
            met_quotas,
        })
    }
}

/// Check a candidate twice with the same quotas and boundaries. A feasible partial
/// result accounts for its own actual batches. A steady result requires the full
/// candidate on both repeats and equal opening and closing stock and machine phase.
pub fn judge(candidate: &Candidate) -> Fallible<Judgement> {
    let period_ticks = candidate
        .period
        .repeat_ticks
        .checked_mul(candidate.period.repeats)
        .filter(|&ticks| ticks > 0)
        .ok_or(Issue::InvalidPeriod)?;
    let model = Model::compile(candidate, period_ticks)?;
    let stock = candidate
        .pools
        .iter()
        .map(|pool| exact(pool.opening))
        .collect::<Fallible<Vec<_>>>()?;
    let opening: Vec<_> = candidate
        .machines
        .iter()
        .map(|machine| machine.opening)
        .collect();
    let first = model.run(&stock, &opening)?;
    let next_stock = first
        .pools
        .iter()
        .map(|pool| exact(pool.closing))
        .collect::<Fallible<Vec<_>>>()?;
    let next_opening: Vec<_> = first
        .machines
        .iter()
        .map(|machine| machine.closing)
        .collect();
    let second = model.run(&next_stock, &next_opening)?;
    let stock_changed = [&first, &second]
        .iter()
        .any(|period| period.pools.iter().any(|pool| pool.opening != pool.closing));
    let verdict = if first.met_quotas && stock_changed {
        Verdict::FiniteBuffering
    } else if !first.met_quotas || !second.met_quotas || model.capacities.contains(&zero()) {
        Verdict::Constrained
    } else if first
        .machines
        .iter()
        .zip(&opening)
        .any(|(machine, &state)| machine.closing != state)
        || second
            .machines
            .iter()
            .zip(&next_opening)
            .any(|(machine, &state)| machine.closing != state)
    {
        Verdict::MachineStateChanged
    } else {
        Verdict::Steady
    };
    Ok(Judgement {
        period_ticks,
        verdict,
        first,
        second,
    })
}
