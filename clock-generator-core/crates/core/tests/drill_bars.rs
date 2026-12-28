//! A drill's bars move with the bits of the game's `(speed bonus + 1) x mining speed x 0.016666666666666666`.
use engine::config::{FactorioGameData, RadiusTable, build_of, parse_config, world_of};
use engine::world::{Control, World};
use serde_json::{Value, json};

const DATA: &str = include_str!("../../../../clock-generator/resources/data-filtered.json");

fn world_from(config: &Value) -> World {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    let build = build_of(&parse_config(&config.to_string()).unwrap(), &data).unwrap();
    world_of(&build, &data, &RadiusTable::builtin(), false).unwrap().0
}

/// The mining and the bonus step of each drill of the sample configs, in the order of its config
#[test]
fn the_steps_of_the_sample_drills_have_the_games_bits() {
    let samples: [(&str, &[(f64, f64)]); 7] = [
        ("intermediates/electric-furnace/electric-furnace-20",
            &[(0.1358958333333333, 108.7030770833333), (0.1125, 89.98875), (0.12479166666666666, 99.82085416666666)]),
        // drills 1 and 3: electric mining drills on coal with a speed bonus of 17.725
        ("intermediates/grenade/grenade-240-fills-belt-exactly",
            &[(0.1560416666666667, 124.8489375000177), (0.16714583333333333, 133.73338125001894),
                (0.1560416666666667, 124.8489375000177), (0.16714583333333333, 133.73338125001894)]),
        ("science/production/production-120-two-belts", &[(0.08199000000000001, 65.58380100000001)]),
        ("smelting/iron-plate/iron-plate-80-car-chest", &[(0.7708333333333334, 616.5895833333334)]),
        ("smelting/steel-plate/steel-plate-26-wagon-chest", &[(0.7010166666666666, 560.7432316666666)]),
        ("smelting/stone-brick/stone-brick-120-drill-direct-insert", &[(0.1358958333333333, 108.73025625001536)]),
        ("smelting/stone-brick/stone-brick-half-drill-belt", &[(0.041666666666666664, 0.0)]),
    ];
    let mut differ = Vec::new();
    for (sample, steps) in samples {
        let path = format!("{}/../../../clock-generator/resources/config-samples/{sample}.json", env!("CARGO_MANIFEST_DIR"));
        let mut config: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        config.as_object_mut().unwrap().remove("format");
        let drills = world_from(&config).drills;
        assert_eq!(drills.len(), steps.len(), "{sample}");
        for (i, (drill, &(step, bonus_step))) in drills.iter().zip(steps).enumerate() {
            if (drill.step.to_bits(), drill.bonus_step.to_bits()) != (step.to_bits(), bonus_step.to_bits()) {
                differ.push(format!("{sample} drill {}: {} and {}, the game {step} and {bonus_step}", i + 1, drill.step, drill.bonus_step));
            }
        }
    }
    assert!(differ.is_empty(), "{differ:#?}");
}

#[test]
fn an_electric_drill_finishes_its_items_in_the_games_ticks() {
    let coal = json!({"name": "coal", "quality": "normal"});
    let mut world = world_from(&json!({
        "setpoint": {"item": coal, "items_per_second": 1, "copies": 1},
        "machines": [], "inserters": [], "belts": [],
        "chests": [{"id": 1, "type": "buffer-chest", "storage_size": 120, "item_filter": coal}],
        "drills": {"configs": [{"id": 1, "type": "electric-mining-drill", "mined_item_name": coal, "speed_bonus": 17.725,
            "productivity": 0, "target": {"type": "chest", "id": 1}}]}
    }));
    world.drills[0].control = Control::always();
    let coal = world.drills[0].item;
    let (mut bar, mut finished, mut expected) = (0.0, Vec::new(), Vec::new());
    world.run_tick().unwrap(); // the drill moves no bar in its first update
    for tick in 1..=20_000 {
        world.run_tick().unwrap();
        if world.drills[0].held.get(coal) > 0.0 {
            finished.push(tick);
        }
        bar += (17.725 + 1.0) * 0.5 * 0.016666666666666666;
        if bar >= 1.0 {
            bar -= 1.0;
            expected.push(tick);
        }
    }
    assert!(expected.len() > 3000);
    let first = finished.iter().zip(&expected).find(|(a, b)| a != b);
    assert_eq!(first, None, "the first item in another tick");
    assert_eq!(finished.len(), expected.len());
}
