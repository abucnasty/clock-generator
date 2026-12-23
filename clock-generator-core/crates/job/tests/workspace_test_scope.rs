//! Verifies that `.github/workflows/test.yml`'s `Rust core` `cargo test` command does not silently skip any crate or
//! target that holds tests. When an omitted crate gains its first test (or a doc-test / bin target is added while
//! `--lib --tests` is used), this test fails and names the file.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("crates/job is two levels under clock-generator-core")
        .to_path_buf()
}

fn repo_root() -> PathBuf {
    workspace_root()
        .parent()
        .expect("clock-generator-core is under repository root")
        .to_path_buf()
}

/// Parses `members = ["...", ...]` from the workspace `Cargo.toml`.
fn workspace_members(manifest: &str) -> Vec<String> {
    let mut in_workspace = false;
    let mut collecting = false;
    let mut members = Vec::new();
    for raw_line in manifest.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.starts_with('[') {
            in_workspace = line == "[workspace]";
            collecting = false;
            continue;
        }
        if !in_workspace {
            continue;
        }
        if let Some(rest) = line.strip_prefix("members") {
            let rest = rest.trim_start();
            if let Some(after_eq) = rest.strip_prefix('=') {
                collecting = true;
                extract_quoted(after_eq, &mut members);
                if after_eq.contains(']') {
                    collecting = false;
                }
            }
        } else if collecting {
            extract_quoted(line, &mut members);
            if line.contains(']') {
                collecting = false;
            }
        }
    }
    members
}

fn extract_quoted(s: &str, out: &mut Vec<String>) {
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '"' {
            let mut item = String::new();
            for next in chars.by_ref() {
                if next == '"' {
                    break;
                }
                item.push(next);
            }
            out.push(item);
        }
    }
}

/// Parses `[package] name = "..."` from a member's `Cargo.toml`.
fn package_name(manifest: &str) -> Option<String> {
    let mut in_package = false;
    for raw_line in manifest.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.starts_with('[') {
            in_package = line == "[package]";
            continue;
        }
        if !in_package {
            continue;
        }
        if let Some(rest) = line.strip_prefix("name") {
            let rest = rest.trim_start();
            if let Some(after_eq) = rest.strip_prefix('=') {
                let mut names = Vec::new();
                extract_quoted(after_eq, &mut names);
                if let Some(name) = names.into_iter().next() {
                    return Some(name);
                }
            }
        }
    }
    None
}

/// Extracts the `run:` command of the `Tests` step inside job `core` in `.github/workflows/test.yml`.
fn ci_cargo_test_command(workflow: &str) -> String {
    let mut in_core = false;
    let mut in_tests_step = false;
    for line in workflow.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 2 && trimmed.ends_with(':') {
            in_core = trimmed == "core:";
            in_tests_step = false;
            continue;
        }
        if !in_core {
            continue;
        }
        if trimmed.starts_with("- name:") {
            in_tests_step = trimmed.trim_start_matches("- name:").trim() == "Tests";
            continue;
        }
        if in_tests_step {
            if let Some(cmd) = trimmed.strip_prefix("run:") {
                return cmd.trim().to_string();
            }
        }
    }
    panic!("could not find `core` job `Tests` step `run:` command in .github/workflows/test.yml");
}

struct CargoTestScope {
    workspace: bool,
    packages: BTreeSet<String>,
    lib_and_tests_only: bool,
}

fn parse_cargo_test_scope(command: &str) -> CargoTestScope {
    let tokens: Vec<&str> = command.split_whitespace().collect();
    assert!(
        tokens.len() >= 2 && tokens[0] == "cargo" && tokens[1] == "test",
        "expected `cargo test ...` in core Tests step, found: {command}"
    );
    let mut workspace = false;
    let mut packages = BTreeSet::new();
    let mut has_lib = false;
    let mut has_tests = false;
    let mut has_doc = false;
    let mut i = 2;
    while i < tokens.len() {
        match tokens[i] {
            "--workspace" | "--all" => workspace = true,
            "-p" | "--package" => {
                i += 1;
                let pkg = tokens.get(i).expect("-p/--package requires a package name");
                packages.insert((*pkg).to_string());
            }
            "--lib" => has_lib = true,
            "--tests" => has_tests = true,
            "--doc" => has_doc = true,
            _ => {}
        }
        i += 1;
    }
    assert!(
        workspace || !packages.is_empty(),
        "cargo test command selects neither --workspace nor any -p package: {command}"
    );
    CargoTestScope {
        workspace,
        packages,
        lib_and_tests_only: (has_lib || has_tests) && !has_doc,
    }
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if path.file_name().and_then(|n| n.to_str()) == Some("target") {
                continue;
            }
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

/// Strips comments and string/char literals from Rust source, keeping code structure so attribute checks do not fire on
/// prose comments or string literals.
fn strip_comments_and_strings(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < bytes.len() {
        // Line comment
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Nested block comment
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            let mut depth = 1usize;
            i += 2;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            out.push(' ');
            continue;
        }
        // Raw string literal: r"...", r#"..."#, br#"..."#, cr#"..."#
        let raw_start = if bytes[i] == b'r' {
            Some(i + 1)
        } else if (bytes[i] == b'b' || bytes[i] == b'c') && bytes.get(i + 1) == Some(&b'r') {
            Some(i + 2)
        } else {
            None
        };
        if let Some(mut j) = raw_start {
            let mut hashes = 0usize;
            while bytes.get(j) == Some(&b'#') {
                hashes += 1;
                j += 1;
            }
            if bytes.get(j) == Some(&b'"') {
                i = j + 1;
                while i < bytes.len() {
                    if bytes[i] == b'"' {
                        let mut matched = 0usize;
                        while matched < hashes && bytes.get(i + 1 + matched) == Some(&b'#') {
                            matched += 1;
                        }
                        if matched == hashes {
                            i += 1 + hashes;
                            break;
                        }
                    }
                    i += 1;
                }
                out.push(' ');
                continue;
            }
        }
        // Normal string literal
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push(' ');
            continue;
        }
        // Char literal (avoid lifetimes like `'a` or `'static`)
        if bytes[i] == b'\'' {
            if bytes.get(i + 1) == Some(&b'\\') {
                i += 2;
                while i < bytes.len() && bytes[i] != b'\'' {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                out.push(' ');
                continue;
            } else if bytes.get(i + 2) == Some(&b'\'') {
                i += 3;
                out.push(' ');
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

/// Returns true if stripped Rust code contains a `#[test]` (or `#[...::test]`) or `#[cfg(...test...)]` attribute.
fn contains_test_attribute(src: &str) -> bool {
    let code = strip_comments_and_strings(src);
    let bytes = code.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'#' {
            let mut j = i + 1;
            if bytes.get(j) == Some(&b'!') {
                j += 1;
            }
            while bytes.get(j).is_some_and(|b| b.is_ascii_whitespace()) {
                j += 1;
            }
            if bytes.get(j) == Some(&b'[') {
                let start = j + 1;
                let mut depth = 1usize;
                let mut k = start;
                while k < bytes.len() && depth > 0 {
                    match bytes[k] {
                        b'[' => depth += 1,
                        b']' => depth -= 1,
                        _ => {}
                    }
                    k += 1;
                }
                if depth == 0 {
                    let attr = &code[start..k - 1];
                    let compact: String = attr.chars().filter(|c| !c.is_whitespace()).collect();
                    let attr_name = compact.split('(').next().unwrap_or(&compact);
                    if attr_name == "test" || attr_name.ends_with("::test") {
                        return true;
                    }
                    if let Some(cfg_inner) = compact.strip_prefix("cfg(").and_then(|s| s.strip_suffix(')')) {
                        if has_ident_token(cfg_inner, "test") {
                            return true;
                        }
                    }
                }
                i = k;
                continue;
            }
        }
        i += 1;
    }
    false
}

fn has_ident_token(s: &str, target: &str) -> bool {
    s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|tok| tok == target)
}

fn contains_doctest_fence(src: &str) -> bool {
    src.lines().any(|line| {
        let trimmed = line.trim_start();
        let doc = trimmed
            .strip_prefix("///")
            .or_else(|| trimmed.strip_prefix("//!"));
        doc.is_some_and(|text| text.trim_start().starts_with("```"))
    })
}

#[test]
fn ci_cargo_test_covers_every_crate_with_tests() {
    // Sanity-check the attribute scanner on comments, strings, and real attributes.
    assert!(!contains_test_attribute("// #[test]\n/* #[cfg(test)] */\nconst S: &str = \"#[test]\";\n"));
    assert!(contains_test_attribute("#[test]\nfn a() {}\n"));
    assert!(contains_test_attribute("#[cfg(test)]\nmod tests {}\n"));
    assert!(contains_test_attribute("#[cfg(all(unix, test))]\nmod tests {}\n"));
    assert!(contains_test_attribute("#[core::prelude::v1::test]\nfn a() {}\n"));

    let ws_root = workspace_root();
    let ws_manifest = fs::read_to_string(ws_root.join("Cargo.toml")).expect("workspace Cargo.toml");
    let member_paths = workspace_members(&ws_manifest);
    assert!(!member_paths.is_empty(), "workspace Cargo.toml lists no members");

    let workflow = fs::read_to_string(repo_root().join(".github/workflows/test.yml"))
        .expect(".github/workflows/test.yml");
    let command = ci_cargo_test_command(&workflow);
    let scope = parse_cargo_test_scope(&command);

    let mut members: Vec<(String, PathBuf)> = Vec::new();
    let mut member_names = BTreeSet::new();
    for rel in &member_paths {
        let dir = ws_root.join(rel);
        let manifest = fs::read_to_string(dir.join("Cargo.toml"))
            .unwrap_or_else(|e| panic!("could not read {rel}/Cargo.toml: {e}"));
        let name = package_name(&manifest)
            .unwrap_or_else(|| panic!("no [package] name in {rel}/Cargo.toml"));
        member_names.insert(name.clone());
        members.push((name, dir));
    }

    for pkg in &scope.packages {
        assert!(
            member_names.contains(pkg),
            "test.yml runs `-p {pkg}`, which is not a workspace member ({member_names:?})"
        );
    }

    let mut problems = Vec::new();
    for (name, dir) in &members {
        let included = scope.workspace || scope.packages.contains(name);
        let manifest = fs::read_to_string(dir.join("Cargo.toml")).expect("member Cargo.toml");
        let mut rs_files = Vec::new();
        collect_rs_files(dir, &mut rs_files);

        if !included {
            let mut integration_tests = Vec::new();
            collect_rs_files(&dir.join("tests"), &mut integration_tests);
            if !integration_tests.is_empty() || manifest.contains("[[test]]") {
                problems.push(format!(
                    "omitted package `{name}` has integration tests; add `-p {name}` to `.github/workflows/test.yml`"
                ));
            }
            for extra in ["benches", "examples"] {
                let mut found = Vec::new();
                collect_rs_files(&dir.join(extra), &mut found);
                if !found.is_empty() {
                    problems.push(format!(
                        "omitted package `{name}` has `{extra}/` targets; update `.github/workflows/test.yml`"
                    ));
                }
            }
            if dir.join("src/main.rs").exists() || dir.join("src/bin").exists() {
                problems.push(format!(
                    "omitted package `{name}` has binary targets; update `.github/workflows/test.yml`"
                ));
            }
            for file in &rs_files {
                let src = fs::read_to_string(file).expect("read .rs");
                if contains_test_attribute(&src) {
                    let rel = file.strip_prefix(&ws_root).unwrap_or(file);
                    problems.push(format!(
                        "omitted package `{name}` has test code in `{}`; add `-p {name}` to `.github/workflows/test.yml`",
                        rel.display()
                    ));
                }
                if contains_doctest_fence(&src) {
                    let rel = file.strip_prefix(&ws_root).unwrap_or(file);
                    problems.push(format!(
                        "omitted package `{name}` has doc code fences in `{}`; add `-p {name}` and `--doc` to `.github/workflows/test.yml`",
                        rel.display()
                    ));
                }
            }
        } else if scope.lib_and_tests_only {
            if dir.join("src/main.rs").exists()
                || dir.join("src/bin").exists()
                || manifest.contains("[[bin]]")
                || dir.join("examples").exists()
                || manifest.contains("[[example]]")
            {
                problems.push(format!(
                    "package `{name}` has bin/example targets skipped by `--lib --tests`; update `.github/workflows/test.yml`"
                ));
            }
            for file in &rs_files {
                let src = fs::read_to_string(file).expect("read .rs");
                if contains_doctest_fence(&src) {
                    let rel = file.strip_prefix(&ws_root).unwrap_or(file);
                    problems.push(format!(
                        "package `{name}` has doc code fences in `{}` skipped by `--lib --tests`; add `--doc` to `.github/workflows/test.yml`",
                        rel.display()
                    ));
                }
            }
        }
    }

    assert!(
        problems.is_empty(),
        "workspace test scope check failed:\n- {}",
        problems.join("\n- ")
    );
}
