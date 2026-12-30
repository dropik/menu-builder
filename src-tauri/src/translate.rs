//! Translations by DeepL, only when the user asks for one. Nothing but the name of the dish and of its course is sent.
//! The key is kept apart from the data, so that it does not end up in backups. The window can set it, but never read it.
use std::path::Path;
use std::time::Duration;

use reqwest::{Certificate, Client, StatusCode};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::async_runtime::spawn_blocking;

use crate::store::{Problem, Res, fail};

/// Certificates of its own, instead of asking the system about them: that would happen in a way that macOS 10.13 lacks.
pub fn certificates() -> Vec<Certificate> { webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().filter_map(|c| Certificate::from_der(c).ok()).collect() }

/// Where the key is kept: in the Keychain. Reading it may make macOS ask for the password, once after each update: without a paid
/// certificate, a new version is another program to the Keychain. So it is only read when it is needed, and never at the start.
#[cfg(target_os = "macos")]
mod place {
    use super::*;
    use security_framework::base::Error;
    use security_framework::item::{ItemClass, ItemSearchOptions};
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    const NAME: &str = "Menu Builder (DeepL)";
    const NOT_FOUND: i32 = -25300;
    // Each data folder has a key of its own, so that tests stay away from the real one
    fn account(data: &Path) -> String { data.display().to_string() }
    fn problem(e: Error) -> Problem { eprintln!("keychain: {e:?}"); Problem("Il Portachiavi del Mac non ha dato accesso alla chiave di DeepL. Riprova e, se il Mac chiede la password, scegli “Consenti sempre”.".into()) }

    /// Does not read the key, so macOS has nothing to ask.
    pub fn exists(data: &Path) -> bool { ItemSearchOptions::new().class(ItemClass::generic_password()).service(NAME).account(&account(data)).load_attributes(true).search().is_ok_and(|found| !found.is_empty()) }
    pub fn read(data: &Path) -> Res<Option<String>> {
        match get_generic_password(NAME, &account(data)) { Ok(k) => Ok(String::from_utf8(k).ok()), Err(e) if e.code() == NOT_FOUND => Ok(None), Err(e) => Err(problem(e)) }
    }
    pub fn save(data: &Path, key: &str) -> Res<()> {
        forget(data)?;   // changing one that an earlier version saved would need the password
        set_generic_password(NAME, &account(data), key.as_bytes()).map_err(problem)
    }
    pub fn forget(data: &Path) -> Res<()> {
        match delete_generic_password(NAME, &account(data)) { Err(e) if e.code() != NOT_FOUND => Err(problem(e)), _ => Ok(()) }
    }
}
/// A plain file, which will do only because Windows is just for development.
/// TODO before Windows is ever released: keep the key safely there too, for example in the Credential Manager.
#[cfg(not(target_os = "macos"))]
mod place {
    use super::*;
    use std::{fs, io, path::PathBuf};

    fn file(data: &Path) -> PathBuf { data.join("deepl-key.txt") }
    pub fn exists(data: &Path) -> bool { file(data).is_file() }
    pub fn read(data: &Path) -> Res<Option<String>> {
        match fs::read_to_string(file(data)) { Ok(k) => Ok(Some(k)), Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None), Err(e) => Err(e.into()) }
    }
    pub fn save(data: &Path, key: &str) -> Res<()> { Ok(fs::write(file(data), key)?) }
    pub fn forget(data: &Path) -> Res<()> {
        match fs::remove_file(file(data)) { Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()), _ => Ok(()) }
    }
}
pub use place::{exists as has_key, forget as forget_key};

/// DeepL has one address for free keys, which end in `:fx`, and one for the others. Should it refuse the key at the first, the second is tried.
fn addresses(key: &str) -> Vec<String> {
    let (free, paid) = ("https://api-free.deepl.com", "https://api.deepl.com");
    let mut all: Vec<String> = match std::env::var("MENU_BUILDER_DEEPL") { Ok(own) => own.split(' ').map(String::from).collect(), Err(_) => vec![free.into(), paid.into()] };   // the tests have a DeepL of their own
    if !key.ends_with(":fx") { all.reverse() }
    all
}

async fn ask(key: &str, addresses: &[String], path: &str, body: Option<Value>) -> Res<Value> {
    const NO_ANSWER: &str = "DeepL non risponde. Controlla la connessione a internet e riprova.";
    const REFUSED: &str = "DeepL non accetta questa chiave. Controllala nel tuo account DeepL.";
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_graphic()) { fail!("{REFUSED}") }
    #[allow(deprecated)]   // the same as in the updater, so that there is only one
    let _ = rustls::crypto::ring::default_provider().install_default();   // fails when there is one already, which is fine
    let problem = |e: reqwest::Error| { eprintln!("DeepL: {e:?}"); Problem(NO_ANSWER.into()) };
    let client = Client::builder().tls_certs_only(certificates()).connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(30)).build().map_err(problem)?;
    for address in addresses {
        let url = format!("{address}{path}");
        let request = match &body { Some(b) => client.post(url).header("Content-Type", "application/json").body(b.to_string()), None => client.get(url) };
        let answer = request.header("Authorization", format!("DeepL-Auth-Key {key}")).send().await.map_err(problem)?;
        match answer.status() {
            StatusCode::OK => return serde_json::from_slice(&answer.bytes().await.map_err(problem)?).map_err(|_| Problem(NO_ANSWER.into())),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => continue,
            s if s.as_u16() == 456 => fail!("I caratteri compresi nel tuo piano DeepL sono finiti."),
            s if s.as_u16() == 429 || s.is_server_error() => fail!("DeepL è sovraccarico in questo momento. Riprova fra poco."),
            s => { eprintln!("DeepL: {s} {}", answer.text().await.unwrap_or_default()); fail!("DeepL non ha potuto tradurre (errore {}).", s.as_u16()) }
        }
    }
    fail!("{REFUSED}")
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Usage { used: u64, limit: Option<u64> }
async fn usage_at(key: &str, addresses: &[String]) -> Res<Usage> {
    let a = ask(key, addresses, "/v2/usage", None).await?;
    // Plans without a limit answer with a million millions
    Ok(Usage { used: a["character_count"].as_u64().unwrap_or(0), limit: a["character_limit"].as_u64().filter(|l| *l < 1_000_000_000_000) })
}
/// Reading may wait for the user to answer macOS, so it has a thread of its own.
async fn key(data: &Path) -> Res<String> {
    let data = data.to_path_buf();
    match spawn_blocking(move || place::read(&data)).await?? { Some(k) => Ok(k), None => fail!("Per tradurre serve una chiave DeepL. Inseriscila in Impostazioni, alla voce Traduzione.") }
}

pub async fn usage(data: &Path) -> Res<Usage> { let key = key(data).await?; usage_at(&key, &addresses(&key)).await }
/// Keeps the key once DeepL has accepted it. Asking for the usage costs no characters.
pub async fn set_key(data: &Path, key: &str) -> Res<Usage> {
    let key = key.trim();
    let usage = usage_at(key, &addresses(key)).await?;
    place::save(data, key)?;
    Ok(usage)
}

async fn translate_at(key: &str, addresses: &[String], text: &str, course: &str, to: &str) -> Res<String> {
    let to = match to { "en" => "EN-GB", "de" => "DE", _ => fail!("Operazione non consentita.") };
    // The context helps with short names; DeepL neither translates nor counts it
    let context = format!("Menu della cena di un rifugio di montagna nelle Dolomiti. Portata: {course}.");
    let a = ask(key, addresses, "/v2/translate", Some(json!({ "text": [text.trim()], "source_lang": "IT", "target_lang": to, "context": context }))).await?;
    match a["translations"][0]["text"].as_str().map(str::trim) { Some(t) if !t.is_empty() => Ok(t.into()), _ => fail!("DeepL non ha trovato una traduzione.") }
}
/// Into several languages at once, so that the key is read only once.
pub async fn translate(data: &Path, text: &str, course: &str, to: &[String]) -> Res<Vec<String>> {
    let (key, mut all) = (key(data).await?, Vec::new());
    for to in to { all.push(translate_at(&key, &addresses(&key), text, course, to).await?) }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;
    use tauri::async_runtime::block_on;

    /// Answers one request with the given status, and tells what was asked.
    fn deepl(status: u16, body: &'static str) -> (String, JoinHandle<String>) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", server.local_addr().unwrap());
        (address, std::thread::spawn(move || {
            let mut stream = BufReader::new(server.accept().unwrap().0);
            let (mut asked, mut length) = (String::new(), 0);
            loop {
                let mut line = String::new();
                stream.read_line(&mut line).unwrap();
                if line == "\r\n" { break }
                if let Some(n) = line.to_lowercase().strip_prefix("content-length:") { length = n.trim().parse().unwrap() }
                asked += &line;
            }
            let mut sent = vec![0; length];
            stream.read_exact(&mut sent).unwrap();
            write!(stream.get_mut(), "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            asked + std::str::from_utf8(&sent).unwrap()
        }))
    }
    #[track_caller]
    fn refused<T: std::fmt::Debug>(r: Res<T>, part: &str) { let e = r.err().expect("should be refused").0; assert!(e.contains(part), "{e}") }

    #[test]
    fn translates_and_tries_the_other_address_when_refused() {
        let ((a, first), (b, second)) = (deepl(403, "{}"), deepl(200, r#"{"translations":[{"detected_source_language":"IT","text":"Knödel in Brühe "}]}"#));
        assert_eq!(block_on(translate_at("abc", &[a, b], " Canederli in brodo", "Primi", "de")).unwrap(), "Knödel in Brühe");
        first.join().unwrap();
        let asked = second.join().unwrap();
        for part in ["POST /v2/translate ", "DeepL-Auth-Key abc\r\n", r#""text":["Canederli in brodo"]"#, r#""target_lang":"DE""#, r#""source_lang":"IT""#, "Portata: Primi."] { assert!(asked.contains(part), "{part} in {asked}") }
    }
    #[test]
    fn says_what_went_wrong() {
        for (status, part) in [(403, "non accetta questa chiave"), (456, "sono finiti"), (429, "sovraccarico"), (503, "sovraccarico"), (400, "errore 400")] {
            let (a, server) = deepl(status, "{}");
            refused(block_on(translate_at("abc", &[a], "Canederli", "Primi", "en")), part);
            server.join().unwrap();
        }
        let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        refused(block_on(translate_at("abc", &[format!("http://{closed}")], "Canederli", "Primi", "en")), "non risponde");
        for bad in ["", "a b", "a\nb", "chiave è"] { refused(block_on(usage_at(bad, &[])), "non accetta questa chiave") }
    }
    /// Needs the internet: cargo test -- --ignored
    #[test]
    #[ignore]
    fn the_real_deepl_answers_at_both_addresses() {
        for address in ["https://api-free.deepl.com", "https://api.deepl.com"] { refused(block_on(usage_at("no-such-key", &[address.into()])), "non accetta questa chiave") }
    }
    #[test]
    fn usage_with_and_without_a_limit() {
        for (body, limit) in [(r#"{"character_count":1234,"character_limit":1000000}"#, Some(1_000_000)), (r#"{"character_count":1234,"character_limit":1000000000000}"#, None)] {
            let (a, server) = deepl(200, body);
            assert_eq!(block_on(usage_at("abc", &[a])).unwrap(), Usage { used: 1234, limit });
            assert!(server.join().unwrap().starts_with("GET /v2/usage "));
        }
    }
    #[test]
    fn the_key_is_kept_apart_and_free_keys_go_to_the_free_address_first() {
        let dir = std::env::temp_dir().join(format!("menu-builder-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!has_key(&dir)); refused(block_on(key(&dir)), "serve una chiave"); forget_key(&dir).unwrap();
        for k in ["a-longer-key", "abc:fx"] { place::save(&dir, k).unwrap(); assert!(has_key(&dir)); assert_eq!(block_on(key(&dir)).unwrap(), k) }
        forget_key(&dir).unwrap(); assert!(!has_key(&dir)); refused(block_on(key(&dir)), "serve una chiave");
        std::fs::remove_dir_all(dir).unwrap();
        assert!(addresses("abc:fx")[0].contains("api-free") && !addresses("abc")[0].contains("api-free"));
    }
}
