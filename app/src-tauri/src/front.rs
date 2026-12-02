//! Where the front goes when Baton steps back. When Baton hides (⌘H, or closing its last window),
//! macOS hands the front to the next app with a window on screen, and the agent Chrome's windows sit
//! behind the user's apps: it took the front for 3.5 s in a real incident. So Baton remembers the
//! last app the user was in that is neither Baton nor the agent Chrome, and activates it first.

use std::path::PathBuf;
use std::ptr::NonNull;
use std::sync::Mutex;

use block2::RcBlock;
use objc2_app_kit::{
    NSApplicationActivationOptions, NSApplicationWillHideNotification, NSRunningApplication,
    NSWorkspace, NSWorkspaceApplicationKey, NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter};

/// Apps the user activated, most recent last, without Baton.
static RECENT: Mutex<Vec<i32>> = Mutex::new(Vec::new());
const KEEP: usize = 8;

/// Records each activation and, before Baton hides, activates the app the user was in. The app in
/// front when Baton starts counts too: an app the user is already in sends no activation.
pub fn start() {
    let workspace = NSWorkspace::sharedWorkspace();
    if let Some(app) = workspace.frontmostApplication() {
        record(app.processIdentifier());
    }
    let activated = RcBlock::new(|n: NonNull<NSNotification>| {
        // SAFETY: NSWorkspace posts this notification with a valid NSNotification.
        let n = unsafe { n.as_ref() };
        let Some(info) = n.userInfo() else { return };
        // SAFETY: NSWorkspaceApplicationKey is a constant NSString exported by AppKit.
        let Some(app) = info.objectForKey(unsafe { NSWorkspaceApplicationKey }) else { return };
        if let Ok(app) = app.downcast::<NSRunningApplication>() {
            record(app.processIdentifier());
        }
    });
    let will_hide = RcBlock::new(|_: NonNull<NSNotification>| give_back());
    // SAFETY: the names are AppKit's constants, and both blocks only take the NSNotification they are given.
    unsafe {
        let token = workspace.notificationCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidActivateApplicationNotification),
            None,
            None,
            &activated,
        );
        std::mem::forget(token);
        let token = NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationWillHideNotification),
            None,
            None,
            &will_hide,
        );
        std::mem::forget(token);
    }
}

fn record(pid: i32) {
    if pid == std::process::id() as i32 || pid <= 0 {
        return;
    }
    let mut recent = RECENT.lock().unwrap();
    recent.retain(|&p| p != pid);
    recent.push(pid);
    if recent.len() > KEEP {
        recent.remove(0);
    }
}

/// Activates the most recent app the user was in that still runs and is not the agent Chrome.
fn give_back() {
    let agent = agent_chrome_pid();
    let recent = RECENT.lock().unwrap().clone();
    for pid in recent.into_iter().rev() {
        if Some(pid) == agent {
            continue;
        }
        let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { continue };
        if app.isTerminated() {
            continue;
        }
        app.activateWithOptions(NSApplicationActivationOptions::empty());
        return;
    }
}

/// The agent Chrome's pid as the CLI last confirmed it from the process table (`browser.json`).
fn agent_chrome_pid() -> Option<i32> {
    let home = std::env::var_os("BATON_HOME").map(PathBuf::from).or_else(|| {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/Baton"))
    })?;
    let text = std::fs::read_to_string(home.join("browser.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value.get("pid")?.as_i64().map(|p| p as i32)
}
