//! Replay a recorded output block on the ordinary one-copy run after its starting clock has settled.
use crate::config::Labels;
use crate::loss::{self, Loss};
use crate::plan::PlanBuild;
use crate::world::{ControlKind, InvKind, World};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Seed {
    machine: String,
    output_inserter: String,
    stock: f64,
    ingredient: f64,
    progress: f64,
    bonus_progress: f64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    settle_ticks: usize,
    clock_place: i64,
    stock_item: String,
    ingredient_item: String,
    seeds: Vec<Seed>,
    rows: usize,
    cut_after_row: usize,
    restore_after_row: usize,
}

/// Advance to a clock position after the requested settling interval.
pub(crate) fn settle(world: &mut World, ticks: usize, place: Option<i64>) -> Result<(), String> {
    for _ in 0..ticks { crate::step(world)?; }
    if let Some(place) = place {
        let (offset, period) = world.inserters.iter().find_map(|a| match a.control.kind {
            ControlKind::Clock { offset, window_cycle_ticks, scale: 1, .. } => Some((offset, window_cycle_ticks)),
            _ => None,
        }).ok_or("replay trace: no whole-tick clock to align")?;
        if !(0..period).contains(&place) { return Err("replay trace: clock position outside the period".into()); }
        while (world.tick + offset).rem_euclid(period) != place { crate::step(world)?; }
    }
    Ok(())
}

pub fn record(world: &mut World, labels: &Labels, build: &PlanBuild, request: &Request) -> Result<Vec<Vec<[f64; 2]>>, String> {
    if request.rows > 100_000 || request.settle_ticks > 100_000 || request.seeds.is_empty() || request.seeds.len() > world.machines.len() ||
        request.restore_after_row >= request.rows || request.cut_after_row >= request.restore_after_row {
        return Err("output block trace: invalid seed or recording range".into());
    }
    let item = |name: &String| world.items.iter().position(|it| it == name).ok_or_else(|| format!("output block trace: no item {name}"));
    let stock = item(&request.stock_item)?;
    let ingredient = item(&request.ingredient_item)?;
    let probes = request.seeds.iter().map(|seed| {
        let m = labels.machines.iter().position(|id| id == &seed.machine)
            .ok_or_else(|| format!("output block trace: no machine {}", seed.machine))?;
        let a = labels.inserters.iter().position(|(id, _)| id == &seed.output_inserter)
            .ok_or_else(|| format!("output block trace: no inserter {}", seed.output_inserter))?;
        Ok((m, a))
    }).collect::<Result<Vec<_>, String>>()?;
    settle(world, request.settle_ticks, Some(request.clock_place))?;
    for (&(m, _), seed) in probes.iter().zip(&request.seeds) {
        let machine = &mut world.machines[m];
        machine.inventory.set(stock, seed.stock);
        match machine.ingredient_inventory(ingredient) {
            InvKind::Inventory => machine.inventory.set(ingredient, seed.ingredient),
            InvKind::SelfIngredients => machine.self_inventory.set(ingredient, seed.ingredient),
        }
        machine.seconds = seed.progress * machine.recipe_seconds;
        machine.bonus_progress = seed.bonus_progress;
    }
    world.machines_changed();
    let gates = loss::switch_of(world, labels, build, &Loss::Output { item: request.stock_item.clone() }, None);
    let mut rows = Vec::with_capacity(request.rows);
    for row in 0..request.rows {
        rows.push(probes.iter().map(|&(m, a)| [world.machines[m].inventory.get(stock), world.inserters[a].held.map_or(0.0, |(_, n)| n)]).collect());
        if row == request.cut_after_row || row == request.restore_after_row {
            loss::set_gates(world, &gates, stock, row == request.cut_after_row);
        }
        crate::step(world)?;
    }
    Ok(rows)
}
