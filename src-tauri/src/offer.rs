//! The small window next to the clock, which offers to download one link.
//!
//! The server decides what it offers and when it goes away. `State::offering` says what should be
//! on the screen, and `update` makes it so. That way, quick changes cannot get out of order.

use crate::{is_own_page, lock, server, session_address, system, Shell};
use serde_json::json;
use std::{thread, time::Duration};
use tauri::{
    webview::{Color, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Theme, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const WINDOW: &str = "offer";
const WIDTH: f64 = 360.0;
const HEIGHT: f64 = 176.0;
/// Space to the edges of the screen.
const MARGIN: f64 = 16.0;

/// Offer the page that someone sent with the button in the browser.
pub fn request(app: &AppHandle, link: String) {
    {
        let mut state = lock(app);
        if state.address.is_none() {
            // The server is still starting. It gets the link as soon as it is ready.
            state.sent_page = Some(link);
            return;
        }
    }
    server::send(app, &json!({ "type": "offer", "link": link }));
}

/// Say whether there is something to offer, and open, refresh or close the window.
pub fn set(app: &AppHandle, offering: bool) {
    lock(app).offering = offering;
    let app = app.clone();
    // Making a window inside the event of another one can block Windows, so it gets its own thread.
    thread::spawn(move || {
        let shell = app.state::<Shell>();
        let _one = shell.opening.lock();
        let result = match (app.get_webview_window(WINDOW), address(&app)) {
            (Some(window), Some(page)) => window.navigate(page),
            (None, Some(page)) => open(&app, page),
            (Some(window), None) => close(&app, &window),
            (None, None) => Ok(()),
        };
        if let Err(error) = result {
            eprintln!("The offer could not be shown: {error}");
        }
    });
}

fn address(app: &AppHandle) -> Option<Url> {
    let state = lock(app);
    if !state.offering || state.quitting {
        return None;
    }
    let mut url = session_address(&state)?;
    url.query_pairs_mut().append_pair("offer", "1");
    Some(url)
}

fn open(app: &AppHandle, page: Url) -> tauri::Result<()> {
    let navigation = app.clone();
    WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(page))
        .title("Download with Pullio")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        // It must never take the keyboard from the program in front, so it is shown later, by `show`.
        .focused(false)
        .visible(false)
        .theme(Some(Theme::Dark))
        .background_color(Color(17, 17, 17, 255))
        .incognito(true)
        .general_autofill_enabled(false)
        .on_navigation(move |url| is_own_page(&navigation, url))
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished && page.url().path() == "/desktop/offer" {
                // Not here, in the middle of an event of the same window.
                thread::spawn(move || {
                    if let Err(error) = show(&window) {
                        eprintln!("The offer could not be shown: {error}");
                    }
                });
            }
        })
        .build()?;
    Ok(())
}

/// Bottom right on the screen with the mouse, above the taskbar.
fn show(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle();
    let mouse = app.cursor_position()?;
    let screen = match app.monitor_from_point(mouse.x, mouse.y)? {
        Some(screen) => Some(screen),
        None => app.primary_monitor()?,
    };
    if let Some(screen) = screen {
        let (area, scale) = (screen.work_area(), screen.scale_factor());
        let real = |length: f64| (length * scale).round() as i32;
        let place = PhysicalPosition::new(
            area.position.x + area.size.width as i32 - real(WIDTH + MARGIN),
            area.position.y + area.size.height as i32 - real(HEIGHT + MARGIN),
        );
        window.set_position(place)?;
        // Moving to a screen with another scale changes the size, and that moves the window again.
        window.set_size(PhysicalSize::new(real(WIDTH), real(HEIGHT)))?;
        window.set_position(place)?;
    }
    system::show_quietly(window.hwnd()?.0);
    Ok(())
}

fn close(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    window.destroy()?;
    // The next one can only be made when this one is really gone.
    for _ in 0..100 {
        if app.get_webview_window(WINDOW).is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}
