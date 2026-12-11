//! Item identities use a bare prototype name for normal quality.

pub(crate) fn split(key: &str) -> Result<(&str, &str), String> {
    match key.split_once('/') {
        None => Ok((key, "normal")),
        Some((name, quality)) if !name.is_empty() && is_quality(quality) => Ok((name, quality)),
        _ => Err(format!("invalid item key: {key}")),
    }
}

pub(crate) fn is_quality(quality: &str) -> bool {
    matches!(quality, "normal" | "uncommon" | "rare" | "epic" | "legendary")
}

pub(crate) fn normalize(key: &mut String) -> Result<(), String> {
    let (name, quality) = split(key)?;
    if quality == "normal" {
        key.truncate(name.len());
    }
    Ok(())
}

pub(super) fn qualify(name: &str, quality: &str) -> Result<String, String> {
    if name.contains('/') {
        return Err(format!("invalid item prototype name: {name}"));
    }
    Ok(if quality == "normal" { name.to_owned() } else { format!("{name}/{quality}") })
}
