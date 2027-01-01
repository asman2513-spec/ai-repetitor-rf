use super::{Ordering, KIOSK_ACTIVE};
use std::error::Error;
use std::io;
use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{SC_MINIMIZE, WM_NCDESTROY, WM_SYSCOMMAND};

const SUBCLASS_ID: usize = 1;

pub fn install(window: &WebviewWindow) -> Result<(), Box<dyn Error>> {
    let hwnd = window.hwnd()?.0;
    // Tauri calls setup on the GUI thread that owns this HWND.
    if unsafe { SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, 0) } == 0 {
        return Err(io::Error::other("Не удалось подключить защиту окна киоска.").into());
    }
    Ok(())
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _data: usize,
) -> LRESULT {
    if message == WM_SYSCOMMAND
        && wparam & 0xfff0 == SC_MINIMIZE as usize
        && KIOSK_ACTIVE.load(Ordering::Acquire)
    {
        return 0;
    }
    if message == WM_NCDESTROY {
        unsafe { RemoveWindowSubclass(hwnd, Some(window_proc), id) };
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
