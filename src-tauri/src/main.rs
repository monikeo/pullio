//! Pullio for Windows: one window, a tray icon, and the server that does the work.

// No console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clipboard;
mod offer;
mod server;
mod system;

use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::ChildStdin,
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{Color, DownloadEvent, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, RunEvent, Theme, Url, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;

pub const WINDOW: &str = "main";
/// A closed window keeps its page for a while, so opening it again is instant.
const KEEP_PAGE: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
struct State {
    /// Where the window finds the server, such as `http://127.0.0.1:50123`. None while it starts.
    address: Option<String>,
    /// Opens the window's session. New at every start of the server.
    secret: String,
    to_server: Option<ChildStdin>,
    /// Recent starts of the server.
    starts: Vec<Instant>,
    /// Downloads and conversions that are waiting or running.
    running: u64,
    folder: PathBuf,
    keep_running: bool,
    tray_notice: bool,
    /// A link from another program that the page has not received yet.
    link: Option<String>,
    /// A page sent with the button in the browser, before the server was ready.
    sent_page: Option<String>,
    /// The small window should be on the screen.
    offering: bool,
    /// Smart copy is on.
    watcher: Option<clipboard::Watcher>,
    page_ready: bool,
    /// Changes whenever the window opens or closes, so an old clean-up knows that it is outdated.
    turn: u64,
    update: Option<server::Update>,
    /// The server has just confirmed the waiting update again. Without that, it is not installed.
    update_checked: bool,
    quitting: bool,
}

#[derive(Default)]
pub struct Shell {
    state: Mutex<State>,
    /// Held while a window is made or moved to a new address, so that happens once at a time.
    opening: Mutex<()>,
}

/// The shared state. Never keep it while calling Tauri, because its handlers use it too.
fn lock(app: &AppHandle) -> MutexGuard<'_, State> {
    app.state::<Shell>().inner().state.lock().unwrap_or_else(PoisonError::into_inner)
}

fn main() {
    tauri::Builder::default()
        // First, so a second start of Pullio only wakes up the first one.
        .plugin(tauri_plugin_single_instance::init(|app, args, _folder| {
            if args.iter().any(|arg| arg == "--quit") {
                // An installer is asking, so a second one must not start.
                lock(app).update = None;
                quit(app);
            } else {
                follow(app, &args);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Shell::default())
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            // The installer asks a running Pullio to close. None is running.
            if args.iter().any(|arg| arg == "--quit") {
                std::process::exit(0);
            }
            let app = app.handle().clone();
            make_tray(&app)?;
            if let Err(error) = server::start(&app) {
                eprintln!("{error}");
                let app = app.clone();
                thread::spawn(move || server::fail(&app));
            } else if !args.iter().any(|arg| arg == "--hidden") {
                follow(&app, &args);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == WINDOW => {
                    api.prevent_close();
                    close_window(app);
                }
                // Whoever goes to Pullio itself does not need the small window any more.
                WindowEvent::Focused(true) if window.label() == WINDOW && lock(app).offering => offer::set(app, false),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Pullio could not start")
        .run(|app, event| {
            // Pullio keeps running without a window until someone quits it.
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                if !lock(app).quitting {
                    api.prevent_exit();
                }
            }
        });
}

/// Does what a start of Pullio asks for: open a link, offer one, or only show the window.
fn follow(app: &AppHandle, args: &[String]) {
    match link_in(args) {
        Some(Link::Offer(link)) => offer::request(app, link),
        Some(Link::Open(link)) => open_window(app, Some(link)),
        None => open_window(app, None),
    }
}

// ── The window ───────────────────────────────────────────────────────────────

/// Show the window, and hand over a link if there is one.
fn open_window(app: &AppHandle, link: Option<String>) {
    let app = app.clone();
    // Making a window inside the event of another one can block Windows, so it gets its own thread.
    thread::spawn(move || {
        let shell = app.state::<Shell>();
        let _one = shell.opening.lock();
        let (link, page_ready) = {
            let mut state = lock(&app);
            if state.quitting {
                return;
            }
            state.turn += 1;
            if link.is_some() {
                state.link = link;
            }
            let page_ready = state.page_ready;
            // A page that is still loading gets the link with its address.
            (if page_ready { state.link.take() } else { None }, page_ready)
        };
        let window = match app.get_webview_window(WINDOW) {
            Some(window) => {
                if let Some(link) = link {
                    server::tell_page(&app, "pullio-link", &json!(link));
                } else if !page_ready && lock(&app).link.is_some() {
                    if let Some(address) = start_address(&app) {
                        let _ = window.navigate(address);
                    }
                }
                window
            }
            None => match make_window(&app) {
                Ok(window) => window,
                Err(error) => {
                    eprintln!("The window could not open: {error}");
                    return;
                }
            },
        };
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    });
}

fn make_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    lock(app).page_ready = false;
    // Until the server answers, the window shows a small page of its own.
    let page = start_address(app).map_or_else(|| WebviewUrl::App("index.html".into()), WebviewUrl::External);
    let (navigation, new_window) = (app.clone(), app.clone());
    WebviewWindowBuilder::new(app, WINDOW, page)
        .title("Pullio")
        .inner_size(1180.0, 800.0)
        .min_inner_size(360.0, 480.0)
        .prevent_overflow()
        .center()
        .theme(Some(Theme::Dark))
        .background_color(Color(3, 3, 3, 255))
        // The server keeps everything that has to last, because the address changes at every start.
        .incognito(true)
        .general_autofill_enabled(false)
        // The Paste button reads the clipboard, and files can be dropped on the page.
        .enable_clipboard_access()
        .disable_drag_drop_handler()
        .on_navigation(move |url| is_own_page(&navigation, url) || {
            open_in_browser(url);
            false
        })
        .on_new_window(move |url, _features| {
            if !is_own_page(&new_window, &url) {
                open_in_browser(&url);
            }
            NewWindowResponse::Deny
        })
        .on_download(save_download)
        .on_page_load(|window, page| {
            let app = window.app_handle();
            let ready = page.event() == PageLoadEvent::Finished && page.url().scheme() == "http" && page.url().host_str() == Some("127.0.0.1");
            lock(app).page_ready = ready;
        })
        .build()
}

/// The page to open first. It carries the key, and a waiting link if there is one.
fn start_address(app: &AppHandle) -> Option<Url> {
    let mut state = lock(app);
    let mut url = session_address(&state)?;
    if let Some(link) = state.link.take() {
        url.query_pairs_mut().append_pair("url", &link);
    }
    Some(url)
}

/// Opens a session for a window of Pullio.
fn session_address(state: &State) -> Option<Url> {
    let mut url = Url::parse(state.address.as_ref()?).ok()?;
    url.set_path("/desktop/start");
    url.query_pairs_mut().append_pair("key", &state.secret);
    Some(url)
}

/// Only Pullio itself may use the window.
fn is_own_page(app: &AppHandle, url: &Url) -> bool {
    let origin = url.origin().ascii_serialization();
    url.as_str() == "about:blank" || origin == "http://tauri.localhost" || lock(app).address.as_deref() == Some(origin.as_str())
}

fn open_in_browser(url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let url = url.to_string();
        thread::spawn(move || tauri_plugin_opener::open_url(url, None::<&str>));
    }
}

fn page_event(name: &str, detail: &Value) -> String {
    format!("window.dispatchEvent(new CustomEvent({}, {{ detail: {detail} }}))", json!(name))
}

fn close_window(app: &AppHandle) {
    let (keep_running, notice) = {
        let mut state = lock(app);
        state.turn += 1;
        (state.keep_running && state.to_server.is_some(), state.tray_notice)
    };
    if !keep_running {
        return ask_to_quit(app);
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
    if notice {
        lock(app).tray_notice = false;
        let _ = app
            .notification()
            .builder()
            .title("Pullio is still running")
            .body("Downloads continue. Open or quit Pullio with its icon next to the clock.")
            .show();
        server::send(app, &json!({ "type": "tray-notice-shown" }));
    }
    free_page_later(app);
}

/// Give the memory of a closed window back when nothing is running.
fn free_page_later(app: &AppHandle) {
    let (app, turn) = (app.clone(), lock(app).turn);
    thread::spawn(move || loop {
        thread::sleep(KEEP_PAGE);
        let running = {
            let state = lock(&app);
            if state.turn != turn || state.quitting {
                return;
            }
            state.running
        };
        if running == 0 {
            if let Some(window) = app.get_webview_window(WINDOW) {
                let _ = window.destroy();
            }
            return;
        }
    });
}

// ── Files ────────────────────────────────────────────────────────────────────

/// Files the page makes, such as ZIPs and subtitles, go to the same folder as downloads.
fn save_download(page: Webview, event: DownloadEvent<'_>) -> bool {
    let app = page.app_handle();
    match event {
        DownloadEvent::Requested { url, destination } => {
            if !is_own_page(app, &url) {
                return false;
            }
            let name = destination.file_name().map_or_else(|| PathBuf::from("download"), PathBuf::from);
            let folder = lock(app).folder.clone();
            if fs::create_dir_all(&folder).is_err() {
                server::tell_page(app, "pullio-saved", &json!({ "name": name.to_string_lossy(), "ok": false }));
                return false;
            }
            *destination = free_name(&folder, &name);
        }
        DownloadEvent::Finished { path, success, .. } => {
            let name = path.as_deref().and_then(Path::file_name).map_or_else(|| "The file".into(), |name| name.to_string_lossy());
            server::tell_page(app, "pullio-saved", &json!({ "name": name, "ok": success }));
        }
        _ => {}
    }
    true
}

/// `clip.zip`, or `clip (2).zip` when that is taken.
fn free_name(folder: &Path, name: &Path) -> PathBuf {
    let first = folder.join(name);
    if !first.exists() {
        return first;
    }
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let extension = name.extension().map(|extension| format!(".{}", extension.to_string_lossy())).unwrap_or_default();
    (2..10_000)
        .map(|copy| folder.join(format!("{stem} ({copy}){extension}")))
        .find(|path| !path.exists())
        .unwrap_or(first)
}

fn open_folder(app: &AppHandle) {
    let folder = lock(app).folder.clone();
    if folder.is_absolute() {
        thread::spawn(move || {
            let _ = fs::create_dir_all(&folder);
            tauri_plugin_opener::open_path(folder, None::<&str>)
        });
    }
}

// ── Starting and quitting ────────────────────────────────────────────────────

/// A media link from another program. Either way, a download needs a click.
enum Link {
    /// `pullio://open?url=https%3A%2F%2F…` looks it up in Pullio's own window.
    Open(String),
    /// `pullio://offer?url=…` shows it in the small window. The button in the browser uses this.
    Offer(String),
}

fn link_in(args: &[String]) -> Option<Link> {
    let link = Url::parse(args.iter().skip(1).find(|arg| arg.starts_with("pullio:"))?).ok()?;
    let media = link.query_pairs().find(|(name, _)| name == "url")?.1.into_owned();
    if !is_web_link(&media) {
        return None;
    }
    Some(if link.host_str() == Some("offer") { Link::Offer(media) } else { Link::Open(media) })
}

fn is_web_link(link: &str) -> bool {
    link.len() <= 4096 && Url::parse(link).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

fn make_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", "Open Pullio", true, None::<&str>)?,
            &MenuItem::with_id(app, "folder", "Open download folder", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit Pullio", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Pullio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => open_window(app, None),
            "folder" => open_folder(app),
            "quit" => ask_to_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                open_window(tray.app_handle(), None);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn ask_to_quit(app: &AppHandle) {
    let running = lock(app).running;
    if running == 0 {
        return quit(app);
    }
    let work = if running == 1 { "1 file is still in progress.".to_owned() } else { format!("{running} files are still in progress.") };
    let app = app.clone();
    app.dialog()
        .message(format!("{work} Downloads continue the next time you open Pullio. Conversions have to start again."))
        .title("Quit Pullio?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Keep running".into()))
        .show({
            let app = app.clone();
            move |yes| {
                if yes {
                    quit(&app);
                }
            }
        });
}

/// Let the server save its work, then install a waiting update, then end. The window goes at once.
fn quit(app: &AppHandle) {
    let update = {
        let mut state = lock(app);
        if state.quitting {
            return;
        }
        state.quitting = true;
        state.update_checked = false;
        state.update.is_some()
    };
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
    offer::set(app, false);
    server::send(app, &json!({ "type": "stop", "update": update }));
    let app = app.clone();
    thread::spawn(move || {
        let end = Instant::now() + Duration::from_secs(12);
        while lock(&app).to_server.is_some() && Instant::now() < end {
            thread::sleep(Duration::from_millis(50));
        }
        let update = {
            let mut state = lock(&app);
            if state.update_checked { state.update.take() } else { None }
        };
        if let Some(update) = update {
            server::install(&app, &update);
        }
        app.exit(0);
    });
}
