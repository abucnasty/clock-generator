use super::config::{Config, DrillDropKind};
use serde_json::Value;
use std::collections::HashSet;

fn tile_centre(value: Option<&Value>) -> Option<(f64, f64)> {
    let value = value?;
    let x = value.get("x")?.as_f64()?;
    let y = value.get("y")?.as_f64()?;
    ((x - 0.5).fract() == 0.0 && (y - 0.5).fract() == 0.0).then_some((x, y))
}

pub(crate) fn check(config: &Config) -> Result<(), String> {
    for machine in &config.machines {
        if machine.result_target.as_ref().is_some_and(|target| target.member("type") == "belt") {
            return Err(format!("machine:{} result_target.type: machines that place results, including recyclers, cannot target a belt", machine.id));
        }
    }
    let mut sources = HashSet::new();
    for drill in config.drills.iter().flat_map(|drills| &drills.configs) {
        let refuse = |field, message| format!("drill:{} {field}: {message}", drill.id);
        let target = &drill.target;
        if target.kind != "belt" {
            if target.drop.is_some() {
                return Err(refuse("target.drop", "a drill side drop requires a belt target"));
            }
            continue;
        }
        if drill.kind != "big-mining-drill" {
            return Err(format!("drill:{} type: {} cannot feed a belt. Use big-mining-drill.", drill.id, drill.kind));
        }
        if drill.mined_item_name.name != "stone" {
            return Err(refuse("mined_item_name", "a drill that feeds a belt must mine stone"));
        }
        if drill.speed_bonus != 0.0 {
            return Err(refuse("speed_bonus", "a drill that feeds a belt needs zero speed bonus"));
        }
        if drill.productivity != 0.0 {
            return Err(refuse("productivity", "a drill that feeds a belt needs zero productivity"));
        }
        let (x, y) = tile_centre(drill.position.as_ref()).ok_or_else(|| refuse("position", "the drill needs its tile centre"))?;
        if drill.direction.as_ref().and_then(Value::as_f64) != Some(0.0) {
            return Err(refuse("direction", "a drill that feeds a belt must face north (0)"));
        }
        if config.setpoint.copies.is_some_and(|copies| copies != 1.0) {
            return Err(refuse("setpoint.copies", "a drill that feeds a belt requires one copy"));
        }
        if drill.overrides.as_ref().is_some_and(|overrides| {
            overrides.extra_window_ticks.is_some() || overrides.enable_control.as_ref().is_some_and(|control| control.mode != "ALWAYS")
        }) {
            return Err(refuse("overrides", "a drill that feeds a belt can only use ALWAYS control"));
        }
        if target.stop_margin.is_some() {
            return Err(refuse("target.stop_margin", "stop_margin requires a machine target"));
        }
        let drop = target.drop.as_ref().ok_or_else(|| refuse("target.drop", "a drill needs a belt side drop"))?;
        if drop.kind != Some(DrillDropKind::SideStraight) {
            return Err(refuse("target.drop.kind", "use side-straight for a drill side drop"));
        }
        if drop.lane != Some(2) {
            return Err(refuse("target.drop.lane", "a drill must place on the right lane (2)"));
        }
        if drop.tile != Some(2) {
            return Err(refuse("target.drop.tile", "a drill must place on tile 2"));
        }
        if drop.front_end_position != Some(6.0) {
            return Err(refuse("target.drop.front_end_position", "the downstream boundary is 6"));
        }
        let belt = config.belts.iter().find(|belt| belt.id == target.id)
            .ok_or_else(|| refuse("target.id", "the target belt is missing from the configuration"))?;
        if !sources.insert(belt.id) {
            return Err(refuse("target", "only one drill can feed this belt"));
        }
        if belt.kind != "turbo-transport-belt" {
            return Err(refuse("belt.type", "a drill must feed a turbo-transport-belt"));
        }
        if belt.flow_direction != Some(4.0) {
            return Err(refuse("belt.flow_direction", "the drill's belt must run east (4)"));
        }
        let [left, right] = belt.lanes.as_slice() else {
            return Err(refuse("belt.lanes", "the drill needs two belt lanes"));
        };
        if left.ingredient.is_some() || right.ingredient.as_ref() != Some(&drill.mined_item_name) {
            return Err(refuse("belt.lanes.ingredient", "the left lane is empty and the right lane carries stone"));
        }
        if right.stack_size != 4.0 {
            return Err(refuse("belt.lanes.stack_size", "the stone lane needs a stack size of 4"));
        }
        let ends = crate::build::judged_lane_ends(&belt.lanes);
        if ends.iter().any(|end| *end != Some(true)) || [left, right].iter().any(|lane| lane.consumption_per_second.is_some()) {
            return Err(refuse("belt.lanes.lane_end", "both lanes must have a dead end"));
        }
        if right.supply_rate.is_some() {
            return Err(refuse("belt.lanes.supply_rate", "omit supply_rate on the drill-fed lane"));
        }
        if [left, right].iter().any(|lane| lane.underground_entrances.as_ref().is_some_and(|lengths| !lengths.is_empty())) {
            return Err(refuse("belt.lanes.underground_entrances", "the drill's belt has no underground entrances"));
        }
        if config.inserters.iter().any(|arm| arm.sink.kind == "belt" && arm.sink.id == belt.id) {
            return Err(refuse("inserter.sink", "only the drill supplies this belt"));
        }
        let mut pickups = config.inserters.iter().filter(|arm| arm.source.kind == "belt" && arm.source.id == belt.id);
        let arm = pickups.next().filter(|_| pickups.next().is_none())
            .ok_or_else(|| refuse("target.id", "the drill's belt needs one pickup beside its terminal tile"))?;
        // the import writes a capture for every pickup, and only `supported` says that the layout holds
        if arm.source.pickup_layout.as_deref() != Some("side-straight")
            || arm.source.pickup_capture.as_ref().is_some_and(|capture| capture["status"] != "supported")
        {
            return Err(refuse("inserter.source.pickup_layout", "the drill's belt requires a side-straight pickup"));
        }
        if arm.source.pickup_length != Some(1.0) {
            return Err(refuse("inserter.source.pickup_length", "the pickup must reach 1 tile"));
        }
        if arm.source.near_lane != Some(2) {
            return Err(refuse("inserter.source.near_lane", "the pickup must have lane 2 nearest"));
        }
        if arm.direction.as_ref().and_then(Value::as_f64) != Some(0.0) {
            return Err(refuse("inserter.direction", "the pickup must face north (0)"));
        }
        let distance = drop.front_end_position.unwrap() - drop.tile.unwrap() as f64;
        if tile_centre(arm.position.as_ref()) != Some((x + distance, y - 2.0)) {
            return Err(refuse("inserter.position", "the drill's position must feed tile 2 and the pickup's position must be south of tile 6"));
        }
    }
    Ok(())
}
