use super::Issue;
pub use crate::game_data::FactorioGameData;
use crate::{fraction::Fraction, game_data::output_of};
use serde_json::Value;

#[derive(Debug, PartialEq)]
pub struct FluidIngredient {
    pub fluid: String,
    pub amount: Fraction,
}

#[derive(Debug, PartialEq)]
pub struct FluidProduct {
    pub fluid: String,
    pub ordinary: Fraction,
    pub bonus: Fraction,
}

#[derive(Debug, PartialEq)]
pub struct FluidRecipe {
    pub inputs: Vec<FluidIngredient>,
    pub outputs: Vec<FluidProduct>,
}

fn amount(value: f64) -> Result<Fraction, Issue> {
    Fraction::parse(value)
        .ok()
        .filter(|value| value.nonnegative_exact().is_some())
        .ok_or(Issue::Precision)
}

fn fixed_fluids(rows: &Value) -> impl Iterator<Item = Result<(&str, &Value), Issue>> {
    rows.as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["type"] == "fluid")
        .map(|row| {
            if row.get("amount_min").is_some() || row.get("amount_max").is_some() {
                return Err(Issue::UnsupportedRecipe);
            }
            let fluid = row["name"].as_str().ok_or(Issue::UnsupportedRecipe)?;
            Ok((fluid, row))
        })
}

/// Typed fluid volumes from the same prototype data as the solid-side recipe.
/// The period model requires fixed ingredients and deterministic payouts.
pub fn recipe_fluids(data: &FactorioGameData, recipe: &str) -> Result<FluidRecipe, Issue> {
    let row = data
        .entry("recipe", recipe)
        .ok_or(Issue::UnsupportedRecipe)?;
    let inputs = fixed_fluids(&row["ingredients"])
        .map(|entry| {
            let (fluid, row) = entry?;
            let quantity = row["amount"]
                .as_f64()
                .filter(|&value| value > 0.0)
                .ok_or(Issue::UnsupportedRecipe)?;
            Ok(FluidIngredient {
                fluid: fluid.into(),
                amount: amount(quantity)?,
            })
        })
        .collect::<Result<_, _>>()?;
    let outputs = fixed_fluids(&row["results"])
        .map(|entry| {
            let (fluid, row) = entry?;
            let output = output_of(data, recipe, row, None).map_err(|_| Issue::UnsupportedRecipe)?;
            if output.amount <= 0.0 || output.chance != 1.0 || output.extra != 0.0 {
                return Err(Issue::UnsupportedRecipe);
            }
            let ordinary = amount(output.amount)?;
            let bonus = ordinary.nonnegative_exact().ok_or(Issue::Precision)?
                - amount(output.ignored)?
                    .nonnegative_exact()
                    .ok_or(Issue::Precision)?;
            Ok(FluidProduct {
                fluid: fluid.into(),
                ordinary,
                bonus: Fraction::from_exact_checked(&bonus).ok_or(Issue::Precision)?,
            })
        })
        .collect::<Result<_, _>>()?;
    Ok(FluidRecipe { inputs, outputs })
}
