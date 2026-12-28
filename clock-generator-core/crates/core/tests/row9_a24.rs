use engine::build::Labels;
use engine::config::{FactorioGameData, RadiusTable, build_of, parse_config, world_of};
use engine::states::{GAME_DISABLED, GAME_WAITING_FOR_SPACE, GAME_WORKING, States};
use engine::world::{ContainerKind, Control, InvKind, Target, World};
use serde_json::{Value, json};
use std::env;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::Path;
use std::process::Command;

const DATA: &str = include_str!("../../../../clock-generator/resources/data-filtered.json");
const FIRST_STATE: usize = 3;
const SHIFT_EDGE: usize = 155;

fn number(value: &Value) -> f64 {
    value
        .as_f64()
        .unwrap_or_else(|| panic!("expected number, got {value}"))
}

fn count(value: f64) -> i64 {
    assert!(value.is_finite() && value.fract() == 0.0, "{value}");
    value as i64
}

fn name(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-6, "{actual} != {expected}");
}

fn fixture(cell: &Value, data: &FactorioGameData) -> (World, Labels, Value) {
    let spec = &cell["spec"];
    let header = &cell["header"];
    let prototypes = &cell["prototypes"];
    let layout = &cell["layout"];
    let entities = &layout["entities"];
    let ore = name(&layout["items"]["ore"]);
    let drill_type = name(&entities["drill"]["name"]);
    let recipe = name(&spec["sink"]);
    let chest = recipe == "chest";
    let stack = number(&data["item"][ore]["stack_size"]);
    let slots = if chest {
        number(&entities["chest"]["bar"]) - 1.0
    } else {
        0.0
    };
    let machine_type = name(&entities["machine"]["name"]);
    let crafting_speed = number(&data["crafting_machine"][machine_type]["crafting_speed"]);
    let module_type = name(&entities["drill"]["module"]);
    let module = &data["module"][module_type];
    let quality = &data["quality"][name(&entities["drill"]["module_quality"])];
    // The importer's module quality fallback is 1 + 0.3 times the quality level.
    let quality_multiplier = quality["module_speed_multiplier"]
        .as_f64()
        .or(quality["default_multiplier"].as_f64())
        .unwrap_or_else(|| 1.0 + 0.3 * number(&quality["level"]));
    let quality_share = module["speed_quality_multiplier"].as_f64().unwrap_or(1.0);
    let speed_bonus = number(&entities["drill"]["modules"])
        * number(&module["effect"]["speed"])
        * (1.0 + (quality_multiplier - 1.0) * quality_share);
    close(speed_bonus, number(&header["speed_bonus"]));
    close(speed_bonus, number(&layout["expect"]["speed_bonus"]));
    let productivity = number(&header["productivity_bonus"]);
    let level = number(&header["mp3_level"]);
    close(productivity, (level - 1.0) / 10.0);
    close(number(&header["force_bonus"]), productivity);
    assert_eq!(header["modules"], entities["drill"]["modules"]);
    let drill_entity = &header["entities"]["drill"];
    let sink_entity = &header["entities"]["sink"];
    assert_eq!(drill_entity["name"], drill_type);
    assert_eq!(drill_entity["quality"], entities["drill"]["quality"]);
    assert_eq!(
        sink_entity["quality"],
        entities[if chest { "chest" } else { "machine" }]["quality"]
    );
    for axis in 0..2 {
        let point = number(&drill_entity["drop_position"][axis]);
        assert!(point >= number(&sink_entity["box"][axis]));
        assert!(point <= number(&sink_entity["box"][axis + 2]));
    }
    assert_eq!(drill_entity["force"], sink_entity["force"]);
    close(number(&header["ore_tiles"]), 25.0);
    close(
        number(&data["mining-drill"][drill_type]["mining_speed"]),
        number(&prototypes["drill_mining_speed"]),
    );
    close(
        number(&data["resource"][ore]["minable"]["mining_time"]),
        number(&prototypes["ore_mining_time"]),
    );
    close(stack, number(&prototypes["ore_stack_size"]));

    let machines = if chest {
        json!([])
    } else {
        json!([{"id": 1, "recipe": {"name": recipe, "quality": "normal"}, "prototype": machine_type, "quality": "normal",
                "crafting_speed": crafting_speed, "productivity": 0}])
    };
    let chests = if chest {
        json!([{"id": 1, "type": "buffer-chest", "prototype": entities["chest"]["name"],
                "storage_size": slots, "item_filter": ore}])
    } else {
        json!([])
    };
    let mut target = json!({"type": if chest { "chest" } else { "machine" }, "id": 1});
    if !chest {
        let bulk_bonus = if cell["packet"] == "F" {
            number(&header["bonuses"]["bulk_inserter_capacity_bonus"])
        } else {
            // W's fresh forces logged mining research only. Assume zero bulk bonus.
            assert_eq!(cell["packet"], "W");
            0.0
        };
        let stack_bonus = number(&data["inserter"]["stack-inserter"]["stack_size_bonus"]);
        let margin = count(4.0 * (1.0 + stack_bonus + bulk_bonus));
        if margin != 64 {
            target["stop_margin"] = json!(margin);
        }
    }
    let config = json!({
        "setpoint": {"item": if chest { ore } else { recipe }, "items_per_second": 1, "copies": 1},
        "machines": machines, "chests": chests, "inserters": [], "belts": [],
        "drills": {"configs": [{
            "id": 1, "type": drill_type, "mined_item_name": ore, "speed_bonus": speed_bonus,
            "productivity": productivity * 100.0,
            "target": target
        }]}
    });
    let build = build_of(&parse_config(&config.to_string()).unwrap(), data).unwrap();
    let (mut world, labels) = world_of(&build, data, &RadiusTable::builtin(), false).unwrap();
    assert_eq!(world.drills.len(), 1);
    let drill = &world.drills[0];
    let step = drill.step / drill.mining_time;
    close(step, 0.25);
    close(drill.bonus_step / drill.mining_time, step * productivity);
    assert!(drill.energy.is_none());
    assert_eq!(world.items[drill.item].name, ore);
    assert_eq!(drill.held.get(drill.item), 0.0);
    assert_eq!(
        (drill.progress, drill.bonus, drill.results_placed),
        (0.0, 0.0, 0.0)
    );
    let base_limit;
    let craft_takes;
    let recipe_seconds;
    let tick_cadence;
    if chest {
        assert_eq!(world.containers.len(), 1);
        assert!(world.machines.is_empty());
        assert_eq!(header["bar"], entities["chest"]["bar"]);
        assert_eq!(
            header["entities"]["sink"]["name"],
            entities["chest"]["name"]
        );
        close(cap(&world), number(&header["room_at_build"]));
        close(cap(&world), slots * stack);
        base_limit = None;
        craft_takes = Vec::new();
        recipe_seconds = None;
        tick_cadence = None;
    } else {
        assert_eq!(world.machines.len(), 1);
        assert!(world.containers.is_empty());
        assert_eq!(header["entities"]["sink"]["name"], machine_type);
        let machine = &world.machines[0];
        close(machine.crafting_speed, number(&header["crafting_speed"]));
        close(machine.powered_share, 1.0);
        let stone = machine
            .inputs
            .iter()
            .find(|input| input.item == drill.item)
            .unwrap();
        close(stone.limit, if recipe == "rail" { 3.0 } else { 150.0 });
        base_limit = Some(stone.limit);
        craft_takes = machine
            .craft_takes
            .iter()
            .map(|take| {
                assert_eq!(machine.inventory.get(take.item), 0.0);
                (world.items[take.item].name.clone(), take.required)
            })
            .collect::<Vec<_>>();
        recipe_seconds = Some(machine.recipe_seconds);
        tick_cadence = Some(machine.recipe_seconds * 60.0 / machine.crafting_speed);
        if recipe == "landfill" {
            assert_eq!(craft_takes, [("stone".to_owned(), 50.0)]);
            close(tick_cadence.unwrap(), 60.0);
        } else {
            assert!(craft_takes.iter().any(|(item, _)| item == "steel-plate"));
            assert!(craft_takes.iter().any(|(item, _)| item == "iron-stick"));
        }
    }
    assert_eq!(stock(&world), 0);
    let mapping = json!({
        "game_header": header, "game_layout_cell": spec, "game_prototypes": prototypes,
        "game_layout_entities": entities, "game_schedule": layout["schedule"],
        "rust_config": config, "rust_target": format!("{:?}", drill.target),
        "rust_stone_stack": stack, "rust_bar_open_slots": slots,
        "rust_mining_time": drill.mining_time, "rust_step": step,
        "rust_bonus_step": drill.bonus_step / drill.mining_time,
        "rust_rate": step + drill.bonus_step / drill.mining_time,
        "rust_input_limit": base_limit, "rust_cap": cap(&world),
        "rust_craft_takes": craft_takes, "rust_recipe_seconds": recipe_seconds,
        "rust_ideal_craft_ticks": tick_cadence,
        "reference_module": module, "reference_module_quality": quality,
    });
    world.tick = FIRST_STATE as i64;
    let mut states = States::of(0, world.machines.len(), 1, true);
    states.recording = true;
    world.states = Some(states);
    (world, labels, mapping)
}

fn cap(world: &World) -> f64 {
    let drill = &world.drills[0];
    match &drill.target {
        Target::Machine { machine: 0, inputs } => {
            let (kind, stop) = inputs[0].unwrap();
            assert!(matches!(kind, InvKind::Inventory));
            stop
        }
        Target::Container { container: 0, .. } => match world.containers[0].kind {
            ContainerKind::Single { item, capacity } => {
                assert_eq!(item, drill.item);
                capacity
            }
            ref other => panic!("unexpected chest path {other:?}"),
        },
        ref other => panic!("unexpected target {other:?}"),
    }
}

fn stock(world: &World) -> i64 {
    let item = world.drills[0].item;
    count(if let Some(machine) = world.machines.first() {
        machine.inventory.get(item)
    } else {
        world.containers[0].current_quantity(item)
    })
}

fn snapshot(world: &World) -> Value {
    let drill = &world.drills[0];
    let (product, started, finished) = world.machines.first().map_or((0, 0, 0), |machine| {
        let product = machine
            .output_item
            .map_or(0, |item| count(machine.inventory.get(item)));
        (product, machine.crafts_started, machine.products_finished)
    });
    json!({"stone": stock(world), "hold": count(drill.held.get(drill.item)),
           "progress": drill.progress / drill.mining_time, "bonus": drill.bonus / drill.mining_time,
           "placed": count(drill.results_placed), "product": product,
           "started": started, "finished": finished})
}

fn script_actions(
    world: &mut World,
    cell: &Value,
    t: usize,
    learned_stop: Option<i64>,
) -> (i64, Vec<Value>) {
    let spec = &cell["spec"];
    let layout = &cell["layout"]["schedule"];
    let first = layout["window_first"].as_u64().unwrap() as usize;
    let lead = layout["room_lead"].as_u64().unwrap() as usize;
    let period = layout["window_period"].as_u64().unwrap() as usize;
    let mut actions = Vec::new();
    let mut removed = 0;
    let request = t + lead;
    if let Some(stop) = learned_stop.filter(|_| {
        request >= first
            && request + period <= cell["rows"].as_array().unwrap().len()
            && (request - first) % period == 0
    }) {
        let window = (request - first) / period;
        let before = stock(world);
        match name(&spec["room"]) {
            "list" => {
                let rooms = spec["rooms"].as_array().unwrap();
                let target = count(number(&rooms[window % rooms.len()])).min(stop);
                removed = (target - (stop - before)).clamp(0, before);
                actions.push(json!([
                    "room",
                    window,
                    target,
                    before,
                    removed,
                    before - removed,
                    stop
                ]));
            }
            "take" if window >= 1 => {
                let target = count(number(&spec["take"]));
                removed = target.min(before);
                actions.push(json!([
                    "take",
                    window,
                    target,
                    before,
                    removed,
                    before - removed,
                    stop
                ]));
            }
            _ => {}
        }
        if removed > 0 {
            let ore = world.drills[0].item;
            if let Some(machine) = world.machines.first_mut() {
                machine.inventory.remove(ore, removed as f64);
            } else {
                world.containers[0].take(ore, removed as f64).unwrap();
            }
        }
    }
    if spec["take_output"] == true {
        let machine = &mut world.machines[0];
        let item = machine.output_item.unwrap();
        let have = machine.inventory.get(item);
        if have > 0.0 {
            machine.take_output(item, have, &mut world.sched);
            actions.push(json!(["out", count(have), count(have)]));
        }
    }
    (removed, actions)
}

fn replay(mut world: World, labels: &Labels, cell: &Value, shifted: bool) -> Vec<Value> {
    let game = cell["rows"].as_array().unwrap();
    let name = name(&cell["spec"]["name"]);
    let read_stop = cell["layout"]["schedule"]["stop_read_row"]
        .as_u64()
        .unwrap() as usize;
    let mut result = vec![Value::Null; game.len()];
    let mut learned_stop = None;
    let mut max_stone = 0;
    let mut totals = (0, 0, 0);
    for t in FIRST_STATE..game.len() - 1 {
        let row = t + 1;
        assert_eq!(world.tick, t as i64);
        let before = snapshot(&world);
        let pre = |field| count(number(&before[field]));
        max_stone = max_stone.max(pre("stone"));
        if t == read_stop {
            learned_stop = Some(if cell["spec"]["room"] == "crafts" {
                max_stone
            } else {
                pre("stone")
            });
        }
        let (removed, actions) = script_actions(&mut world, cell, t, learned_stop);
        let enabled = if shifted && (SHIFT_EDGE..=SHIFT_EDGE + 1).contains(&t) {
            game[t - 1]["enabled"].as_bool().unwrap()
        } else {
            game[t]["enabled"].as_bool().unwrap()
        };
        world.drills[0].control = if enabled {
            Control::always()
        } else {
            Control::never()
        };
        world.run_tick().unwrap();
        assert_eq!(world.tick, row as i64);
        let after = snapshot(&world);
        let post = |field| count(number(&after[field]));
        let dropped = post("placed") - pre("placed");
        let mined = post("hold") - pre("hold") + dropped;
        let craft = post("started") - pre("started");
        let finished = post("finished") - pre("finished");
        let consumed = craft * 50;
        let bar_move = before["progress"] != after["progress"] || before["bonus"] != after["bonus"];
        assert_eq!(
            post("stone"),
            pre("stone") - removed + dropped - consumed,
            "{name} row {row}"
        );
        assert!(
            dropped >= 0 && mined >= 0 && post("hold") >= 0 && craft >= 0,
            "{name} row {row}"
        );
        assert!(
            enabled || (dropped == 0 && mined == 0 && !bar_move),
            "{name} row {row}"
        );
        totals.0 += mined;
        totals.1 += removed;
        totals.2 += consumed;
        assert_eq!(totals.0, post("stone") + post("hold") + totals.1 + totals.2);
        result[row] = json!({
            "before": before, "after": after, "enabled": enabled,
            "actions_after_preceding_row": actions, "learned_stop": learned_stop,
            "removed": removed, "mined": mined, "dropped": dropped, "bar_move": bar_move,
            "craft": craft, "finished": finished, "consumed": consumed,
        });
    }
    let sealed = world
        .states
        .as_ref()
        .unwrap()
        .seal(labels, &world.items, world.tick as f64)
        .unwrap();
    let (_, _, states) = sealed
        .entities
        .iter()
        .find(|(_, kind, _)| *kind == "drill")
        .unwrap();
    let mut changes = states.state_tick.iter().zip(&states.state).peekable();
    let mut state = None;
    for (t, record) in result
        .iter_mut()
        .enumerate()
        .skip(FIRST_STATE + 1)
        .take(game.len() - FIRST_STATE - 2)
    {
        if changes.peek().is_some_and(|(tick, _)| **tick == t as i32) {
            state = changes.next().map(|(_, code)| *code);
        }
        let status = match state.unwrap() {
            GAME_DISABLED => "disabled_by_control_behavior",
            GAME_WAITING_FOR_SPACE => "waiting_for_space_in_destination",
            GAME_WORKING => "working",
            code => panic!("unexpected drill state {code}"),
        };
        record["status"] = json!(status);
    }
    result
}

fn write_json(path: &Path, data: &Value) {
    let mut writer = BufWriter::new(File::create(path).unwrap());
    serde_json::to_writer_pretty(&mut writer, data).unwrap();
    writer.write_all(b"\n").unwrap();
}

fn replay_difference(game: &Value, previous_game: &Value, rust: &Value) -> Option<&'static str> {
    for field in ["craft", "dropped", "mined", "removed"] {
        if game[field] != rust[field] {
            return Some(field);
        }
    }
    if game["hold"] != rust["after"]["hold"] {
        return Some("hold");
    }
    for field in ["progress", "bonus"] {
        if (number(&game[field]) - number(&rust["after"][field])).abs() > 1e-6 {
            return Some(field);
        }
    }
    let finished = count(number(&game["finished"]) - number(&previous_game["finished"]));
    if finished != count(number(&rust["finished"])) {
        return Some("finished");
    }
    if game["stone"] != rust["after"]["stone"] {
        return Some("stone");
    }
    None
}

#[test]
#[ignore = "requires the sealed external row 7 packets; see the row 9 replay command"]
fn row9_a24() {
    let output = env::var("ROW9_A24_OUTPUT").unwrap();
    let output = Path::new(&output);
    fs::create_dir_all(output).unwrap();
    let archive = env::var("ROW9_A24_ARCHIVE").unwrap();
    let decoder = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/row9_a24/decode.py");
    let decode = Command::new("python3")
        .arg("-I")
        .arg(decoder)
        .arg(archive)
        .arg(output)
        .status()
        .unwrap();
    assert!(decode.success(), "packet validation or decode failed");
    let data = serde_json::from_str::<FactorioGameData>(DATA).unwrap();
    let diagnose = env::var_os("ROW9_A24_DIAGNOSTIC").is_some();
    let ids = ["C1", "M1", "M2", "M3", "M4", "M5", "PR", "PL", "BR", "NR"];
    let mut differences = Vec::new();
    let mut next_row_workload = 0;
    for id in ids {
        let cell: Value =
            serde_json::from_reader(File::open(output.join(format!("{id}-game.json"))).unwrap())
                .unwrap();
        let (world, labels, mapping) = fixture(&cell, &data);
        write_json(&output.join(format!("{id}-layout.json")), &mapping);
        let baseline = replay(world.clone(), &labels, &cell, false);
        let rows = cell["rows"].as_array().unwrap();
        let stop = number(&cell["stop"]);
        if cap(&world) != stop {
            differences.push(format!("{id} cap {} != {stop}", cap(&world)));
        }
        if let Some((row, field)) = (FIRST_STATE + 1..rows.len()).find_map(|row| {
            replay_difference(&rows[row], &rows[row - 1], &baseline[row]).map(|field| (row, field))
        }) {
            let game = &rows[row];
            let rust = &baseline[row];
            differences.push(format!(
                "{id} row {row}: {field} differs; (starts, finishes, dropped, stock) game ({}, {}, {}, {}), Rust ({}, {}, {}, {})",
                game["craft"], number(&game["finished"]) - number(&rows[row - 1]["finished"]),
                game["dropped"], game["stone"], rust["craft"], rust["finished"],
                rust["dropped"], rust["after"]["stone"],
            ));
        }
        let mut status_rows = 0;
        let mut status_differences = Vec::new();
        for row in FIRST_STATE + 1..rows.len() - 1 {
            let game = name(&rows[row]["status"]);
            if !matches!(game, "working" | "waiting_for_space_in_destination") {
                continue;
            }
            status_rows += 1;
            let shown = name(&baseline[row]["status"]);
            if shown != game {
                status_differences.push((row, game, shown));
            }
        }
        println!("{id}: {status_rows} working or waiting rows compared");
        if let Some((row, game, shown)) = status_differences.first() {
            differences.push(format!(
                "{id}: {} status differences; first at row {row}, game {game}, replay {shown}",
                status_differences.len()
            ));
        }
        if id == "PL" || id == "M4" {
            let last_row = baseline.last().unwrap();
            let counts = (&last_row["after"]["started"], &last_row["after"]["finished"]);
            println!("{id} craft starts {}, finishes {}", counts.0, counts.1);
        }
        let (first_plateau, plateau) = (FIRST_STATE + 1..128)
            .map(|row| (row, number(&baseline[row]["after"]["stone"]) as i64))
            .max_by_key(|&(row, stone)| (stone, std::cmp::Reverse(row)))
            .unwrap();
        println!(
            "{id}: stock {plateau} first reached at row {first_plateau}; row 5 drop {}, hold {}",
            baseline[5]["dropped"], baseline[5]["after"]["hold"]
        );
        if cell["packet"] == "W" {
            next_row_workload += (FIRST_STATE + 1..rows.len())
                .filter(|&r| {
                    rows[r]["enabled"] == false
                        && (baseline[r]["bar_move"] == true
                            || number(&baseline[r]["dropped"]) > 0.0)
                })
                .count();
        }
        if id == "M4" {
            let first_window =
                cell["layout"]["schedule"]["window_first"].as_u64().unwrap() as usize + 4;
            assert_eq!(cell["spec"]["window"], 1);
            let zero_drop_at_plateau = (FIRST_STATE + 1..rows.len())
                .filter(|&r| {
                    r >= first_window
                        && baseline[r]["enabled"] == true
                        && baseline[r]["dropped"] == 0
                        && baseline[r]["before"]["stone"] == 170
                })
                .count();
            if (first_plateau, plateau, zero_drop_at_plateau) != (13, 170, 29) {
                differences.push(format!("M4 plateau (row, stock, zero-drop windows): {first_plateau}, {plateau}, {zero_drop_at_plateau} != 13, 170, 29"));
            }
        }
        if id == "C1" {
            let shifted = replay(world.clone(), &labels, &cell, true);
            let first = SHIFT_EDGE + 1;
            assert_eq!(baseline[first]["before"], shifted[first]["before"]);
            for row in SHIFT_EDGE - 6..=SHIFT_EDGE + 2 {
                assert_eq!(
                    baseline[row]["actions_after_preceding_row"],
                    shifted[row]["actions_after_preceding_row"]
                );
            }
            assert_eq!(cell["rows"][first]["dropped"], 1);
            assert_eq!(baseline[first]["dropped"], 1);
            assert_eq!(shifted[first]["dropped"], 0);
            assert_eq!(baseline[127]["after"]["stone"], 150);
            assert_eq!(baseline[127]["after"]["hold"], 49);
            write_json(
                &output.join("C1-gate-shift.json"),
                &json!({
                    "game": &cell["rows"].as_array().unwrap()[SHIFT_EDGE - 1..=SHIFT_EDGE + 2],
                    "first_differing_result_row": first,
                    "recorded_gate": &baseline[SHIFT_EDGE - 1..=SHIFT_EDGE + 2],
                    "shifted_gate": &shifted[SHIFT_EDGE - 1..=SHIFT_EDGE + 2],
                }),
            );
        }
        write_json(
            &output.join(format!("{id}-baseline.json")),
            &Value::Array(baseline),
        );
        if diagnose {
            let mut diagnostic_world = world;
            if let Target::Machine { inputs, .. } = &mut diagnostic_world.drills[0].target {
                inputs[0].as_mut().unwrap().1 = stop;
                let diagnostic = replay(diagnostic_world, &labels, &cell, false);
                write_json(
                    &output.join(format!("{id}-diagnostic.json")),
                    &Value::Array(diagnostic),
                );
            }
        }
        println!(
            "{id} fixture and conservation passed, baseline rows {}",
            cell["rows"].as_array().unwrap().len()
        );
    }
    println!("W row t+1 workload: {next_row_workload} (game: 707)");
    if next_row_workload != 707 {
        differences.push(format!("W row t+1 workload {next_row_workload} != 707"));
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}
