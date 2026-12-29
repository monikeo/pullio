//! The few Windows features that need more than Tauri.

use auto_launch::{AutoLaunch, WindowsEnableMode};
use std::{
    error::Error,
    ffi::c_void,
    fs, io,
    os::windows::io::AsRawHandle,
    path::Path,
    process::Child,
    ptr::{null, null_mut},
    slice,
    sync::OnceLock,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE},
};

/// Turns starting with Windows on or off, or only looks, and returns how it is now. It is only ever set
/// for the person who uses Pullio, never for everyone on the computer, also when it runs as administrator.
pub fn autostart(enable: Option<bool>) -> Result<bool, Box<dyn Error>> {
    let program = std::env::current_exe()?;
    let entry = AutoLaunch::new("Pullio", &program.to_string_lossy(), WindowsEnableMode::CurrentUser, &["--hidden"]);
    match enable {
        Some(true) => entry.enable()?,
        Some(false) => entry.disable()?,
        None => {}
    }
    Ok(entry.is_enabled()?)
}

/// Shows a window, while the program in front keeps the keyboard.
pub fn show_quietly(window: *mut c_void) {
    // SAFETY: Windows checks the handle itself. For a window that is gone, nothing happens.
    unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
}

/// 32 random bytes from Windows.
pub fn random() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes)
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The key that encrypts cookies. The file is protected by Windows for the signed-in account, so a
/// copy of it is useless on another computer or in another account.
pub fn data_key(file: &Path) -> io::Result<[u8; 32]> {
    if let Ok(sealed) = fs::read(file) {
        if let Some(key) = protect(&sealed, false).and_then(|key| key.try_into().ok()) {
            return Ok(key);
        }
        // Another account made it. Cookies saved with it cannot be read any more; a new key starts over.
    }
    let key = random()?;
    let sealed = protect(&key, true)
        .ok_or_else(|| io::Error::other("Windows could not protect the cookie key"))?;
    let temporary = file.with_extension("new");
    fs::write(&temporary, sealed)?;
    fs::rename(&temporary, file)?;
    Ok(key)
}

fn protect(data: &[u8], seal: bool) -> Option<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into().ok()?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: Windows only reads `input`, which lives until the call returns. On success it fills
    // `output` with memory of its own, which is copied once and then given back.
    unsafe {
        let done = if seal {
            CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        };
        if done == 0 || output.pbData.is_null() {
            return None;
        }
        let result = slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Some(result)
    }
}

/// Ties the server, and everything it starts, to this app. When the app ends in any way, even by a
/// crash, Windows also ends yt-dlp and FFmpeg.
pub fn end_with_app(child: &Child) -> io::Result<()> {
    // Kept open for as long as the app runs, because closing it is what ends the others.
    static JOB: OnceLock<usize> = OnceLock::new();
    // SAFETY: the job handle is checked before use and never closed; the child's handle belongs to
    // `child`, which outlives this call; the structure is plain data with its exact size.
    unsafe {
        let job = *JOB.get_or_init(|| {
            let job = CreateJobObjectW(null(), null());
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            job as usize
        });
        if job == 0 || AssignProcessToJobObject(job as _, child.as_raw_handle() as _) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}
