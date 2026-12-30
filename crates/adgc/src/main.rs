//! `adgc` — the context folding kernel.
//!
//! Three jobs, one binary: speak the stdio protocol (`serve`), explain itself
//! (`doctor`), and prove it still works (`selftest`). The plugin launches
//! `serve`; the rest exist so a user, a CI job, or a future maintainer can
//! interrogate the same binary the agent is using.

#![deny(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing, clippy::panic)]

mod paths;
mod selftest;
mod server;

use std::io::Write;
use std::path::PathBuf;

use adgc_store::{Mode, Store};
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "adgc",
    version,
    about = "Context folding kernel for dsh-adg-compact",
    disable_help_subcommand = true
)]
struct Cli {
    /// Archive directory. Defaults to the platform data directory.
    #[arg(long, global = true, env = "ADGC_ARCHIVE", value_name = "DIR")]
    archive: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the stdio protocol on stdin/stdout.
    Serve,
    /// Report version, archive location and size.
    Doctor {
        #[arg(long)]
        json: bool,
    },
    /// Run the built-in round-trip checks.
    Selftest,
    /// Search the archive from a shell.
    Search {
        query: String,
        #[arg(long, default_value_t = 5)]
        context: u64,
        #[arg(long, default_value_t = 20)]
        limit: u64,
    },
    /// Print an archived block.
    Get {
        block: String,
        /// `from` or `from:count`, 1-based.
        #[arg(long)]
        lines: Option<String>,
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Archive size summary.
    Stats {
        #[arg(long)]
        json: bool,
    },
}

fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let root = paths::archive_root(cli.archive.clone());
    match cli.command {
        Command::Serve => server::serve(root),
        Command::Doctor { json } => doctor(&root, json),
        Command::Selftest => selftest::run(&root),
        Command::Search { query, context, limit } => search(&root, &query, context as usize, limit as usize),
        Command::Get { block, lines, out } => get(&root, &block, lines.as_deref(), out),
        Command::Stats { json } => stats(&root, json),
    }
}

fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    let suffix = UNITS.get(unit).copied().unwrap_or("B");
    if unit == 0 {
        format!("{bytes} {suffix}")
    } else {
        format!("{value:.1} {suffix}")
    }
}

fn doctor(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let writable = {
        let probe = root.join(".write-probe");
        match std::fs::create_dir_all(root) {
            Ok(()) => match std::fs::write(&probe, b"ok") {
                Ok(()) => {
                    let _ = std::fs::remove_file(&probe);
                    true
                }
                Err(_) => false,
            },
            Err(_) => false,
        }
    };
    let store = Store::open(root)?;
    let stats = store.stats()?;
    let exe = std::env::current_exe()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    if json {
        let body = serde_json::json!({
            "version": env!("CARGO_PKG_VERSION"),
            "proto": 1,
            "schema": adgc_store::SCHEMA_VERSION,
            "archive": root.to_string_lossy(),
            "writable": writable,
            "blocks": stats.blocks,
            "sessions": stats.sessions,
            "raw_bytes": stats.raw_bytes,
            "stored_bytes": stats.stored_bytes,
            "binary": exe,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
        });
        println!("{}", serde_json::to_string_pretty(&body)?);
        return Ok(());
    }
    println!("adgc {}", env!("CARGO_PKG_VERSION"));
    println!("binary   {exe}");
    println!("platform {}-{}", std::env::consts::OS, std::env::consts::ARCH);
    println!("archive  {}", root.display());
    println!("writable {}", if writable { "yes" } else { "NO" });
    println!("blocks   {}", stats.blocks);
    println!("sessions {}", stats.sessions);
    println!(
        "stored   {} of {} ({}%)",
        human_bytes(stats.stored_bytes as u64),
        human_bytes(stats.raw_bytes as u64),
        if stats.raw_bytes > 0 {
            (stats.stored_bytes * 100 / stats.raw_bytes) as i64
        } else {
            0
        }
    );
    Ok(())
}

fn stats(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let store = Store::open(root)?;
    let stats = store.stats()?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&serde_json::json!({
                "archive": root.to_string_lossy(),
                "blocks": stats.blocks,
                "sessions": stats.sessions,
                "raw_bytes": stats.raw_bytes,
                "stored_bytes": stats.stored_bytes,
            }))?
        );
        return Ok(());
    }
    let ratio = if stats.raw_bytes > 0 {
        (stats.stored_bytes * 100 / stats.raw_bytes) as i64
    } else {
        0
    };
    println!(
        "{} blocks · {} sessions · {} → {} ({ratio}%)",
        stats.blocks,
        stats.sessions,
        human_bytes(stats.raw_bytes as u64),
        human_bytes(stats.stored_bytes as u64)
    );
    Ok(())
}

fn search(root: &std::path::Path, query: &str, context: usize, limit: usize) -> anyhow::Result<()> {
    let store = Store::open(root)?;
    let page = store.search(query, context, None, limit, None)?;
    if page.hits.is_empty() {
        println!("no hits in {} blocks", page.scanned_blocks);
        return Ok(());
    }
    for hit in &page.hits {
        println!("{}:{}", hit.block_id, hit.line);
        for line in &hit.before {
            println!("   {line}");
        }
        println!("  >{}", hit.text);
        for line in &hit.after {
            println!("   {line}");
        }
    }
    if page.has_more {
        if let Some(cursor) = page.cursor {
            println!("-- more, cursor {cursor}");
        }
    }
    Ok(())
}

fn get(
    root: &std::path::Path,
    block: &str,
    lines: Option<&str>,
    out: Option<PathBuf>,
) -> anyhow::Result<()> {
    let (from, count) = match lines {
        Some(spec) => match spec.split_once(':') {
            Some((from, count)) => (
                from.trim().parse::<usize>().unwrap_or(1),
                count.trim().parse::<usize>().unwrap_or(0),
            ),
            None => (spec.trim().parse::<usize>().unwrap_or(1), 0),
        },
        None => (1, 0),
    };
    let store = Store::open(root)?;
    let mode = if from <= 1 && count == 0 { Mode::All } else { Mode::Lines };
    let fetched = store.fetch(block, mode, from, count)?;
    match out {
        Some(path) => {
            std::fs::write(&path, &fetched.bytes)?;
            eprintln!("wrote {} bytes to {}", fetched.bytes.len(), path.display());
        }
        None => {
            let mut stdout = std::io::stdout().lock();
            stdout.write_all(&fetched.bytes)?;
            stdout.flush()?;
        }
    }
    Ok(())
}
