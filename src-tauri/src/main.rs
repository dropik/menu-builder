// No console window behind the app on Windows
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod mac;
mod model;
mod print;
mod store;
mod translate;
#[cfg(target_os = "macos")]
mod update;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::ipc::Response;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use model::*;
use store::{Problem, Res, Store, fail};

struct Watched { id: i64, taken: SystemTime, seen: SystemTime }
struct App {
    store: Mutex<Store>,
    dir: PathBuf,
    /// Templates that are open in Word
    editing: Mutex<HashMap<PathBuf, Watched>>,
}
impl App {
    fn store(&self) -> MutexGuard<'_, Store> { self.store.lock().unwrap_or_else(|e| e.into_inner()) }
    fn editing(&self) -> MutexGuard<'_, HashMap<PathBuf, Watched>> { self.editing.lock().unwrap_or_else(|e| e.into_inner()) }
    fn work_dir(&self) -> PathBuf { self.dir.join("open-in-word") }
}
type S<'a> = State<'a, App>;

fn write(path: &Path, data: &[u8]) -> Res<()> { fs::write(path, data).map_err(explain) }
fn explain(e: std::io::Error) -> Problem {
    // 32 and 33: Windows says another program is using the file
    if e.kind() == std::io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(32 | 33)) && cfg!(windows) {
        return Problem("Non è stato possibile scrivere il file. Se è aperto in Word, chiudilo e riprova.".into())
    }
    e.into()
}

/// Commands the window can call. `async` runs them off the main thread, so the window never freezes.
mod commands {
    use super::*;
    use tauri::command;

    #[command(async)] pub fn bootstrap(app: S) -> Res<Bootstrap> { app.store().bootstrap() }
    #[command(async)] pub fn history(app: S) -> Res<Vec<Menu>> { app.store().history() }
    #[command(async)] pub fn menus_on(app: S, date: String) -> Res<Vec<Menu>> { app.store().menus_on(&date) }
    #[command(async)] pub fn previous_menu(app: S, date: String, type_id: i64) -> Res<Option<Menu>> { app.store().previous_menu(&date, type_id) }
    #[command(async)] pub fn last_served(app: S, date: String) -> Res<BTreeMap<i64, String>> { app.store().last_served(&date) }
    #[command(async)] pub fn save_menu(app: S, menu: Menu) -> Res<Menu> { app.store().save_menu(menu) }
    #[command(async)] pub fn delete_menu(app: S, id: i64) -> Res<()> { app.store().delete_menu(id) }
    #[command(async)] pub fn save_dish(app: S, dish: DishInput) -> Res<Dish> { app.store().save_dish(dish) }
    #[command(async)] pub fn archive_dish(app: S, id: i64, archived: bool) -> Res<()> { app.store().archive_dish(id, archived) }
    #[command(async)] pub fn delete_dish(app: S, id: i64) -> Res<()> { app.store().delete_dish(id) }
    #[command(async)] pub fn save_course(app: S, id: Option<i64>, name: String) -> Res<()> { app.store().save_course(id, &name) }
    #[command(async)] pub fn delete_course(app: S, id: i64) -> Res<()> { app.store().delete_course(id) }
    #[command(async)] pub fn menu_type(app: S, id: i64) -> Res<MenuType> { app.store().menu_type(id) }
    #[command(async)] pub fn save_type(app: S, menu_type: MenuType) -> Res<MenuType> { app.store().save_type(menu_type) }
    #[command(async)] pub fn delete_type(app: S, id: i64) -> Res<()> { app.store().delete_type(id) }

    #[command(async)] pub fn template_data(app: S, id: i64) -> Res<Response> { Ok(Response::new(app.store().template_data(id)?)) }
    #[command(async)] pub fn add_template(app: S, name: String, data: Vec<u8>) -> Res<i64> { app.store().add_template(&name, &data) }
    #[command(async)] pub fn replace_template(app: S, id: i64, data: Vec<u8>) -> Res<()> { app.store().replace_template(id, &data) }
    #[command(async)] pub fn rename_template(app: S, id: i64, name: String) -> Res<()> { app.store().rename_template(id, &name) }
    #[command(async)] pub fn delete_template(app: S, id: i64) -> Res<()> { app.store().delete_template(id) }

    #[command(async)] pub fn setting(app: S, key: String) -> Res<Option<String>> { app.store().setting(&key) }
    #[command(async)] pub fn set_setting(app: S, key: String, value: String) -> Res<()> { app.store().set_setting(&key, &value) }
    #[command(async)] pub fn data_folder(app: S) -> String { app.dir.display().to_string() }
    #[command(async)] pub fn backup(app: S, path: PathBuf) -> Res<()> { app.store().backup_to(&path) }
    #[command(async)] pub fn restore(app: S, path: PathBuf) -> Res<PathBuf> { app.editing().clear(); app.store().restore_from(&path) }

    #[command(async)] pub fn has_deepl_key(app: S) -> bool { translate::has_key(&app.dir) }
    #[command] pub async fn set_deepl_key(app: S<'_>, key: String) -> Res<translate::Usage> { translate::set_key(&app.dir, &key).await }
    #[command(async)] pub fn forget_deepl_key(app: S) -> Res<()> { translate::forget_key(&app.dir) }
    #[command] pub async fn deepl_usage(app: S<'_>) -> Res<translate::Usage> { translate::usage(&app.dir).await }
    #[command] pub async fn translate(app: S<'_>, text: String, course: String, to: Vec<String>) -> Res<Vec<String>> { crate::translate::translate(&app.dir, &text, &course, &to).await }

    // Files chosen by the user in a system dialog
    #[command(async)] pub fn read_file(path: PathBuf) -> Res<Response> { Ok(Response::new(fs::read(path)?)) }
    #[command(async)] pub fn save_file(path: PathBuf, data: Vec<u8>) -> Res<()> { write(&path, &data) }

    /// Writes a menu to open in Word. An earlier copy is never overwritten: it may hold changes made by hand.
    #[command(async)] pub fn write_menu_copy(app: S, name: String, data: Vec<u8>) -> Res<PathBuf> {
        let dir = app.work_dir();
        fs::create_dir_all(&dir)?;
        let path = (1..).map(|n| dir.join(if n == 1 { format!("{name}.docx") } else { format!("{name} ({n}).docx") })).find(|p| !p.exists()).unwrap();
        write(&path, &data)?;
        Ok(path)
    }
    /// Writes a template to edit in Word and reports every later save with a `template-changed` event.
    #[command(async)] pub fn write_template_copy(app: S, id: i64, name: String) -> Res<PathBuf> {
        let dir = app.work_dir();
        fs::create_dir_all(&dir)?;
        let (path, data) = (dir.join(format!("Modello {id} - {name}.docx")), app.store().template_data(id)?);
        let mut editing = app.editing();
        // While the file is still open in Word, just bring it back instead of overwriting it
        if fs::write(&path, data).is_err() && !editing.contains_key(&path) { fail!("Questo modello è ancora aperto in Word. Chiudilo e riprova.") }
        let now = fs::metadata(&path)?.modified()?;
        editing.entry(path.clone()).and_modify(|w| (w.taken, w.seen) = (now, now)).or_insert(Watched { id, taken: now, seen: now });
        Ok(path)
    }
    /// Opens one of the files written above with the program for Word documents.
    #[command(async)] pub fn open_file(handle: AppHandle, app: S, path: PathBuf) -> Res<()> {
        if path.parent() != Some(&app.work_dir()) || path.extension().is_none_or(|e| e != "docx") { fail!("Operazione non consentita.") }
        handle.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| Problem(format!("Nessun programma ha potuto aprire il file Word. Word (o un altro programma simile) è installato? {e}")))
    }

    #[command(async)] pub fn printers(window: WebviewWindow) -> Res<Vec<print::Printer>> { print::printers(&window) }
    #[command(async)] pub fn print_page(window: WebviewWindow, page: print::Page, printer: Option<String>, copies: i32) -> Res<()> {
        let copies = copies.clamp(1, 99);
        match printer { Some(p) => print::to_printer(&window, page, &p, copies), None => print::to_dialog(&window, page, copies) }
    }
    #[command(async)] pub fn print_pdf(window: WebviewWindow, page: print::Page, path: PathBuf) -> Res<()> {
        // Written elsewhere first, so a failure never damages an existing file
        let temp = std::env::temp_dir().join(format!("menu-builder-{}.pdf", std::process::id()));
        let result = print::to_pdf(&window, page, &temp).and_then(|()| fs::copy(&temp, &path).map(|_| ()).map_err(explain));
        let _ = fs::remove_file(&temp);
        result
    }

    /// The save window of macOS; on Windows the dialog plugin opens it.
    #[command(async)] pub fn choose_file(window: WebviewWindow, folder: Option<String>, name: String, extension: String) -> Res<Option<String>> {
        #[cfg(target_os = "macos")]
        { mac::choose_file(&window, folder, name, extension).map_err(Problem) }
        #[cfg(not(target_os = "macos"))]
        { let _ = (window, folder, name, extension); fail!("Operazione non consentita.") }
    }

    // Only the Mac version is released, so only that one updates itself
    #[command] pub async fn check_update(handle: AppHandle) -> Res<Option<String>> {
        #[cfg(target_os = "macos")]
        { update::check(&handle).await }
        #[cfg(not(target_os = "macos"))]
        { let _ = handle; Ok(None) }
    }
    #[command] pub async fn install_update(handle: AppHandle) -> Res<()> {
        #[cfg(target_os = "macos")]
        { update::install(&handle).await }
        #[cfg(not(target_os = "macos"))]
        { let _ = handle; fail!("Operazione non consentita.") }
    }

    #[derive(Serialize)]
    pub struct Job { date: String, path: PathBuf, sheet: Option<PathBuf> }
    /// `--pdf 2026-12-26 menu.pdf`: export that day's menu and quit. On macOS, the tests add a file that is "printed" to.
    #[command(async)] pub fn startup_job() -> Option<Job> {
        let mut args = std::env::args().skip_while(|a| a != "--pdf").skip(1);
        Some(Job { date: args.next()?, path: std::path::absolute(args.next()?).ok()?, sheet: args.next().and_then(|a| std::path::absolute(a).ok()) })
    }
    #[command(async)] pub fn finish_job(handle: AppHandle, error: Option<String>) {
        if let Some(e) = &error { eprintln!("{e}") }
        handle.exit(i32::from(error.is_some()));
    }
}

#[derive(Serialize, Clone)]
struct TemplateChanged { id: i64, data: Vec<u8> }

/// Polling survives the way Word saves: it writes a new file, then swaps it in.
fn watch_templates(handle: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_millis(500));
        let app = handle.state::<App>();
        for (path, w) in app.editing().iter_mut() {
            let Ok(now) = fs::metadata(path).and_then(|m| m.modified()) else { continue };
            // Taken once it has stopped changing; if it is still locked, the next round tries again
            if now != w.taken && now == w.seen && let Ok(data) = fs::read(path) {
                w.taken = now;
                let _ = handle.emit("template-changed", TemplateChanged { id: w.id, data });
            }
            w.seen = now;
        }
    }
}

fn open_window(handle: &AppHandle, _dir: Option<&Path>) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(handle, "main", WebviewUrl::default())
        .title("Menu Builder").inner_size(1360.0, 900.0).min_inner_size(980.0, 640.0).center().visible(false)
        .disable_drag_drop_handler()
        // The window only ever shows the app itself
        .on_navigation(|url| url.host_str().is_some_and(|h| h == "tauri.localhost" || h == "localhost") || matches!(url.scheme(), "tauri" | "about" | "blob" | "data"))
        .on_page_load(|w, e| if e.event() == PageLoadEvent::Finished { let _ = w.show(); });
    // Not on macOS: WebKit only has a setting for this since 10.14, and asking for it ends the app. The window stays hidden until the page is there anyway.
    #[cfg(not(target_os = "macos"))]
    let window = window.background_color(tauri::window::Color(0xec, 0xea, 0xe6, 0xff));
    // The first switches are the defaults of the web view library; the last one puts the calendar and text menus in Italian
    #[cfg(windows)]
    let window = window.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --lang=it");
    #[cfg(windows)]
    let window = if let Some(dir) = _dir { window.data_directory(dir.join("webview")) } else { window };
    let window = window.build()?;
    // Without this, F5 would reload the page and lose an unsaved menu
    #[cfg(all(windows, not(debug_assertions)))]
    window.with_webview(|view| {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows::core::Interface;
        let _ = unsafe { view.controller().CoreWebView2().and_then(|w| w.Settings()).and_then(|s| s.cast::<ICoreWebView2Settings3>()).and_then(|s| s.SetAreBrowserAcceleratorKeysEnabled(false)) };
    })?;
    let _ = window;
    Ok(())
}

#[cfg(target_os = "macos")]
fn mac_menu(handle: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    // Quit closes the window, so that unsaved changes are asked about
    let quit = MenuItemBuilder::with_id("quit", "Esci da Menu Builder").accelerator("Cmd+Q").build(handle)?;
    let app = SubmenuBuilder::new(handle, "Menu Builder").about_with_text("Informazioni su Menu Builder", None).separator().hide_with_text("Nascondi Menu Builder").hide_others_with_text("Nascondi altre").show_all_with_text("Mostra tutte").separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(handle, "Modifica").undo_with_text("Annulla").redo_with_text("Ripeti").separator().cut_with_text("Taglia").copy_with_text("Copia").paste_with_text("Incolla").select_all_with_text("Seleziona tutto").build()?;
    let window = SubmenuBuilder::new(handle, "Finestra").minimize_with_text("Contrai").maximize_with_text("Ridimensiona").fullscreen_with_text("Schermo intero").build()?;
    MenuBuilder::new(handle).items(&[&app, &edit, &window]).build()
}

fn main() {
    // A separate data folder, for tests
    let own_dir = std::env::var_os("MENU_BUILDER_DATA").map(PathBuf::from);
    let mut builder = tauri::Builder::default();
    if own_dir.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|handle, _, _| {
            if let Some(w) = handle.get_webview_window("main") { let _ = w.unminimize(); let _ = w.set_focus(); }
        }));
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build()).menu(mac_menu).on_menu_event(|handle, e| if e.id() == "quit" && let Some(w) = handle.get_webview_window("main") { let _ = w.close(); });
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap, commands::history, commands::menus_on, commands::previous_menu, commands::last_served, commands::save_menu, commands::delete_menu,
            commands::save_dish, commands::archive_dish, commands::delete_dish, commands::save_course, commands::delete_course,
            commands::menu_type, commands::save_type, commands::delete_type,
            commands::template_data, commands::add_template, commands::replace_template, commands::rename_template, commands::delete_template,
            commands::setting, commands::set_setting, commands::data_folder, commands::backup, commands::restore, commands::read_file, commands::save_file,
            commands::has_deepl_key, commands::set_deepl_key, commands::forget_deepl_key, commands::deepl_usage, commands::translate,
            commands::write_menu_copy, commands::write_template_copy, commands::open_file,
            commands::choose_file, commands::printers, commands::print_page, commands::print_pdf, commands::check_update, commands::install_update, commands::startup_job, commands::finish_job
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let dir = match &own_dir { Some(d) => d.clone(), None => app.path().data_dir()?.join("Menu Builder") };
            match Store::open(&dir.join("menu-builder.db")) {
                // `--check-update`: says on the command line whether there is a newer version, and quits
                #[cfg(target_os = "macos")]
                Ok(_) if std::env::args().any(|a| a == "--check-update") => {
                    tauri::async_runtime::spawn(async move {
                        let found = update::check(&handle).await;
                        match &found { Ok(Some(v)) => println!("newer version: {v}"), Ok(None) => println!("up to date"), Err(e) => println!("{}", e.0) }
                        handle.exit(i32::from(found.is_err()));
                    });
                }
                Ok(store) => {
                    #[cfg(target_os = "macos")]
                    update::tidy(&dir);
                    app.manage(App { store: Mutex::new(store), dir, editing: Mutex::default() });
                    open_window(&handle, own_dir.as_deref())?;
                    std::thread::spawn(move || watch_templates(handle));
                }
                Err(e) => app.dialog().message(format!("{}\n\n{}", e.0, dir.display())).title("Menu Builder non riesce ad aprire i dati").kind(MessageDialogKind::Error).show(move |_| handle.exit(1)),
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Menu Builder could not start");
}
