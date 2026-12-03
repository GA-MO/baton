//! Baton's own updates: one state machine that the scheduler, the tray menu, the popover and Settings
//! share. It checks latest.json on GitHub at launch and once a day while "Check for updates
//! automatically" is on, and on request; the update itself is verified against the public key in
//! tauri.conf.json before anything is replaced.

use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// Carries a Snapshot to every window whenever it changes.
pub const EVENT: &str = "update-state";
const SETTINGS_FILE: &str = "updates.json";
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// How often the scheduler wakes to see whether a day has passed. A wall-clock comparison, so a Mac
/// that sleeps through the night still checks soon after it wakes.
const TICK: Duration = Duration::from_secs(60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// A download of unknown size reports progress once per this many bytes.
const PROGRESS_STEP: u64 = 512 * 1024;

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Retry {
    Check,
    Update,
}

/// What the views show. A background check never enters Checking or Failed: it is silent.
#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(tag = "phase", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Phase {
    Idle,
    Checking,
    UpToDate,
    Available { version: String },
    Downloading { version: String, received: u64, total: Option<u64> },
    Installing { version: String },
    Failed { retry: Retry, version: Option<String>, message: String },
}

#[derive(Serialize, Clone)]
pub struct Snapshot {
    current: String,
    automatic: bool,
    #[serde(flatten)]
    phase: Phase,
}

/// The one network job in flight.
#[derive(Clone, Copy, PartialEq)]
enum Job {
    Check { manual: bool },
    Install,
}

struct Inner {
    phase: Phase,
    automatic: bool,
    job: Option<Job>,
    update: Option<Update>,
    last_check: Option<SystemTime>,
}

pub struct Updates(Mutex<Inner>);

fn lock(app: &AppHandle) -> MutexGuard<'_, Inner> {
    app.state::<Updates>().inner().0.lock().unwrap()
}

#[derive(Serialize, Deserialize)]
struct Saved {
    automatic: bool,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(SETTINGS_FILE))
}

/// On only when the file is missing or says so.
fn read_automatic(bytes: std::io::Result<Vec<u8>>) -> bool {
    match bytes {
        Err(e) if e.kind() == ErrorKind::NotFound => true,
        Err(e) => {
            eprintln!("updater: cannot read {SETTINGS_FILE} ({e}); automatic checks are off");
            false
        }
        Ok(bytes) => serde_json::from_slice::<Saved>(&bytes).map(|s| s.automatic).unwrap_or_else(|e| {
            eprintln!("updater: {SETTINGS_FILE} is not valid ({e}); automatic checks are off");
            false
        }),
    }
}

fn write_automatic(path: &PathBuf, automatic: bool) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(&Saved { automatic }).map_err(std::io::Error::other)?)?;
    std::fs::rename(tmp, path)
}

pub fn init(app: &AppHandle) {
    let automatic = settings_path(app).map_or(true, |path| read_automatic(std::fs::read(path)));
    app.manage(Updates(Mutex::new(Inner { phase: Phase::Idle, automatic, job: None, update: None, last_check: None })));
    let handle = app.clone();
    std::thread::spawn(move || loop {
        if due(&handle) {
            tauri::async_runtime::spawn(check(handle.clone(), false));
        }
        std::thread::sleep(TICK);
    });
}

fn due(app: &AppHandle) -> bool {
    let inner = lock(app);
    let stale = inner
        .last_check
        .is_none_or(|at| SystemTime::now().duration_since(at).map_or(true, |age| age >= EVERY));
    inner.automatic && inner.job.is_none() && stale
}

fn current(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

pub fn snapshot(app: &AppHandle) -> Snapshot {
    let inner = lock(app);
    Snapshot { current: current(app), automatic: inner.automatic, phase: inner.phase.clone() }
}

/// Tells every window and rebuilds the tray menu when what it shows changed.
fn publish(app: &AppHandle) {
    let snap = snapshot(app);
    let _ = app.emit(EVENT, &snap);
    crate::refresh_tray(app, tray_lines(&snap.phase));
}

fn set_phase(app: &AppHandle, phase: Phase) {
    lock(app).phase = phase;
    publish(app);
}

async fn check(app: AppHandle, manual: bool) {
    {
        let mut inner = lock(&app);
        match inner.job {
            Some(Job::Check { manual: false }) if manual => {
                inner.job = Some(Job::Check { manual: true });
                inner.phase = Phase::Checking;
            }
            Some(_) => return,
            None => {
                inner.job = Some(Job::Check { manual });
                inner.last_check = Some(SystemTime::now());
                if manual {
                    inner.phase = Phase::Checking;
                }
            }
        }
    }
    publish(&app);
    let result = match app.updater_builder().timeout(CHECK_TIMEOUT).build() {
        Ok(updater) => updater.check().await,
        Err(e) => Err(e),
    };
    {
        let mut inner = lock(&app);
        let manual = inner.job == Some(Job::Check { manual: true });
        inner.job = None;
        match result {
            Ok(Some(update)) => {
                eprintln!("updater: {} is available", update.version);
                inner.phase = Phase::Available { version: update.version.clone() };
                inner.update = Some(update);
            }
            Ok(None) => {
                eprintln!("updater: up to date");
                inner.phase = Phase::UpToDate;
                inner.update = None;
            }
            Err(e) => {
                eprintln!("updater: check failed ({}): {e}", if manual { "manual" } else { "background" });
                if manual {
                    inner.phase = Phase::Failed { retry: Retry::Check, version: None, message: check_message(&e) };
                }
            }
        }
    }
    publish(&app);
}

async fn install(app: AppHandle) {
    // A retry after a failed install asks GitHub again: the release may have been fixed since.
    let (stale, cached) = {
        let inner = lock(&app);
        if inner.job.is_some() {
            return;
        }
        (inner.update.is_none() || matches!(inner.phase, Phase::Failed { .. }), inner.update.as_ref().map(|u| u.version.clone()))
    };
    if stale {
        check(app.clone(), true).await;
        // A re-check that fails still belongs to the install the user retried, so it stays where they clicked.
        let mut inner = lock(&app);
        if let (Some(version), Phase::Failed { retry: Retry::Check, message, .. }) = (cached, &inner.phase) {
            inner.phase = Phase::Failed { retry: Retry::Update, version: Some(version), message: message.clone() };
            drop(inner);
            publish(&app);
        }
    }
    let update = {
        let mut inner = lock(&app);
        let (None, Phase::Available { .. }, Some(update)) = (inner.job, &inner.phase, inner.update.clone()) else {
            return;
        };
        inner.job = Some(Job::Install);
        inner.phase = Phase::Downloading { version: update.version.clone(), received: 0, total: None };
        update
    };
    publish(&app);
    let version = update.version.clone();
    let mut received: u64 = 0;
    let mut shown: Option<u64> = None;
    let result = update
        .download_and_install(
            |chunk, total| {
                received += chunk as u64;
                let step = total.map_or(received / PROGRESS_STEP, |t| received * 100 / t.max(1));
                if shown != Some(step) {
                    shown = Some(step);
                    set_phase(&app, Phase::Downloading { version: version.clone(), received, total });
                }
            },
            || set_phase(&app, Phase::Installing { version: version.clone() }),
        )
        .await;
    let Err(e) = result else {
        eprintln!("updater: installed {version}, relaunching");
        if crate::relaunch(app.clone()).is_err() {
            app.restart();
        }
        return;
    };
    eprintln!("updater: install of {version} failed: {e}");
    let mut inner = lock(&app);
    inner.job = None;
    inner.phase = Phase::Failed { retry: Retry::Update, version: Some(version), message: install_message(&e) };
    drop(inner);
    publish(&app);
}

fn check_message(e: &Error) -> String {
    match e {
        Error::Reqwest(e) if e.is_decode() => "GitHub sent update information Baton cannot read. Try again later.".into(),
        Error::Reqwest(_) | Error::Network(_) => "Baton couldn't reach GitHub. Check your internet connection, then try again.".into(),
        Error::ReleaseNotFound | Error::Serialization(_) | Error::Semver(_) | Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "GitHub didn't send Baton's update information. Try again later.".into()
        }
        other => format!("Baton couldn't check for updates: {other}."),
    }
}

/// Why an install failed.
fn install_message(e: &Error) -> String {
    match e {
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => {
            "The download isn't signed with Baton's release key, so it may be damaged or not from Baton. Nothing was installed.".into()
        }
        Error::Network(m) if m.contains("status") => "GitHub didn't send the update file. Try again later.".into(),
        Error::Reqwest(_) | Error::Network(_) => "The download from GitHub stopped. Check your internet connection, then try again.".into(),
        other => format!("Replacing Baton.app failed: {other}."),
    }
}

/// The tray menu's update lines: a disabled line that says what is happening, and the action, if any.
#[derive(PartialEq, Debug)]
pub struct TrayLines {
    pub line: String,
    pub action: Option<&'static str>,
}

pub fn tray_lines(phase: &Phase) -> Option<TrayLines> {
    match phase {
        Phase::Available { version } => Some(TrayLines { line: format!("Baton {version} is available"), action: Some("Update") }),
        Phase::Downloading { version, .. } => Some(TrayLines { line: format!("Downloading Baton {version}…"), action: None }),
        Phase::Installing { version } => Some(TrayLines { line: format!("Installing Baton {version}…"), action: None }),
        Phase::Failed { retry: Retry::Update, version: Some(version), .. } => Some(TrayLines { line: format!("Baton {version} didn't install"), action: Some("Retry Update") }),
        _ => None,
    }
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

#[tauri::command]
pub fn check_for_updates(app: AppHandle) {
    tauri::async_runtime::spawn(check(app, true));
}

#[tauri::command]
pub fn install_update(app: AppHandle) {
    tauri::async_runtime::spawn(install(app));
}

#[tauri::command]
pub fn set_automatic_updates(app: AppHandle, on: bool) -> Result<Snapshot, String> {
    let path = settings_path(&app).ok_or("Baton has no settings folder")?;
    write_automatic(&path, on).map_err(|e| format!("Baton couldn't save the setting in {}: {e}", path.display()))?;
    lock(&app).automatic = on;
    publish(&app);
    if due(&app) {
        tauri::async_runtime::spawn(check(app.clone(), false));
    }
    Ok(snapshot(&app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_is_on_only_when_the_file_is_missing_or_says_so() {
        let missing = Err(std::io::Error::from(ErrorKind::NotFound));
        assert!(read_automatic(missing));
        assert!(read_automatic(Ok(br#"{"automatic":true}"#.to_vec())));
        assert!(read_automatic(Ok(br#"{"automatic":true,"later":1}"#.to_vec())));
        assert!(!read_automatic(Ok(br#"{"automatic":false}"#.to_vec())));
        for bad in [&b""[..], b"{", b"null", b"[]", br#"{"automatic":"yes"}"#, br#"{"automatic":1}"#, b"{}", b"\xff\xfe"] {
            assert!(!read_automatic(Ok(bad.to_vec())), "{:?}", String::from_utf8_lossy(bad));
        }
        assert!(!read_automatic(Err(std::io::Error::from(ErrorKind::PermissionDenied))));
    }

    #[test]
    fn the_tray_shows_an_available_update_its_progress_and_a_failed_install() {
        let v = || "0.2.1".to_string();
        assert_eq!(tray_lines(&Phase::Available { version: v() }), Some(TrayLines { line: "Baton 0.2.1 is available".into(), action: Some("Update") }));
        assert_eq!(tray_lines(&Phase::Downloading { version: v(), received: 1, total: None }), Some(TrayLines { line: "Downloading Baton 0.2.1…".into(), action: None }));
        assert_eq!(tray_lines(&Phase::Installing { version: v() }), Some(TrayLines { line: "Installing Baton 0.2.1…".into(), action: None }));
        let failed = Phase::Failed { retry: Retry::Update, version: Some(v()), message: "x".into() };
        assert_eq!(tray_lines(&failed), Some(TrayLines { line: "Baton 0.2.1 didn't install".into(), action: Some("Retry Update") }));
        for quiet in [Phase::Idle, Phase::Checking, Phase::UpToDate, Phase::Failed { retry: Retry::Check, version: None, message: "x".into() }] {
            assert_eq!(tray_lines(&quiet), None);
        }
    }

    #[test]
    fn a_bad_signature_says_the_update_was_not_installed_and_why() {
        let e = Error::SignedVersionMismatch { signed: "0.2.0".into(), announced: "0.2.1".into() };
        assert_eq!(install_message(&e), "The download isn't signed with Baton's release key, so it may be damaged or not from Baton. Nothing was installed.");
        assert!(install_message(&Error::MissingSignedVersion).contains("isn't signed"));
        assert!(install_message(&Error::Network("reset".into())).starts_with("The download from GitHub stopped"));
        let missing = Error::Network("Download request failed with status: 404 Not Found".into());
        assert_eq!(install_message(&missing), "GitHub didn't send the update file. Try again later.");
    }

    #[test]
    fn a_missing_release_or_bad_json_is_not_called_a_network_problem() {
        assert!(check_message(&Error::ReleaseNotFound).starts_with("GitHub didn't send"));
        let json = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
        assert!(check_message(&Error::Serialization(json)).starts_with("GitHub didn't send"));
        assert!(check_message(&Error::Network("reset".into())).starts_with("Baton couldn't reach GitHub"));
    }

    #[test]
    fn the_snapshot_is_flat_json_with_camel_case_fields() {
        let snap = Snapshot { current: "0.2.0".into(), automatic: true, phase: Phase::Downloading { version: "0.2.1".into(), received: 5, total: Some(10) } };
        assert_eq!(
            serde_json::to_value(&snap).unwrap(),
            serde_json::json!({ "current": "0.2.0", "automatic": true, "phase": "downloading", "version": "0.2.1", "received": 5, "total": 10 })
        );
        let failed = Snapshot { current: "0.2.0".into(), automatic: false, phase: Phase::Failed { retry: Retry::Check, version: None, message: "m".into() } };
        assert_eq!(
            serde_json::to_value(&failed).unwrap(),
            serde_json::json!({ "current": "0.2.0", "automatic": false, "phase": "failed", "retry": "check", "version": null, "message": "m" })
        );
    }
}
