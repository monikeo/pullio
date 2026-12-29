//! Notices copied links, for Smart copy. Windows reports each change, so nothing runs in between.
//!
//! Only a short text with a web address in it is passed on. Everything else is dropped here, and so
//! is what a password manager has marked as private.

use std::{
    ffi::c_void,
    ptr::{null, null_mut},
    slice,
    sync::mpsc,
    thread,
    time::Duration,
};
use windows_sys::{
    w,
    Win32::{
        System::{
            DataExchange::{
                AddClipboardFormatListener, CloseClipboard, GetClipboardData, IsClipboardFormatAvailable,
                OpenClipboard, RegisterClipboardFormatW, RemoveClipboardFormatListener,
            },
            Memory::{GlobalLock, GlobalSize, GlobalUnlock},
            Threading::GetCurrentThreadId,
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, GetForegroundWindow, GetMessageW,
            GetWindowThreadProcessId, KillTimer, PostThreadMessageW, SetTimer, HWND_MESSAGE, MSG,
            WM_CLIPBOARDUPDATE, WM_QUIT, WM_TIMER,
        },
    },
};

/// The standard format of copied text.
const UNICODE_TEXT: u32 = 13;
/// A link is shorter, also with its title. The server uses the same limit.
const MAX_LENGTH: usize = 2000;
/// Many programs copy in two steps, and the second one fails while someone else reads. So the text is
/// read when nothing has changed for this many milliseconds.
const PAUSE: u32 = 250;
const PAUSE_TIMER: usize = 1;

/// Watches the clipboard until it is dropped.
pub struct Watcher {
    thread: u32,
}

impl Drop for Watcher {
    fn drop(&mut self) {
        // SAFETY: only a number is passed. When the thread has ended already, nothing happens.
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
    }
}

/// Calls `report` with every copied text that contains a web address.
pub fn watch(report: impl Fn(String) + Send + 'static) -> Option<Watcher> {
    let (started, start) = mpsc::channel();
    thread::spawn(move || {
        // SAFETY: the window belongs to this thread, which uses it only between making and destroying
        // it. `message` is plain data that Windows fills.
        unsafe {
            // An invisible window that only receives messages.
            let window = CreateWindowExW(0, w!("STATIC"), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), null_mut(), null());
            if window.is_null() || AddClipboardFormatListener(window) == 0 {
                return;
            }
            let _ = started.send(GetCurrentThreadId());
            let mut message = MSG::default();
            while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                match message.message {
                    // Someone who copies a link in Pullio itself does not need an offer.
                    WM_CLIPBOARDUPDATE if is_own_window_in_front() => {
                        KillTimer(window, PAUSE_TIMER);
                    }
                    // This also restarts a pause that is still running.
                    WM_CLIPBOARDUPDATE => {
                        SetTimer(window, PAUSE_TIMER, PAUSE, None);
                    }
                    WM_TIMER => {
                        KillTimer(window, PAUSE_TIMER);
                        if let Some(text) = copied_link(window) {
                            report(text);
                        }
                    }
                    _ => {
                        DispatchMessageW(&message);
                    }
                }
            }
            RemoveClipboardFormatListener(window);
            DestroyWindow(window);
        }
    });
    // Without a listener, the thread ends and this returns nothing.
    start.recv().ok().map(|thread| Watcher { thread })
}

fn is_own_window_in_front() -> bool {
    let mut program = 0;
    // SAFETY: `program` outlives the call. Without a window in front, it stays 0.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut program) };
    program == std::process::id()
}

/// The copied text, when it may be read and has a web address in it.
///
/// SAFETY: `window` must belong to the calling thread.
unsafe fn copied_link(window: *mut c_void) -> Option<String> {
    // Password managers mark what they copy with these names.
    let private = [w!("ExcludeClipboardContentFromMonitorProcessing"), w!("Clipboard Viewer Ignore")];
    if private.into_iter().any(|name| IsClipboardFormatAvailable(RegisterClipboardFormatW(name)) != 0) {
        return None;
    }
    // Another program can have the clipboard open for a moment.
    let mut tries = 0;
    while OpenClipboard(window) == 0 {
        tries += 1;
        if tries == 10 {
            return None;
        }
        thread::sleep(Duration::from_millis(20));
    }
    // This mark says yes or no, as a number.
    let kept_out = read(RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")), 4).is_some_and(|yes| yes == [0; 4]);
    let bytes = if kept_out { None } else { read(UNICODE_TEXT, (MAX_LENGTH + 1) * 2) };
    CloseClipboard();

    let units: Vec<u16> = bytes?.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    let length = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
    let text = String::from_utf16(&units[..length]).ok()?;
    (length <= MAX_LENGTH && (text.contains("https://") || text.contains("http://"))).then_some(text)
}

/// The first bytes of what the clipboard holds in one format.
///
/// SAFETY: the calling thread must have the clipboard open.
unsafe fn read(format: u32, most: usize) -> Option<Vec<u8>> {
    let memory = GetClipboardData(format);
    if memory.is_null() {
        return None;
    }
    let data = GlobalLock(memory);
    if data.is_null() {
        return None;
    }
    // The clipboard owns this memory and keeps it until it is closed.
    let copy = slice::from_raw_parts(data.cast::<u8>(), GlobalSize(memory).min(most)).to_vec();
    GlobalUnlock(memory);
    Some(copy)
}
