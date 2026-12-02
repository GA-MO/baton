//! macOS notifications. UNUserNotificationCenter is the real API, but it
//! refuses ad-hoc signed apps ("Notifications are not allowed for this
//! application", measured on macOS 27), and NSUserNotification, which the
//! Tauri notification plugin uses, delivers nothing. Until the app has a
//! Developer ID, a refused authorization falls back to AppleScript's
//! `display notification`, which shows the banner under Script Editor.

use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNUserNotificationCenter,
};

static AUTHORIZED: AtomicBool = AtomicBool::new(false);

fn describe(error: *mut NSError) -> Option<String> {
    // SAFETY: the completion handlers pass either null or a valid NSError.
    unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string())
}

pub fn request_permission() {
    let done = RcBlock::new(|granted: Bool, error: *mut NSError| {
        AUTHORIZED.store(granted.as_bool(), Ordering::Relaxed);
        if let Some(message) = describe(error) {
            eprintln!("notification permission: {message}; using AppleScript notifications");
        }
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &done,
    );
}

pub fn post(title: &str, body: &str) {
    if AUTHORIZED.load(Ordering::Relaxed) {
        post_native(title, body);
    } else {
        post_applescript(title, body);
    }
}

fn post_native(title: &str, body: &str) {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    let id = NSUUID::UUID().UUIDString();
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
    let done = RcBlock::new(|error: *mut NSError| {
        if let Some(message) = describe(error) {
            eprintln!("notification not delivered: {message}");
        }
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&done));
}

/// Title and body travel as argv, never inside the script text.
fn post_applescript(title: &str, body: &str) {
    let spawned = Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run",
            title,
            body,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn();
    match spawned {
        Ok(mut child) => {
            std::thread::spawn(move || child.wait());
        }
        Err(e) => eprintln!("notification not delivered: {e}"),
    }
}
