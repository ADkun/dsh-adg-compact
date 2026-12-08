//! Where the archive lives when nobody says otherwise.

use std::path::PathBuf;

/// Resolution order: `--archive`, then `ADGC_ARCHIVE`, then the same place the
/// plugin defaults to - `<dsh home>/state/dsh-adg-compact/archive` - so a doctor
/// run and a plugin run are looking at one archive instead of two.
pub fn archive_root(explicit: Option<PathBuf>) -> PathBuf {
    if let Some(path) = explicit {
        return path;
    }
    if let Some(value) = std::env::var_os("ADGC_ARCHIVE") {
        if !value.is_empty() {
            return PathBuf::from(value);
        }
    }
    dsh_home()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("state")
        .join("dsh-adg-compact")
        .join("archive")
}

/// The DSH home the plugin would write under: `DSH_HOME`, else `~/.dsh`.
fn dsh_home() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("DSH_HOME") {
        if !value.is_empty() {
            return Some(PathBuf::from(value));
        }
    }
    home().map(|home| home.join(".dsh"))
}

#[cfg(target_os = "windows")]
fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
}

#[cfg(not(target_os = "windows"))]
fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_wins() {
        assert_eq!(archive_root(Some(PathBuf::from("/tmp/x"))), PathBuf::from("/tmp/x"));
    }

    #[test]
    fn default_matches_the_plugin() {
        let root = archive_root(None);
        let text = root.to_string_lossy().replace('\\', "/");
        assert!(text.ends_with(".dsh/state/dsh-adg-compact/archive"), "{text}");
    }
}
