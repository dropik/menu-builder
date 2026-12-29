//! Updates from the releases on GitHub. Nothing is installed without the user asking for it.
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use reqwest::Certificate;

use crate::App;
use crate::store::{Problem, Res, fail};

async fn find(handle: &AppHandle) -> Result<Option<Update>, Error> {
    let mut certificates: Vec<Certificate> = webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().filter_map(|c| Certificate::from_der(c).ok()).collect();
    let mut updater = handle.updater_builder().timeout(Duration::from_secs(30));
    // The tests offer an update of their own. It still has to be signed with the key of the releases
    if let (Ok(url), Ok(file)) = (std::env::var("MENU_BUILDER_UPDATES"), std::env::var("MENU_BUILDER_UPDATES_CA")) {
        updater = updater.endpoints(vec![url.parse()?])?;
        certificates.extend(Certificate::from_pem(&std::fs::read(file)?).ok());
    }
    // With certificates of its own, the updater does not ask macOS about them: it would do so in a way that 10.13 lacks
    updater.configure_client(move |c| c.tls_certs_only(certificates.clone()).connect_timeout(Duration::from_secs(20))).build()?.check().await
}

/// The version that could be installed.
pub async fn check(handle: &AppHandle) -> Res<Option<String>> {
    match find(handle).await {
        Ok(update) => Ok(update.map(|u| u.version)),
        Err(e) => { eprintln!("update check: {e:?}"); fail!("Non è stato possibile cercare aggiornamenti. Controlla la connessione a internet e riprova.") }
    }
}

/// Installs the new version and starts it. Data and program are kept as they were before.
pub async fn install(handle: &AppHandle) -> Res<()> {
    let program = std::env::current_exe()?;
    let Some(bundle) = program.ancestors().nth(3).filter(|b| b.extension().is_some_and(|e| e == "app")) else { fail!("Questa copia di Menu Builder non può aggiornarsi da sola.") };
    // macOS runs an app that was opened where it was downloaded from a hidden, read-only copy
    if bundle.to_string_lossy().contains("/AppTranslocation/") { fail!("Chiudi Menu Builder, spostalo nella cartella Applicazioni, aprilo da lì e riprova.") }
    let problem = |e: Error| { eprintln!("update: {e:?}"); Problem("L’aggiornamento non è riuscito. Menu Builder è rimasto alla versione attuale. Riprova più tardi.".into()) };
    let Some(mut update) = find(handle).await.map_err(problem)? else { fail!("Hai già la versione più recente.") };
    update.timeout = Some(Duration::from_secs(600));
    let package = update.download(|_, _| {}, || {}).await.map_err(problem)?;
    {
        let app = handle.state::<App>();
        app.store().safety_copy("before-update")?;
        keep(bundle, &update.current_version, &app.dir)?;
    }
    update.install(package).map_err(problem)?;
    handle.restart()
}

const KEPT: &str = " (versione precedente).zip";
fn kept(version: &str) -> String { format!("Menu Builder {version}{KEPT}") }
fn is_kept(name: &str) -> bool { name.starts_with("Menu Builder ") && name.ends_with(KEPT) }

/// Zips the installed app into the data folder, so that it can be put back by hand. Only the latest one is kept.
fn keep(bundle: &Path, version: &str, data: &Path) -> Res<()> {
    let name = kept(version);
    let to = data.join(&name);
    if !Command::new("/usr/bin/ditto").args(["-c", "-k", "--keepParent"]).arg(bundle).arg(&to).status()?.success() {
        let _ = std::fs::remove_file(&to);
        fail!("Non è stato possibile conservare la versione attuale, quindi l’aggiornamento non è stato installato.")
    }
    for old in std::fs::read_dir(data)?.flatten() {
        let n = old.file_name().to_string_lossy().into_owned();
        if is_kept(&n) && n != name { let _ = std::fs::remove_file(old.path()); }
    }
    Ok(())
}

/// 1.4.0 and 1.4.1 put the previous version next to the app, usually into Applications. The latest one moves to the data folder.
/// Asks for these files only: to look through the folder, newer versions of macOS may want a permission.
pub fn tidy(data: &Path) {
    if let Ok(program) = std::env::current_exe() && let Some(folder) = program.ancestors().nth(4) { tidy_folder(folder, data) }
}
fn tidy_folder(folder: &Path, data: &Path) {
    for version in ["1.4.1", "1.4.0"] {
        let (from, to) = (folder.join(kept(version)), data.join(kept(version)));
        if !from.is_file() { continue }
        let one_is_there = std::fs::read_dir(data).is_ok_and(|d| d.flatten().any(|f| is_kept(&f.file_name().to_string_lossy())));
        // Moving fails when the two folders are on different disks
        let done = if one_is_there { std::fs::remove_file(&from) } else { std::fs::rename(&from, &to).or_else(|_| std::fs::copy(&from, &to).and_then(|_| std::fs::remove_file(&from))) };
        if let Err(e) = done { eprintln!("previous version: {e}") }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn previous_versions_leave_the_folder_of_the_app() {
        let root = std::env::temp_dir().join(format!("menu-builder-tidy-{}", std::process::id()));
        let (apps, data) = (root.join("Applications"), root.join("data"));
        fs::create_dir_all(&apps).unwrap(); fs::create_dir_all(&data).unwrap();
        let names = |d: &Path| { let mut n: Vec<String> = fs::read_dir(d).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect(); n.sort(); n };
        for f in [kept("1.4.0").as_str(), &kept("1.4.1"), "Menu Builder.zip", "Menu Builder 1.4.0.zip"] { fs::write(apps.join(f), f).unwrap(); }
        tidy_folder(&apps, &data);
        assert_eq!(names(&apps), ["Menu Builder 1.4.0.zip", "Menu Builder.zip"]);
        assert_eq!(names(&data), [kept("1.4.1")]);
        assert_eq!(fs::read_to_string(data.join(kept("1.4.1"))).unwrap(), kept("1.4.1"));
        // One that turns up later does not replace it
        fs::write(apps.join(kept("1.4.0")), "").unwrap();
        tidy_folder(&apps, &data);
        assert_eq!((names(&apps).len(), names(&data)), (2, vec![kept("1.4.1")]));
        fs::remove_dir_all(root).unwrap();
    }
}
