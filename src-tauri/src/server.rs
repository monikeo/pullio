//! Starts Pullio's own server and talks to it. It is the same server the web version uses.
//!
//! Messages are lines of JSON over the server's input and output, which no other program can reach.
//! The page in the window has no access to Windows at all: it asks the server, and the server can
//! only send the few requests in `receive`.

use crate::{clipboard, is_web_link, lock, offer, open_folder, open_window, page_event, quit, start_address, system, Shell, WINDOW};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The server is started again when it stops by itself, but not forever.
const STARTS: usize = 3;
const WITHIN: Duration = Duration::from_secs(10 * 60);

/// A new version that the server has downloaded and whose signature it has checked.
pub struct Update {
    installer: PathBuf,
    restart: bool,
    hidden: bool,
}

/// Runs the installer without questions. It starts Pullio again when `restart` says so.
pub fn install(app: &AppHandle, update: &Update) {
    let mut installer = Command::new(&update.installer);
    installer.arg("/UPDATE").arg(if update.restart && !update.hidden { "/P" } else { "/S" });
    if update.restart {
        installer.arg("/R");
    }
    if update.hidden {
        installer.args(["/ARGS", "--hidden"]);
    }
    // Not the program folder, which the installer has to replace.
    if let Ok(data) = app.path().app_local_data_dir() {
        installer.current_dir(plain(data));
    }
    if let Err(error) = installer.spawn() {
        eprintln!("The update could not start: {error}");
    }
}

pub fn start(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let core = plain(app.path().resource_dir()?).join("core");
    let data = plain(app.path().app_local_data_dir()?);
    let tools = core.join("bin");
    let downloads = app.path().download_dir().or_else(|_| app.path().home_dir())?;
    fs::create_dir_all(&data)?;

    let secret = system::hex(&system::random()?);
    let key = system::data_key(&data.join("window.key"))?;
    let settings = json!({ "secret": secret, "key": system::hex(&key), "downloads": plain(downloads).to_string_lossy() });
    let mut child = Command::new(tools.join("pullio-core.exe"))
        .arg("dist/server.cjs")
        .current_dir(&core)
        .env("NODE_ENV", "production")
        .env("PULLIO_DESKTOP", settings.to_string())
        .env("PULLIO_STORAGE_DIR", &data)
        .env("PULLIO_YT_DLP", tools.join("yt-dlp.exe"))
        .env("FFMPEG_BIN", tools.join("ffmpeg.exe"))
        // Settings that other programs may have left for their own copy of Node.
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log(&data)?)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()?;
    // Not fatal: the server also stops when its input closes.
    let _ = system::end_with_app(&child);

    {
        let mut state = lock(app);
        state.secret = secret;
        state.address = None;
        state.to_server = child.stdin.take();
        state.starts.push(Instant::now());
    }
    let output = child.stdout.take().ok_or("the server has no output")?;
    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(message) = serde_json::from_str(&line) {
                receive(&app, message);
            }
        }
        let _ = child.wait();
        stopped(&app);
    });
    Ok(())
}

/// Send one message. Nothing happens when the server is not running.
pub fn send(app: &AppHandle, message: &Value) {
    if let Some(server) = lock(app).to_server.as_mut() {
        let _ = writeln!(server, "{message}").and_then(|()| server.flush());
    }
}

fn reply(app: &AppHandle, id: &Value, answer: Result<Value, String>) {
    let message = match answer {
        Ok(value) => json!({ "type": "reply", "id": id, "value": value }),
        Err(error) => json!({ "type": "reply", "id": id, "error": error }),
    };
    send(app, &message);
}

fn receive(app: &AppHandle, message: Value) {
    let text = |name: &str| message[name].as_str().unwrap_or_default().to_owned();
    let number = |name: &str| message[name].as_u64().unwrap_or_default();
    match message["type"].as_str().unwrap_or_default() {
        "ready" => {
            remember_settings(app, &message);
            // Nobody opens a window between the new address and the move to it.
            let shell = app.state::<Shell>();
            let _one = shell.opening.lock();
            let sent_page = {
                let mut state = lock(app);
                state.address = Some(format!("http://127.0.0.1:{}", number("port")));
                state.sent_page.take()
            };
            if let Some(link) = sent_page {
                offer::request(app, link);
            }
            if let Some(window) = app.get_webview_window(WINDOW) {
                if let Some(address) = start_address(app) {
                    let _ = window.navigate(address);
                }
            }
        }
        "settings" => remember_settings(app, &message),
        "offer" => offer::set(app, true),
        "offer-close" => offer::set(app, false),
        "open" => {
            let link = text("link");
            open_window(app, is_web_link(&link).then_some(link));
        }
        "transfers" => tell_page(app, "pullio-transfers", &Value::Null),
        "open-bookmark" => {
            if let Ok(folder) = app.path().resource_dir() {
                let page = plain(folder).join("core").join("bookmark.html");
                thread::spawn(move || tauri_plugin_opener::open_path(page, None::<&str>));
            }
        }
        "update" => {
            let now = message["now"].as_bool().unwrap_or_default();
            let installer = PathBuf::from(text("path"));
            // Only from Pullio's own folder. Without a path, a waiting update is dropped.
            let folder = app.path().app_local_data_dir().map(|data| plain(data).join("pullio-data").join("updates"));
            let known = folder.is_ok_and(|folder| installer.parent() == Some(folder.as_path()));
            lock(app).update = known.then(|| Update {
                installer,
                restart: now,
                hidden: message["hidden"].as_bool().unwrap_or_default(),
            });
            if known && now {
                quit(app);
            }
        }
        "update-checked" => lock(app).update_checked = true,
        "activity" => {
            let (downloads, conversions) = (number("downloads"), number("conversions"));
            {
                let mut state = lock(app);
                state.running = downloads + conversions;
            }
            if let Some(tray) = app.tray_by_id("main") {
                let tooltip = match downloads + conversions {
                    0 => "Pullio".to_owned(),
                    count => format!("Pullio · {count} running"),
                };
                let _ = tray.set_tooltip(Some(tooltip));
            }
        }
        "show-file" => {
            let path = text("path");
            thread::spawn(move || tauri_plugin_opener::reveal_item_in_dir(path));
        }
        "open-folder" => open_folder(app),
        "notify" => {
            let _ = app.notification().builder().title(text("title")).body(text("body")).show();
        }
        "autostart" => {
            let answer = system::autostart(message["enabled"].as_bool());
            reply(app, &message["id"], answer.map(Value::from).map_err(|error| error.to_string()));
        }
        "choose-folder" => {
            let mut dialog = app
                .dialog()
                .file()
                .set_title("Choose where finished files go")
                .set_directory(text("folder"));
            if let Some(window) = app.get_webview_window(WINDOW) {
                dialog = dialog.set_parent(&window);
            }
            let (app, id) = (app.clone(), message["id"].clone());
            dialog.pick_folder(move |folder| {
                let folder = folder.and_then(|folder| folder.into_path().ok());
                reply(&app, &id, Ok(json!(folder.map(|folder| folder.to_string_lossy().into_owned()))));
            });
        }
        _ => {}
    }
}

fn remember_settings(app: &AppHandle, message: &Value) {
    let smart_copy = message["smartCopy"].as_bool().unwrap_or_default();
    let watching = {
        let mut state = lock(app);
        state.folder = PathBuf::from(message["folder"].as_str().unwrap_or_default());
        state.keep_running = message["keepRunning"].as_bool().unwrap_or(true);
        state.tray_notice = message["trayNotice"].as_bool().unwrap_or_default();
        if !smart_copy {
            state.watcher = None;
        }
        state.watcher.is_some()
    };
    if smart_copy && !watching {
        let reporter = app.clone();
        let watcher = clipboard::watch(move |text| send(&reporter, &json!({ "type": "copied", "text": text })));
        lock(app).watcher = watcher;
    }
}

/// The server ended. That is expected when quitting. Otherwise it gets another chance.
fn stopped(app: &AppHandle) {
    let again = {
        let mut state = lock(app);
        state.to_server = None;
        state.address = None;
        state.running = 0;
        if state.quitting {
            return;
        }
        state.starts.retain(|start| start.elapsed() < WITHIN);
        state.starts.len() < STARTS
    };
    // Its buttons would not work any more.
    offer::set(app, false);
    if again {
        thread::sleep(Duration::from_millis(500));
        if start(app).is_ok() {
            return;
        }
    }
    fail(app);
}

/// Pullio cannot work without its server, so say so and end. Not for the main thread.
pub fn fail(app: &AppHandle) {
    let log = app.path().app_local_data_dir().map(|data| data.join("pullio.log"));
    let details = log.map(|log| format!("\n\nDetails: {}", plain(log).display())).unwrap_or_default();
    app.dialog()
        .message(format!("Pullio could not start its download engine. Open Pullio again. If this happens again, install it again; your files and settings stay.{details}"))
        .title("Pullio")
        .kind(MessageDialogKind::Error)
        .blocking_show();
    lock(app).quitting = true;
    app.exit(1);
}

/// Tell the page about something. It only listens for the events it knows.
pub fn tell_page(app: &AppHandle, name: &str, detail: &Value) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.eval(page_event(name, detail));
    }
}

/// The server's log. Starts over when it gets large; the previous one is kept once.
fn log(data: &Path) -> std::io::Result<File> {
    let file = data.join("pullio.log");
    if fs::metadata(&file).is_ok_and(|log| log.len() > 1024 * 1024) {
        let _ = fs::rename(&file, data.join("pullio.old.log"));
    }
    OpenOptions::new().create(true).append(true).open(file)
}

/// Windows can return paths in a long form (`\\?\C:\…`) that other programs do not accept.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(short) if !short.starts_with("UNC") => PathBuf::from(short),
        _ => path,
    }
}
