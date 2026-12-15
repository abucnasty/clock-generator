//! Factorio recipe, item and prototype lookups.
use crate::serialization::OrderedJsonValue;
use serde::Deserialize;
use serde_json::Value;

pub(crate) mod item_key;

type Res<T> = Result<T, String>;

/// The session's Factorio reference tables, indexed by name, with fuel names in prototype order.
#[derive(Debug, Default, Deserialize)]
#[serde(from = "OrderedJsonValue")]
pub struct FactorioGameData {
    tables: Value,
    fuels: Option<Vec<String>>,
}

impl From<OrderedJsonValue> for FactorioGameData {
    fn from(input: OrderedJsonValue) -> Self {
        let fuels = input.get("item_prototype").and_then(OrderedJsonValue::object).map(|items|
            items.0.iter().filter(|(_,v)| v.get("fuel_value").is_some()).map(|(name,_)| name.clone()).collect()
        );
        Self { tables: input.value(), fuels }
    }
}

impl std::ops::Deref for FactorioGameData {
    type Target = Value;
    fn deref(&self) -> &Value { &self.tables }
}

impl FactorioGameData {
    pub(crate) fn ordered_fuels(&self) -> Res<&[String]> {
        self.fuels.as_deref().ok_or_else(|| "no item_prototype".to_string())
    }

    pub(crate) fn entry(&self, table: &str, name: &str) -> Option<&Value> {
        self.tables.get(table)?.get(name)
    }
    pub(crate) fn item(&self, key: &str) -> Option<&Value> {
        self.entry("item", item_key::split(key).ok()?.0)
    }
    pub(crate) fn stack_size(&self, item: &str) -> Res<f64> {
        match self.item(item).and_then(|i| i["stack_size"].as_f64()) {
            Some(stack) => Ok(stack),
            None => Err(self.missing_item(item, "is not in the game data")?),
        }
    }
    pub(crate) fn rank(&self, item: &str) -> Res<usize> {
        let (name, _) = item_key::split(item)?;
        let order = self.tables["item_order"].as_array().ok_or("no item_order")?;
        match order.iter().position(|n| n == name) {
            Some(rank) => Ok(rank),
            None => Err(self.missing_item(item, "has no place in the item order")?),
        }
    }
    /// `Item "<English name>" (<quality> quality) <what>`: the data's English name of the item, else its prototype name;
    /// an invalid item key is refused as one
    fn missing_item(&self, item: &str, what: &str) -> Res<String> {
        let (name, quality) = item_key::split(item)?;
        if name.is_empty() {
            return Ok(format!("An item with no name {what}"));
        }
        let english = self.tables["names"]["item"].get(name).and_then(Value::as_str).unwrap_or(name);
        Ok(format!("Item \"{english}\" ({quality} quality) {what}"))
    }
    pub(crate) fn weight(&self, item: &str) -> Option<f64> {
        self.entry("item_weight", item_key::split(item).ok()?.0)?.as_f64()
    }
}

/// A result of a recipe (recipe-metadata.ts): its amount, chance, extra count fraction and the part productivity
/// does not multiply
pub(crate) struct Output {
    pub(crate) name: String,
    /// Absent for a fluid product.
    pub(crate) stack: Option<f64>,
    pub(crate) amount: f64,
    /// `chanceOf`
    pub(crate) chance: f64,
    pub(crate) extra: f64,
    /// `expectedAmount`: (amount + extra) * chance
    pub(crate) expected: f64,
    /// `amountIgnoredByProductivity`
    pub(crate) ignored: f64,
}

pub(crate) struct Recipe {
    pub(crate) energy_required: f64,
    /// Item ingredients (name, amount) in the recipe's order
    pub(crate) ingredients: Vec<(String, f64)>,
    /// The main product first, then the by-products in the recipe's order
    pub(crate) outputs: Vec<Output>,
    /// The unblocked fluid co-product of an eligible lava recipe.
    pub(crate) fluid_byproduct: Option<Output>,
    /// No ingredient of any kind
    pub(crate) discards_overflow: bool,
}

impl Recipe {
    pub(crate) fn main(&self) -> &Output {
        &self.outputs[0]
    }

    pub(crate) fn item_outputs(&self) -> impl Iterator<Item = &Output> {
        self.outputs.iter().filter(|o| o.stack.is_some())
    }
}

pub(crate) fn output_of(data: &FactorioGameData, recipe: &str, res: &Value, quality: Option<&str>) -> Res<Output> {
    let name = recipe_part_key(recipe, res, quality)?;
    let amount = res["amount"].as_f64().ok_or(format!("recipe {recipe}: a result without an amount"))?;
    let number = |key: &str| res.get(key).and_then(Value::as_f64);
    // chanceOf
    let chance = match res.get("shared_probability") {
        Some(s) => s["max"].as_f64().ok_or("a shared probability")? - s["min"].as_f64().ok_or("a shared probability")?,
        None => number("independent_probability").or(number("probability")).unwrap_or(1.0),
    };
    let extra = number("extra_count_fraction").unwrap_or(0.0);
    let expected = (amount + extra) * chance;
    let ignored = libm::fminimum(number("ignored_by_productivity").or(number("ignored_by_stats")).unwrap_or(0.0), expected);
    let stack = if res["type"] == "fluid" { None } else { Some(data.stack_size(&name)?) };
    Ok(Output { stack, name, amount, chance, extra, expected, ignored })
}

fn recipe_part_key(name: &str, part: &Value, quality: Option<&str>) -> Res<String> {
    let item = part["name"].as_str().ok_or("a recipe part without a name")?;
    let Some(quality) = quality else { return Ok(item.to_owned()) };
    if ["quality_min", "quality_max", "quality_change"].iter().any(|field| part.get(field).is_some()) {
        return Err(format!("recipe {name}: unsupported quality override on {item}"));
    }
    item_key::qualify(item, quality)
}

pub(crate) fn recipe_of(data: &FactorioGameData, name: &str, quality: Option<&str>) -> Res<Recipe> {
    let r = data.entry("recipe", name).ok_or(format!("recipe {name} was not found"))?;
    if let Some(quality) = quality {
        if !item_key::is_quality(quality) {
            return Err(format!("recipe {name}: invalid quality {quality}"));
        }
        if quality != "normal" && r["allow_quality"] == false {
            return Err(format!("recipe {name}: quality is disabled"));
        }
    }
    let list = |key: &str| r.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let all_ingredients = list("ingredients");
    let items = |l: &[Value]| -> Vec<Value> { l.iter().filter(|x| x["type"] != "fluid").cloned().collect() };
    let mut ingredients = Vec::new();
    for i in items(&all_ingredients) {
        let n = recipe_part_key(name, &i, quality)?;
        data.stack_size(&n)?;
        if ingredients.iter().any(|(m, _)| *m == n) {
            return Err(format!("recipe {name}: an ingredient named twice"));
        }
        ingredients.push((n, i["amount"].as_f64().ok_or("an ingredient without an amount")?));
    }
    let all_results = list("results");
    let mut results = items(&all_results).iter().map(|res| output_of(data, name, res, quality)).collect::<Res<Vec<_>>>()?;
    let lava_recipe = matches!(name, "molten-iron-from-lava" | "molten-copper-from-lava");
    let fixed_fluid = |res: &Value| -> Res<Option<Output>> {
        if res["type"] != "fluid" || res.get("amount_min").is_some() || res.get("amount_max").is_some() {
            return Ok(None);
        }
        let fluid = output_of(data, name, res, None)?;
        Ok((fluid.amount.is_finite() && fluid.amount > 0.0 && fluid.chance == 1.0 && fluid.extra == 0.0).then_some(fluid))
    };
    let mut fluid_byproduct = None;
    if lava_recipe && all_results.len() == 2 && results.len() == 1
        && all_ingredients.iter().all(|i| i["type"] != "fluid" || i["name"] == "lava")
    {
        if let Some(fluid) = all_results.iter().find(|res| res["type"] == "fluid") {
            fluid_byproduct = fixed_fluid(fluid)?;
        }
    }
    if results.is_empty() {
        if let Some(res) = all_results.first().filter(|_| all_results.len() == 1 && all_ingredients.len() == ingredients.len()) {
            if let Some(fluid) = fixed_fluid(res)? {
                results.push(fluid);
            }
        }
        if results.is_empty() { return Err(format!("recipe {name}: no item product")); }
    }
    // fromRecipe: the main product is the first of the largest expected amount
    let mut main = 0;
    for (k, o) in results.iter().enumerate() {
        if o.expected > results[main].expected {
            main = k;
        }
    }
    let mut outputs = results;
    let first = outputs.remove(main);
    outputs.insert(0, first);
    Ok(Recipe {
        energy_required: r.get("energy_required").and_then(Value::as_f64).unwrap_or(0.5),
        outputs,
        fluid_byproduct,
        discards_overflow: all_ingredients.is_empty(),
        ingredients,
    })
}

/// A recipe's item results by name; none for a recipe the data does not hold
pub(crate) fn recipe_items(data: &FactorioGameData, recipe: &str, quality: Option<&str>) -> Vec<String> {
    let results = data.entry("recipe", recipe).and_then(|r| r.get("results")).and_then(Value::as_array);
    results.into_iter().flatten().filter(|r| r["type"] != "fluid").filter_map(|r| recipe_part_key(recipe, r, quality).ok()).collect()
}

/// What a drill mines (its resource's `minable.result`); none for a resource the data does not hold
pub(crate) fn mined_item(data: &FactorioGameData, resource: &str) -> Option<String> {
    data.entry("resource", resource).and_then(|r| r["minable"]["result"].as_str()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::FactorioGameData;

    const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");

    fn game_data() -> FactorioGameData {
        serde_json::from_str(&std::fs::read_to_string(DATA).expect("the game data")).expect("the game data's JSON")
    }

    #[test]
    fn a_missing_item_is_named_with_its_quality() {
        let data = game_data();
        assert_eq!(data.stack_size("my-mod-item"), Err(r#"Item "my-mod-item" (normal quality) is not in the game data"#.to_owned()));
        assert_eq!(data.stack_size("my-mod-item/uncommon"), Err(r#"Item "my-mod-item" (uncommon quality) is not in the game data"#.to_owned()));
        // a fluid has an English name but no item prototype
        assert_eq!(data.stack_size("water"), Err(r#"Item "Water" (normal quality) is not in the game data"#.to_owned()));
        assert_eq!(data.stack_size(""), Err("An item with no name is not in the game data".to_owned()));
        assert_eq!(data.rank("my-mod-item"), Err(r#"Item "my-mod-item" (normal quality) has no place in the item order"#.to_owned()));
        assert_eq!(data.rank("my-mod-item/rare"), Err(r#"Item "my-mod-item" (rare quality) has no place in the item order"#.to_owned()));
        // a key that is no item and quality is refused as such, not named as an item
        assert_eq!(data.stack_size("iron-plate/bad"), Err("invalid item key: iron-plate/bad".to_owned()));
        assert_eq!(data.rank("iron-plate/bad"), Err("invalid item key: iron-plate/bad".to_owned()));
    }
}
