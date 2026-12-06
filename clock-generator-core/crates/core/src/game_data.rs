//! Factorio recipe, item and prototype lookups and the measured pickup radius table.
use crate::numbers::js_min;
use crate::serialization::OrderedJsonValue;
use serde::Deserialize;
use serde_json::Value;

type Res<T> = Result<T, String>;

/// The pickup arm's target radius (`pickupTargetRadius`, trigonometry in V8) by layout, preferred lane, lane and whole
/// position, as TypeScript exported it (`pickupTargetRadius` of common/belt-pickup-layout.ts, data/pickup-radius.json)
pub struct RadiusTable {
    pub source_commit: String,
    /// (layout, [preferred lane - 1][lane - 1] the radius of each whole position)
    layouts: Vec<(String, Vec<Vec<Vec<f64>>>)>,
}

impl RadiusTable {
    pub fn parse(text: &str) -> Res<RadiusTable> {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("radius table: {e}"))?;
        let bits = |x: &Value| -> Res<f64> {
            let t = x.as_str().and_then(|t| t.strip_prefix("0x")).ok_or("radius table: a value that is no bit pattern")?;
            u64::from_str_radix(t, 16).map(f64::from_bits).map_err(|e| format!("radius table: {e}"))
        };
        let list = |x: &Value| -> Res<Vec<Value>> { x.as_array().cloned().ok_or("radius table: a list expected".into()) };
        let mut layouts = Vec::new();
        for l in list(&v["layouts"])? {
            let name = l["layout"].as_str().ok_or("radius table: a layout without a name")?.to_string();
            let by_preferred = list(&l["radius"])?
                .iter()
                .map(|p| list(p)?.iter().map(|lane| list(lane)?.iter().map(bits).collect::<Res<Vec<f64>>>()).collect::<Res<Vec<_>>>())
                .collect::<Res<Vec<_>>>()?;
            layouts.push((name, by_preferred));
        }
        Ok(RadiusTable { source_commit: v["source_commit"].as_str().unwrap_or("").to_string(), layouts })
    }

    pub(crate) fn row(&self, layout: &str, preferred: u8, lane: usize, length: f64) -> Res<Vec<f64>> {
        let rows = &self.layouts.iter().find(|(l, _)| l == layout).ok_or(format!("the radius table has no layout {layout}"))?.1;
        let row = rows.get(preferred as usize - 1).and_then(|p| p.get(lane)).ok_or(format!("the radius table has no lane {} of {layout}", lane + 1))?;
        if row.len() as f64 != length {
            return Err(format!("the radius table's {layout} lane {} holds {} positions, the lane {length}", lane + 1, row.len()));
        }
        Ok(row.clone())
    }
}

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
    pub(crate) fn stack_size(&self, item: &str) -> Res<f64> {
        self.entry("item", item).and_then(|i| i["stack_size"].as_f64()).ok_or(format!("item {item} not in the game data"))
    }
    pub(crate) fn rank(&self, item: &str) -> Res<usize> {
        let order = self.tables["item_order"].as_array().ok_or("no item_order")?;
        order.iter().position(|n| n == item).ok_or(format!("item {item} has no place in the item order"))
    }
}

/// An item result of a recipe (recipe-metadata.ts): its amount, chance, extra count fraction and the part productivity
/// does not multiply
pub(crate) struct Output {
    pub(crate) name: String,
    pub(crate) stack: f64,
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
    /// No ingredient of any kind
    pub(crate) discards_overflow: bool,
}

impl Recipe {
    pub(crate) fn main(&self) -> &Output {
        &self.outputs[0]
    }
}

fn output_of(data: &FactorioGameData, recipe: &str, res: &Value) -> Res<Output> {
    let name = res["name"].as_str().ok_or("a result without a name")?.to_string();
    let amount = res["amount"].as_f64().ok_or(format!("recipe {recipe}: a result without an amount"))?;
    let number = |key: &str| res.get(key).and_then(Value::as_f64);
    // chanceOf
    let chance = match res.get("shared_probability") {
        Some(s) => s["max"].as_f64().ok_or("a shared probability")? - s["min"].as_f64().ok_or("a shared probability")?,
        None => number("independent_probability").or(number("probability")).unwrap_or(1.0),
    };
    let extra = number("extra_count_fraction").unwrap_or(0.0);
    let expected = (amount + extra) * chance;
    let ignored = js_min(number("ignored_by_productivity").or(number("ignored_by_stats")).unwrap_or(0.0), expected);
    Ok(Output { stack: data.stack_size(&name)?, name, amount, chance, extra, expected, ignored })
}

pub(crate) fn recipe_of(data: &FactorioGameData, name: &str) -> Res<Recipe> {
    let r = data.entry("recipe", name).ok_or(format!("recipe {name} was not found"))?;
    let list = |key: &str| r.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let all_ingredients = list("ingredients");
    let items = |l: &[Value]| -> Vec<Value> { l.iter().filter(|x| x["type"] != "fluid").cloned().collect() };
    let mut ingredients = Vec::new();
    for i in items(&all_ingredients) {
        let n = i["name"].as_str().ok_or("an ingredient without a name")?.to_string();
        data.stack_size(&n)?;
        if ingredients.iter().any(|(m, _)| *m == n) {
            return Err(format!("recipe {name}: an ingredient named twice"));
        }
        ingredients.push((n, i["amount"].as_f64().ok_or("an ingredient without an amount")?));
    }
    let results = items(&list("results")).iter().map(|res| output_of(data, name, res)).collect::<Res<Vec<_>>>()?;
    if results.is_empty() {
        return Err(format!("recipe {name}: no item product"));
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
        discards_overflow: all_ingredients.is_empty(),
        ingredients,
    })
}

/// A recipe's item results by name; none for a recipe the data does not hold
pub(crate) fn recipe_items(data: &FactorioGameData, recipe: &str) -> Vec<String> {
    let results = data.entry("recipe", recipe).and_then(|r| r.get("results")).and_then(Value::as_array);
    results.into_iter().flatten().filter(|r| r["type"] != "fluid").filter_map(|r| r["name"].as_str().map(str::to_string)).collect()
}

/// What a drill mines (its resource's `minable.result`); none for a resource the data does not hold
pub(crate) fn mined_item(data: &FactorioGameData, resource: &str) -> Option<String> {
    data.entry("resource", resource).and_then(|r| r["minable"]["result"].as_str()).map(str::to_string)
}
