//! `finalHistoryOf` (plan/unclocked-run.ts 1564-1595): the transfers of the recorded run as the windows of the plan are
//! read off them, a pure function over the history the trackers recorded (`run::TransferHistory`) and the plan. The
//! steps are those of crafting/sequence/inventory-transfer-history.ts and unclocked-run.ts 2563-2589; the last step,
//! `windowsOfThePlanWhereInsertersRunFree`, is refused by name where it changes anything (an inserter left always
//! enabled).
#![forbid(unsafe_code)]

use crate::config::Labels;
use crate::plan::{Plan, PlanBuild};
use crate::planning::{output_mode_is_normal, reduce_ranges};
use crate::run::TransferHistory;
use crate::world::World;

type Res<T> = Result<T, String>;

/// One transfer of the final history (`InventoryTransfer`): its item, its range of ticks (inclusive; a part-tick window
/// cycle makes them doubles), the amount, and where it was picked up before the run
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub item: String,
    pub start: f64,
    pub end: f64,
    pub amount: f64,
    /// `pickup_tick_before_run`: None where the window has no such key (the trim's and the run-free windows),
    /// `Some(None)` where it has the key with no tick (undefined), `Some(Some(tick))`
    pub before_run: Option<Option<f64>>,
}

/// Each entity with its windows, in the history's Map order
pub type FinalHistory = Vec<(String, Vec<Window>)>;

fn kind(id: &str) -> &str {
    id.split(':').next().unwrap_or_default()
}

/// `finalHistoryOf`, the window cycle `w` being `duration.ticks`. `planned_build`: the run ran the planned build itself
/// (no cold start). The trim looks an inserter up in the plan's swing counts by its `EntityId` object, and a cold start
/// runs a build made anew, whose ids are other objects: there no inserter is found, and none is trimmed (read off the
/// histories of every run of a sample's generation). Each entity's windows end sorted by their start, as the history's
/// print sorts them in place (inventory-transfer-history.ts 268), whether the logger writes or not.
pub fn final_history(raw: &TransferHistory, world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, w: f64, planned_build: bool) -> Res<FinalHistory> {
    let free = always_enabled(b);
    if let (Some(id), true) = (free.first(), plan.counts_destroyed()) {
        return Err(format!("windowsOfThePlanWhereInsertersRunFree: {id} is left always enabled under a destroyed target"));
    }
    let history: FinalHistory = raw
        .entities
        .iter()
        .map(|(id, records)| {
            let windows = records
                .iter()
                .map(|r| Window { item: raw.items[r.item].clone(), start: r.start as f64, end: r.end as f64, amount: r.amount, before_run: Some(r.before_run.flatten().map(|b| b as f64)) })
                .collect();
            (id.clone(), windows)
        })
        .collect();
    let merged: FinalHistory = history.into_iter().map(|(id, windows)| (id, merge_overlapping(&windows))).collect();
    let corrected = correct_negative_offsets(merged);
    let mut out = Vec::with_capacity(corrected.len());
    for (id, windows) in corrected {
        // a drill's runs (`DrillTransferTracker`) are neither trimmed nor clipped (`!Entity.isInserter`)
        let mut windows = if kind(&id) == "drill" {
            windows
        } else {
            let a = b.inserters.iter().find(|a| a.key == id).ok_or(format!("{id}: a transfer of an entity that is not an inserter or drill of the build"))?;
            let windows = if planned_build { trim_ends(world, labels, b, plan, &id, windows, w)? } else { windows };
            clip_belt_filler(a, plan, windows)
        };
        windows.sort_by(|x, y| x.start.total_cmp(&y.start));
        out.push((id, windows));
    }
    if !free.is_empty() {
        run_free(&mut out, b, plan, &free, w)?;
    }
    Ok(out)
}

/// `MACHINE_HANDS_SURPLUS`, `HANDS_PER_MACHINE_WINDOW`, `OUTPUT_WINDOW_LAST_PICKUP_TICKS` (unclocked-run.ts)
const MACHINE_HANDS_SURPLUS: f64 = 1.43;
const HANDS_PER_MACHINE_WINDOW: f64 = 2.0;
const OUTPUT_WINDOW_LAST_PICKUP_TICKS: f64 = 4.0;

/// `windowsOfThePlanWhereInsertersRunFree` (unclocked-run.ts 2622-2706), in a build with inserters left always enabled
/// (`free`): the inserters at the build's ends get the windows of the plan, each in its place in the history's order, or
/// last where it has none. Its windows come in order of their starts, as the print would sort them.
fn run_free(history: &mut FinalHistory, b: &PlanBuild, plan: &Plan, free: &[String], w: f64) -> Res<()> {
    let first = plan.output_machines.first().ok_or("windowsOfThePlanWhereInsertersRunFree: no output machine")?;
    let target = b.machines.iter().find(|m| &m.key == first).ok_or(format!("{first}: not a machine of the build"))?.main().to_string();
    let cycle = plan.total_duration_ticks.to_decimal();
    let window = |item: &str, start: f64, end: f64, amount: f64| Window { item: item.to_string(), start, end, amount, before_run: None };
    for t in &plan.transfers {
        let Some(a) = b.inserters.iter().find(|a| a.key == t.entity) else { continue };
        let item = t.items.first().map(|i| i.0.as_str()).ok_or(format!("{}: a planned transfer of no item", a.key))?;
        let drop = a.drop_ticks.clone()?;
        let total = a.pickup_ticks + drop + 2.0 * a.swing_ticks;
        let source_machine = b.machines.iter().find(|m| m.key == a.source);
        let windows = match source_machine {
            Some(m) if m.main() == target && kind(&a.sink) != "machine" => {
                if t.total.denominator() != 1.0 {
                    continue;
                }
                let swings = t.total.numerator();
                let ticks = total * (swings - 1.0) + OUTPUT_WINDOW_LAST_PICKUP_TICKS;
                let mut out = Vec::new();
                let mut c = 0.0;
                while (c * cycle).floor() + ticks < w {
                    let start = (c * cycle).floor();
                    out.push(window(&target, start, start + ticks, swings * t.stack));
                    c += 1.0;
                }
                out
            }
            Some(_) if kind(&a.sink) == "machine" && !free.contains(&a.key) => {
                let needed = t.needed.as_ref().unwrap_or(&t.total).to_decimal() * w / cycle;
                let n = 1f64.max((needed * MACHINE_HANDS_SURPLUS / HANDS_PER_MACHINE_WINDOW - 1e-9).ceil());
                let ticks = (total * (HANDS_PER_MACHINE_WINDOW - 1.0) + 1.0).min(1f64.max((w / n).floor() - 1.0));
                let amount = 1f64.max(crate::numbers::js_round(needed * t.stack / n));
                (0..n as i64).map(|k| {
                    let start = (k as f64 * w / n).floor();
                    window(item, start, (start + ticks).min(w.floor() - 1.0), amount)
                }).collect()
            }
            None if kind(&a.source) == "belt" && kind(&a.sink) == "machine" => {
                let lane_stack = b.belt_lane_stacks.iter().find(|(id, _)| *id == a.source).and_then(|(_, l)| l.iter().find(|(i, _)| i == item)).map_or(t.stack, |l| l.1);
                let pickup = (t.stack / lane_stack).ceil();
                let hand = pickup + a.swing_ticks + drop + 2.0 * pickup;
                let swing = pickup + 2.0 * a.swing_ticks + drop;
                let into_output = b.machines.iter().any(|m| m.key == a.sink && m.main() == target);
                if into_output {
                    let hands = (t.total.to_decimal() - 1e-9).ceil();
                    let ticks = (swing * (hands - 1.0) + hand).min(cycle.floor() - 1.0);
                    let mut out = Vec::new();
                    let mut c = 0.0;
                    while (c * cycle).floor() + ticks < w {
                        let start = (c * cycle).floor();
                        out.push(window(item, start, start + ticks, hands * t.stack));
                        c += 1.0;
                    }
                    out
                } else {
                    let hands = (t.total.to_decimal() * w / cycle - 1e-9).ceil();
                    (0..hands as i64).map(|k| {
                        let start = (k as f64 * w / hands).floor();
                        window(item, start, (start + hand).min(w.floor() - 1.0), t.stack)
                    }).collect()
                }
            }
            _ => continue,
        };
        match history.iter_mut().find(|(id, _)| *id == a.key) {
            Some(entry) => entry.1 = windows,
            None => history.push((a.key.clone(), windows)),
        }
    }
    Ok(())
}

/// `mergeOverlappingRanges` of one entity: by item in the order first seen, the ranges reduced (a tick apart merges),
/// each transfer's amount added to the merged range it lies in, and the earliest pickup before the run kept
fn merge_overlapping(windows: &[Window]) -> Vec<Window> {
    let mut items: Vec<&str> = Vec::new();
    for t in windows {
        if !items.contains(&t.item.as_str()) {
            items.push(&t.item);
        }
    }
    let mut out = Vec::new();
    for item in items {
        let of_item: Vec<&Window> = windows.iter().filter(|t| t.item == item).collect();
        let ranges: Vec<(f64, f64)> = of_item.iter().map(|t| (t.start, t.end)).collect();
        let merged = reduce_ranges(&ranges);
        let mut amounts = vec![0.0; merged.len()];
        let mut pickups: Vec<Option<f64>> = vec![None; merged.len()];
        for t in of_item {
            // the last merged range that starts at or before the transfer (the TypeScript's bisection)
            let k = merged.partition_point(|r| r.0 <= t.start).max(1) - 1;
            amounts[k] += t.amount;
            if let Some(Some(p)) = t.before_run {
                pickups[k] = Some(pickups[k].map_or(p, |e: f64| e.min(p)));
            }
        }
        out.extend(merged.iter().enumerate().map(|(k, r)| Window { item: item.to_string(), start: r.0, end: r.1, amount: amounts[k], before_run: Some(pickups[k]) }));
    }
    out
}

/// `correctNegativeOffsets`: every tick moved so the earliest start is 1
fn correct_negative_offsets(history: FinalHistory) -> FinalHistory {
    let minimum = history.iter().flat_map(|(_, ws)| ws.iter().map(|t| t.start)).fold(f64::INFINITY, f64::min);
    let offset = minimum - 1.0;
    history
        .into_iter()
        .map(|(id, ws)| {
            let ws = ws.into_iter().map(|t| Window { start: t.start - offset, end: t.end - offset, before_run: Some(t.before_run.flatten().map(|p| p - offset)), ..t }).collect();
            (id, ws)
        })
        .collect()
}

/// `trimEndsToAvoidBackSwingWakeLists` for one inserter: its ends pulled back by its return swing where it takes from a
/// chest, or from a machine in the normal mode; a pickup before the run given a window at the end of the window cycle
fn trim_ends(world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, id: &str, windows: Vec<Window>, w: f64) -> Res<Vec<Window>> {
    let a = b.inserters.iter().find(|a| a.key == id).ok_or(format!("{id}: not an inserter of the build"))?;
    // a belt-fed inserter, one outside the plan, and one dropping into a chest stay whole
    if kind(&a.source) == "belt" || !plan.transfers.iter().any(|t| t.entity == id) || kind(&a.sink) == "chest" {
        return Ok(windows);
    }
    let offset = match kind(&a.source) {
        "chest" => -a.swing_ticks,
        "machine" if output_mode_is_normal(world, labels, b, plan, a)? => -a.swing_ticks,
        "machine" => 0.0,
        other => return Err(format!("{id}: a source of the kind {other}")),
    };
    let mut out = Vec::new();
    for t in windows {
        let in_run = Window { item: t.item.clone(), start: t.start, end: t.end + offset, amount: t.amount, before_run: None };
        let end = in_run.end;
        out.push(in_run);
        if let Some(Some(p)) = t.before_run {
            let wrapped = p + w;
            out.push(Window { item: t.item, start: wrapped, end: wrapped.max((end + w).min(t.start + w - 1.0)), amount: 0.0, before_run: None });
        }
    }
    out.retain(|t| t.end - t.start > 0.0 || (t.amount == 0.0 && t.end - t.start >= 0.0));
    Ok(out)
}

/// `clipBeltFillerWindows` for one inserter: a belt filler, or an output taker from a chest into a chest, ends its
/// window before its swing back
fn clip_belt_filler(a: &crate::plan::PlanInserter, plan: &Plan, windows: Vec<Window>) -> Vec<Window> {
    let output = plan.all_output_inserters.contains(&a.key);
    let belt_filler = !output && kind(&a.source) == "machine" && kind(&a.sink) == "belt";
    let container_output = output && kind(&a.source) == "chest" && kind(&a.sink) == "chest";
    if !belt_filler && !container_output {
        return windows;
    }
    let return_swing = a.swing_ticks + 1.0;
    let min_window = a.pickup_ticks + 2.0;
    windows
        .into_iter()
        .map(|t| {
            let duration = t.end - t.start;
            let kept = duration.min(min_window.max(duration - return_swing));
            Window { end: t.start + kept - 1.0, ..t }
        })
        .collect()
}

/// `alwaysEnabledInserters`: an inserter from a machine of a loop of machines (`loopInserters`) into a machine
pub fn always_enabled(b: &PlanBuild) -> Vec<String> {
    let between: Vec<(&str, &str)> = b.inserters.iter().filter(|a| kind(&a.source) == "machine" && kind(&a.sink) == "machine").map(|a| (a.source.as_str(), a.sink.as_str())).collect();
    let reaches = |from: &str, to: &str| -> bool {
        let (mut seen, mut queue) = (Vec::new(), vec![from]);
        while let Some(current) = queue.pop() {
            if current == to {
                return true;
            }
            if seen.contains(&current) {
                continue;
            }
            seen.push(current);
            queue.extend(between.iter().filter(|(s, _)| *s == current).map(|(_, t)| *t));
        }
        false
    };
    let loop_machines: Vec<&str> = between.iter().filter(|(s, t)| reaches(t, s)).flat_map(|(s, t)| [*s, *t]).collect();
    b.inserters.iter().filter(|a| loop_machines.contains(&a.source.as_str()) && kind(&a.sink) == "machine").map(|a| a.key.clone()).collect()
}
