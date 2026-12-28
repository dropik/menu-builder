//! Updates from the releases on GitHub. Nothing is installed without the user asking for it.
use std::path::{Path, PathBuf};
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

/// Zips the installed app, so that it can be put back by hand: next to it if possible, otherwise in the data folder.
fn keep(bundle: &Path, version: &str, data: &Path) -> Res<()> {
    const END: &str = " (versione precedente).zip";
    let name = format!("Menu Builder {version}{END}");
    for folder in [bundle.parent().unwrap_or(data), data] {
        let to: PathBuf = folder.join(&name);
        if !Command::new("/usr/bin/ditto").args(["-c", "-k", "--keepParent"]).arg(bundle).arg(&to).status()?.success() { let _ = std::fs::remove_file(&to); continue }
        // Only the latest one is kept
        for old in std::fs::read_dir(folder)?.flatten() {
            let n = old.file_name().to_string_lossy().into_owned();
            if n.starts_with("Menu Builder ") && n.ends_with(END) && n != name { let _ = std::fs::remove_file(old.path()); }
        }
        return Ok(())
    }
    fail!("Non è stato possibile conservare la versione attuale, quindi l’aggiornamento non è stato installato.")
}
