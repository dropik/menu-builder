//! Printing and PDF, using the system's own web view. The window has already laid out the page (src/renderer/src/print.ts).
//! On Windows its style sheet shows nothing but that page while printing; for macOS see mac.rs.
use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::store::{Problem, Res};

/// Page size in microns. On macOS the page itself comes along, because there another web view prints it.
#[derive(Deserialize)]
#[cfg_attr(windows, allow(dead_code))]
pub struct Page { pub width: f64, pub height: f64, #[serde(default)] pub title: String, #[serde(default)] pub xhtml: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Printer { pub name: String, pub display_name: String }

pub use system::{printers, to_dialog, to_pdf, to_printer};

#[cfg(windows)]
mod system {
    use super::*;
    use std::sync::mpsc::{Sender, channel};
    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{PrintCompletedHandler, PrintToPdfCompletedHandler};
    use windows::Win32::Graphics::Printing::*;
    use windows::core::{HSTRING, Interface, PWSTR};

    const OLD: &str = "Microsoft Edge WebView2 su questo computer è troppo vecchio per stampare. Installa gli aggiornamenti di Windows e riprova.";

    /// Runs `start` on the main thread and waits, on this one, until it reports back.
    fn wait(window: &WebviewWindow, start: impl FnOnce(PlatformWebview, Sender<Res<()>>) -> Res<()> + Send + 'static) -> Res<()> {
        let (tx, rx) = channel();
        window.with_webview(move |view| { let back = tx.clone(); if let Err(e) = start(view, tx) { let _ = back.send(Err(e)); } })?;
        rx.recv().unwrap_or_else(|_| Err(Problem("La stampa è stata interrotta.".into())))
    }

    fn settings(view: &PlatformWebview, page: Page) -> Res<ICoreWebView2PrintSettings> {
        const INCH: f64 = 25400.0;
        unsafe {
            let s = view.environment().cast::<ICoreWebView2Environment6>().map_err(|_| Problem(OLD.into()))?.CreatePrintSettings()?;
            s.SetPageWidth(page.width / INCH)?; s.SetPageHeight(page.height / INCH)?;
            s.SetMarginTop(0.0)?; s.SetMarginBottom(0.0)?; s.SetMarginLeft(0.0)?; s.SetMarginRight(0.0)?;
            s.SetShouldPrintBackgrounds(true)?; s.SetShouldPrintHeaderAndFooter(false)?;
            Ok(s)
        }
    }

    pub fn to_pdf(window: &WebviewWindow, page: Page, file: &Path) -> Res<()> {
        let file = HSTRING::from(file);
        wait(window, move |view, done| unsafe {
            let web = view.controller().CoreWebView2()?.cast::<ICoreWebView2_7>().map_err(|_| Problem(OLD.into()))?;
            web.PrintToPdf(&file, &settings(&view, page)?, &PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                let _ = done.send(match result { Err(e) => Err(e.into()), Ok(()) if !ok => Err(Problem("Non è stato possibile creare il PDF.".into())), _ => Ok(()) });
                Ok(())
            })))?;
            Ok(())
        })
    }

    pub fn to_printer(window: &WebviewWindow, page: Page, printer: &str, copies: i32) -> Res<()> {
        let name = printer.to_owned();
        wait(window, move |view, done| unsafe {
            let web = view.controller().CoreWebView2()?.cast::<ICoreWebView2_16>().map_err(|_| Problem(OLD.into()))?;
            let s = settings(&view, page)?;
            let more = s.cast::<ICoreWebView2PrintSettings2>().map_err(|_| Problem(OLD.into()))?;
            more.SetPrinterName(&HSTRING::from(&name))?; more.SetCopies(copies)?;
            // The page size of the template; a printer that lacks it falls back to its own paper
            more.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM)?;
            web.Print(&s, &PrintCompletedHandler::create(Box::new(move |result, status| {
                let _ = done.send(match (result, status) {
                    (Ok(()), COREWEBVIEW2_PRINT_STATUS_SUCCEEDED) => Ok(()),
                    (Ok(()), COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE) => Err(Problem(format!("La stampante “{name}” non è disponibile."))),
                    (Err(e), _) => Err(Problem(format!("Stampa non riuscita: {}", e.message()))),
                    _ => Err(Problem("Stampa non riuscita: la stampante non ha accettato il documento.".into())),
                });
                Ok(())
            })))?;
            Ok(())
        })
    }

    /// Opens the Windows print dialog. The page learns from its `afterprint` event when it is closed.
    pub fn to_dialog(window: &WebviewWindow, _page: Page, _copies: i32) -> Res<()> {
        wait(window, |view, done| unsafe {
            view.controller().CoreWebView2()?.cast::<ICoreWebView2_16>().map_err(|_| Problem(OLD.into()))?.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)?;
            let _ = done.send(Ok(()));
            Ok(())
        })
    }

    /// Installed printers, the default one first.
    pub fn printers(_: &WebviewWindow) -> Res<Vec<Printer>> {
        unsafe {
            let (flags, mut need, mut count) = (PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS, 0, 0);
            let _ = EnumPrintersW(flags, None, 4, None, &mut need, &mut count);
            // u64 keeps the records aligned
            let mut buffer = vec![0u64; need as usize / 8 + 1];
            if need > 0 { EnumPrintersW(flags, None, 4, Some(std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast(), buffer.len() * 8)), &mut need, &mut count)?; }
            let mut names: Vec<String> = std::slice::from_raw_parts(buffer.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize).iter().filter_map(|p| p.pPrinterName.to_string().ok()).collect();
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            if GetDefaultPrinterW(Some(PWSTR(name.as_mut_ptr())), &mut len).as_bool() {
                let default = String::from_utf16_lossy(&name[..(len as usize).saturating_sub(1)]);
                names.sort_by_key(|n| *n != default);
            }
            Ok(names.into_iter().map(|n| Printer { display_name: n.clone(), name: n }).collect())
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use crate::mac::{self, To};
    use objc2_app_kit::{NSPrintInfo, NSPrinter};

    pub fn to_pdf(window: &WebviewWindow, page: Page, file: &Path) -> Res<()> { mac::make_pdf(window, page, file).map_err(|e| Problem(format!("Non è stato possibile creare il PDF: {e}"))) }

    fn print(window: &WebviewWindow, page: Page, to: To, copies: i32) -> Res<bool> {
        let (title, file) = (page.title.clone(), std::env::temp_dir().join(format!("menu-builder-stampa-{}.pdf", std::process::id())));
        let made = to_pdf(window, page, &file).and_then(|()| Ok(std::fs::read(&file)?));
        let _ = std::fs::remove_file(&file);
        mac::print(window, made?, title, to, copies).map_err(Problem)
    }
    pub fn to_printer(window: &WebviewWindow, page: Page, printer: &str, copies: i32) -> Res<()> {
        let to = match printer.strip_prefix("file:") { Some(f) if std::env::var_os("MENU_BUILDER_DATA").is_some() => To::File(f.into()), _ => To::Printer(printer.into()) };
        if print(window, page, to, copies)? { Ok(()) } else { Err(Problem("Stampa non riuscita: la stampante non ha accettato il documento.".into())) }
    }
    /// Returns when the dialog has been closed, whether or not the user printed.
    pub fn to_dialog(window: &WebviewWindow, page: Page, copies: i32) -> Res<()> { print(window, page, To::Dialog, copies).map(|_| ()) }

    /// Installed printers, the default one first.
    pub fn printers(window: &WebviewWindow) -> Res<Vec<Printer>> {
        let names = mac::on_main(window, |_| {
            let mut names: Vec<String> = NSPrinter::printerNames().iter().map(|n| n.to_string()).collect();
            if let Some(d) = NSPrintInfo::defaultPrinter() { let d = d.name().to_string(); names.sort_by_key(|n| *n != d) }
            Ok(names)
        }).map_err(Problem)?;
        Ok(names.into_iter().map(|n| Printer { display_name: n.clone(), name: n }).collect())
    }
}
