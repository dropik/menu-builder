//! The database: rules, first-start import, backup.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension, Params, Row, named_params, params};
use serde::Deserialize;

use crate::model::*;

const VERSION: i64 = 2;
const SCHEMA: &str = "
CREATE TABLE courses (id INTEGER PRIMARY KEY, name TEXT NOT NULL, pos INTEGER NOT NULL);
CREATE TABLE dishes (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id),
  it TEXT NOT NULL, en TEXT NOT NULL, de TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE templates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE menu_types (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL, template_id INTEGER NOT NULL REFERENCES templates(id),
  file_pattern TEXT NOT NULL, default_on TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, sections TEXT NOT NULL);
CREATE TABLE menus (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES menu_types(id),
  label TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
CREATE INDEX menus_date ON menus(date);
CREATE TABLE menu_sections (
  id INTEGER PRIMARY KEY, menu_id INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL, heading TEXT NOT NULL);
CREATE INDEX menu_sections_menu ON menu_sections(menu_id);
CREATE TABLE menu_items (
  id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES menu_sections(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL, dish_id INTEGER REFERENCES dishes(id), it TEXT NOT NULL, en TEXT NOT NULL, de TEXT NOT NULL);
CREATE INDEX menu_items_section ON menu_items(section_id);
CREATE INDEX menu_items_dish ON menu_items(dish_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);";
const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

const SETUP: &str = include_str!("../../resources/seed/setup.json");
const SEED: &str = include_str!("../../resources/seed/seed.json");
/// The past menus, or `[]`: resources/seed/history.json stays on the PC (see build.rs).
const HISTORY: &str = include_str!(concat!(env!("OUT_DIR"), "/history.json"));
const CORRECTIONS: &str = include_str!("../../resources/seed/corrections.json");
const SEED_TEMPLATES: [(&str, &[u8]); 3] = [
    ("normale.docx", include_bytes!("../../resources/seed/normale.docx")),
    ("capodanno.docx", include_bytes!("../../resources/seed/capodanno.docx")),
    ("universale.docx", include_bytes!("../../resources/seed/universale.docx")),
];
const RESERVED: [&str; 10] = ["sections", "date", "title", "label", "weekday", "day", "month", "year", "date_en", "date_de"];

/// An error message meant for the user.
#[derive(Debug)]
pub struct Problem(pub String);
pub type Res<T> = Result<T, Problem>;
impl<E: std::error::Error> From<E> for Problem { fn from(e: E) -> Self { Problem(e.to_string()) } }
impl serde::Serialize for Problem { fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { s.serialize_str(&self.0) } }
/// Without the real past menus, the tests use invented ones.
fn history() -> &'static str {
    #[cfg(test)]
    if HISTORY == "[]" { return include_str!("../../tests/history.json") }
    HISTORY
}
macro_rules! fail { ($($t:tt)*) => { return Err(Problem(format!($($t)*))) } }
pub(crate) use fail;

/// One line of clean text: no control characters, no repeated spaces.
fn text(s: &str) -> String {
    s.replace(|c: char| c <= '\u{1f}' || c == '\u{e000}' || c == '\u{feff}', " ").split_whitespace().collect::<Vec<_>>().join(" ")
}
fn required(s: &str, what: &str) -> Res<String> {
    let t = text(s);
    if t.is_empty() { fail!("{what} è obbligatorio.") }
    Ok(t)
}
fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || !b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() }) { return false }
    let (y, m, d): (u32, u32, u32) = (s[..4].parse().unwrap(), s[5..7].parse().unwrap(), s[8..].parse().unwrap());
    let days = match m { 1 | 3 | 5 | 7 | 8 | 10 | 12 => 31, 4 | 6 | 9 | 11 => 30, 2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29, 2 => 28, _ => 0 };
    (1..=days).contains(&d)
}

#[derive(Deserialize)]
struct Setup { courses: Vec<SetupCourse>, sections: HashMap<String, SetupSection>, templates: Vec<SetupTemplate>, types: Vec<SetupType> }
#[derive(Deserialize)]
struct SetupCourse { key: String, name: String }
#[derive(Deserialize)]
struct SetupSection { label: String, heading: String }
#[derive(Deserialize)]
struct SetupTemplate { file: String, name: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupType { key: String, name: String, title: String, template: String, file_pattern: String, default_on: String, headings: bool, sections: Vec<(String, u32)> }
#[derive(Deserialize)]
struct Seed { dishes: Vec<SeedDish> }
#[derive(Deserialize)]
struct SeedDish { id: i64, course: String, it: String, en: String, de: String, archived: i64 }
#[derive(Deserialize)]
struct SeedMenu { date: String, r#type: String, label: String, note: String, file: String, sections: Vec<(String, Vec<SeedItem>)> }
/// Either a dish with its usual wording, or the wording printed that day.
#[derive(Deserialize)]
#[serde(untagged)]
enum SeedItem { Dish(i64), Text(Option<i64>, String, String, String) }
#[derive(Deserialize)]
struct Correction { id: i64, lang: String, old: String, new: String }

pub struct Store { db: Connection, pub path: PathBuf }

impl Store {
    pub fn open(path: &Path) -> Res<Store> {
        if let Some(dir) = path.parent() { fs::create_dir_all(dir)? }
        let store = Store { db: connect(path)?, path: path.into() };
        store.prepare()?;
        Ok(store)
    }
    fn prepare(&self) -> Res<()> {
        let v: i64 = self.one("PRAGMA user_version", [])?;
        if v > VERSION { fail!("I dati sono stati salvati da una versione più recente di Menu Builder. Aggiorna l’applicazione.") }
        if v == VERSION { return Ok(()) }
        if v > 0 { self.safety_copy("before-update")?; }
        let tx = self.db.unchecked_transaction()?;
        if v == 0 { self.db.execute_batch(SCHEMA)?; self.seed()?; }
        self.correct_seed()?;
        self.db.execute_batch(&format!("PRAGMA user_version = {VERSION}"))?;
        tx.commit()?;
        Ok(())
    }
    pub fn safety_copy(&self, name: &str) -> Res<PathBuf> {
        let stamp: String = self.one(&format!("SELECT replace(replace({NOW}, ':', '-'), '.', '-')"), [])?;
        let path = self.path.with_file_name(format!("{name}-{stamp}.menubackup"));
        self.backup_to(&path)?;
        Ok(path)
    }

    /// Version 2: fixes the spelling of the imported dishes and puts the app's own texts into Italian.
    /// Anything edited since is left alone, and past menus keep the text they were printed with.
    fn correct_seed(&self) -> Res<()> {
        let corrections: Vec<Correction> = serde_json::from_str(CORRECTIONS)?;
        // The Italian name comes last: with it, a dish may turn out to be a misspelt copy of another
        for c in corrections.iter().filter(|c| c.lang != "it") {
            let column = if c.lang == "en" { "en" } else { "de" };
            self.run(&format!("UPDATE dishes SET {column} = ?1 WHERE id = ?2 AND {column} = ?3"), params![c.new, c.id, c.old])?;
        }
        for c in corrections.iter().filter(|c| c.lang == "it") {
            let Some(course) = self.maybe::<i64>("SELECT course_id FROM dishes WHERE id = ? AND it = ?", params![c.id, c.old])? else { continue };
            let others = self.all("SELECT id, it FROM dishes WHERE course_id = ? AND id <> ?", [course, c.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            match others.into_iter().find(|(_, it)| it.to_lowercase() == c.new.to_lowercase()) {
                None => { self.run("UPDATE dishes SET it = ? WHERE id = ?", params![c.new, c.id])?; }
                Some((keep, _)) => {
                    self.run("UPDATE menu_items SET dish_id = ? WHERE dish_id = ?", [keep, c.id])?;
                    self.run("UPDATE dishes SET en = iif(dishes.en = '', x.en, dishes.en), de = iif(dishes.de = '', x.de, dishes.de), archived = min(dishes.archived, x.archived)
                        FROM (SELECT en, de, archived FROM dishes WHERE id = ?1) x WHERE dishes.id = ?2", [c.id, keep])?;
                    self.run("DELETE FROM dishes WHERE id = ?", [c.id])?;
                }
            }
        }
        self.db.execute_batch("
            UPDATE templates SET name = 'Universale (qualsiasi struttura)' WHERE name = 'Universale (any structure)';
            UPDATE menus SET note = replace(replace(note, 'Imported from the file “', 'Importato dal file “'), '”, whose name carries another date.', '”, il cui nome riporta un’altra data.') WHERE note LIKE 'Imported from the file%';
            UPDATE menus SET note = replace(replace(replace(note, 'File is named ', 'Il nome del file riporta la data '), '; the printed date ', '; è stata usata la data stampata, '), ' was used.', '.') WHERE note LIKE 'File is named %';
            UPDATE menus SET note = replace(replace(note, 'The printed header says ', 'Sul menu è stampata la data '), '; the date in the file name was used.', '; è stata usata quella nel nome del file.') WHERE note LIKE 'The printed header says %';")?;
        Ok(())
    }

    fn run(&self, sql: &str, p: impl Params) -> Res<i64> { self.db.prepare_cached(sql)?.execute(p)?; Ok(self.db.last_insert_rowid()) }
    fn one<T: rusqlite::types::FromSql>(&self, sql: &str, p: impl Params) -> Res<T> { Ok(self.db.prepare_cached(sql)?.query_row(p, |r| r.get(0))?) }
    fn maybe<T: rusqlite::types::FromSql>(&self, sql: &str, p: impl Params) -> Res<Option<T>> { Ok(self.db.prepare_cached(sql)?.query_row(p, |r| r.get(0)).optional()?) }
    fn exists(&self, sql: &str, p: impl Params) -> Res<bool> { Ok(self.db.prepare_cached(sql)?.exists(p)?) }
    fn all<T>(&self, sql: &str, p: impl Params, f: impl FnMut(&Row) -> rusqlite::Result<T>) -> Res<Vec<T>> {
        Ok(self.db.prepare_cached(sql)?.query_map(p, f)?.collect::<rusqlite::Result<_>>()?)
    }

    fn seed(&self) -> Res<()> {
        let (setup, seed): (Setup, Seed) = (serde_json::from_str(SETUP)?, serde_json::from_str(SEED)?);
        let (mut courses, mut templates, mut types) = (HashMap::new(), HashMap::new(), HashMap::new());
        for (i, c) in setup.courses.iter().enumerate() {
            courses.insert(&c.key, self.run("INSERT INTO courses (name, pos) VALUES (?, ?)", params![c.name, i as i64])?);
        }
        for t in &setup.templates {
            let data = SEED_TEMPLATES.iter().find(|(f, _)| *f == t.file).expect("template is embedded").1;
            templates.insert(&t.file, self.add_template(&t.name, data)?);
        }
        for t in &setup.types {
            let sections: Vec<Section> = t.sections.iter().map(|(key, count)| {
                let s = &setup.sections[key];
                Section { key: key.clone(), label: s.label.clone(), heading: if t.headings { s.heading.clone() } else { String::new() }, course_id: courses[key], count: f64::from(*count) }
            }).collect();
            let id = self.run("INSERT INTO menu_types (name, title, template_id, file_pattern, default_on, sections) VALUES (?, ?, ?, ?, ?, ?)",
                params![t.name, t.title, templates[&t.template], t.file_pattern, t.default_on, to_json(&sections)?])?;
            types.insert(&t.key, (id, t.headings));
        }
        for d in &seed.dishes {
            self.run("INSERT INTO dishes (id, course_id, it, en, de, archived) VALUES (?, ?, ?, ?, ?, ?)", params![d.id, courses[&d.course], d.it, d.en, d.de, d.archived])?;
        }
        let dishes: HashMap<i64, &SeedDish> = seed.dishes.iter().map(|d| (d.id, d)).collect();
        for m in serde_json::from_str::<Vec<SeedMenu>>(history())? {
            let (type_id, headings) = types[&m.r#type];
            let sections = m.sections.into_iter().map(|(key, items)| {
                let s = &setup.sections[&key];
                let items = items.into_iter().map(|i| match i {
                    SeedItem::Dish(id) => { let d = dishes[&id]; MenuItem { dish_id: Some(id), it: d.it.clone(), en: d.en.clone(), de: d.de.clone() } }
                    SeedItem::Text(dish_id, it, en, de) => MenuItem { dish_id, it, en, de },
                }).collect();
                MenuSection { key, label: s.label.clone(), heading: if headings { s.heading.clone() } else { String::new() }, items }
            }).collect();
            self.insert_menu(&Menu { id: None, date: m.date, type_id, type_name: String::new(), label: m.label, note: m.note, sections }, &m.file)?;
        }
        Ok(())
    }

    // ---- reading -----------------------------------------------------------
    pub fn bootstrap(&self) -> Res<Bootstrap> {
        Ok(Bootstrap { courses: self.courses()?, dishes: self.dishes()?, types: self.types()?, templates: self.templates()?, menu_count: self.one("SELECT count(*) FROM menus", [])? })
    }
    pub fn courses(&self) -> Res<Vec<Course>> {
        self.all("SELECT c.id, c.name, c.pos, (SELECT count(*) FROM dishes d WHERE d.course_id = c.id) FROM courses c ORDER BY c.pos, c.id", [],
            |r| Ok(Course { id: r.get(0)?, name: r.get(1)?, pos: r.get(2)?, dish_count: r.get(3)? }))
    }
    pub fn dishes(&self) -> Res<Vec<Dish>> {
        self.all("SELECT d.id, d.course_id, d.it, d.en, d.de, d.archived, count(m.id), max(m.date) FROM dishes d
            LEFT JOIN menu_items i ON i.dish_id = d.id LEFT JOIN menu_sections s ON s.id = i.section_id LEFT JOIN menus m ON m.id = s.menu_id GROUP BY d.id ORDER BY d.id", [],
            |r| Ok(Dish { id: r.get(0)?, course_id: r.get(1)?, it: r.get(2)?, en: r.get(3)?, de: r.get(4)?, archived: r.get(5)?, uses: r.get(6)?, last_used: r.get(7)? }))
    }
    pub fn types(&self) -> Res<Vec<MenuType>> {
        self.all("SELECT id, name, title, template_id, file_pattern, default_on, archived, sections FROM menu_types ORDER BY id", [], |r| {
            let sections: String = r.get(7)?;
            let sections = serde_json::from_str(&sections).map_err(|e| rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(e)))?;
            Ok(MenuType { id: r.get(0)?, name: r.get(1)?, title: r.get(2)?, template_id: r.get(3)?, file_pattern: r.get(4)?, default_on: r.get(5)?, archived: r.get(6)?, sections })
        })
    }
    pub fn menu_type(&self, id: i64) -> Res<MenuType> {
        self.types()?.into_iter().find(|t| t.id == Some(id)).ok_or(Problem("Questo tipo di menu non esiste più.".into()))
    }
    pub fn templates(&self) -> Res<Vec<TemplateInfo>> {
        let types = self.types()?;
        self.all("SELECT id, name, updated_at FROM templates ORDER BY id", [], |r| {
            let id: i64 = r.get(0)?;
            Ok(TemplateInfo { id, name: r.get(1)?, updated_at: r.get(2)?, used_by: types.iter().filter(|t| t.template_id == id).map(|t| t.name.clone()).collect() })
        })
    }
    pub fn template_data(&self, id: i64) -> Res<Vec<u8>> {
        self.maybe("SELECT data FROM templates WHERE id = ?", [id])?.ok_or(Problem("Questo modello non esiste più.".into()))
    }

    fn menus_where(&self, filter: &str, p: impl Params + Copy) -> Res<Vec<Menu>> {
        let mut menus = self.all(&format!("SELECT m.id, m.date, m.type_id, t.name, m.label, m.note FROM menus m JOIN menu_types t ON t.id = m.type_id {filter} ORDER BY m.date DESC, m.label, m.id"), p,
            |r| Ok(Menu { id: r.get(0)?, date: r.get(1)?, type_id: r.get(2)?, type_name: r.get(3)?, label: r.get(4)?, note: r.get(5)?, sections: vec![] }))?;
        let at: HashMap<i64, usize> = menus.iter().enumerate().map(|(n, m)| (m.id.unwrap(), n)).collect();
        let mut last = -1i64;
        let mut stmt = self.db.prepare_cached(&format!("SELECT s.id, s.menu_id, s.key, s.label, s.heading, i.id, i.dish_id, i.it, i.en, i.de FROM menu_sections s
            JOIN menus m ON m.id = s.menu_id LEFT JOIN menu_items i ON i.section_id = s.id {filter} ORDER BY s.menu_id, s.pos, i.pos"))?;
        let mut rows = stmt.query(p)?;
        while let Some(r) = rows.next()? {
            let (section, menu): (i64, i64) = (r.get(0)?, r.get(1)?);
            let sections = &mut menus[at[&menu]].sections;
            if section != last { last = section; sections.push(MenuSection { key: r.get(2)?, label: r.get(3)?, heading: r.get(4)?, items: vec![] }) }
            if r.get::<_, Option<i64>>(5)?.is_some() {
                sections.last_mut().unwrap().items.push(MenuItem { dish_id: r.get(6)?, it: r.get(7)?, en: r.get(8)?, de: r.get(9)? });
            }
        }
        Ok(menus)
    }
    pub fn history(&self) -> Res<Vec<Menu>> { self.menus_where("", []) }
    pub fn menus_on(&self, date: &str) -> Res<Vec<Menu>> { self.menus_where("WHERE m.date = ?1", [date]) }
    pub fn menu(&self, id: i64) -> Res<Menu> { self.menus_where("WHERE m.id = ?1", [id])?.pop().ok_or(Problem("Questo menu non esiste più.".into())) }
    pub fn previous_menu(&self, date: &str, type_id: i64) -> Res<Option<Menu>> {
        self.maybe("SELECT id FROM menus WHERE date < ? AND type_id = ? ORDER BY date DESC, label = '' DESC, id LIMIT 1", params![date, type_id])?.map(|id| self.menu(id)).transpose()
    }
    /// Last date each dish was served before the given day.
    pub fn last_served(&self, date: &str) -> Res<BTreeMap<i64, String>> {
        Ok(self.all("SELECT i.dish_id, max(m.date) FROM menu_items i JOIN menu_sections s ON s.id = i.section_id JOIN menus m ON m.id = s.menu_id
            WHERE m.date < ? AND i.dish_id IS NOT NULL GROUP BY i.dish_id", [date], |r| Ok((r.get(0)?, r.get(1)?)))?.into_iter().collect())
    }

    // ---- menus -------------------------------------------------------------
    fn insert_menu(&self, m: &Menu, source: &str) -> Res<i64> {
        let menu = self.run(&format!("INSERT INTO menus (id, date, type_id, label, note, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, {NOW})"), params![m.id, m.date, m.type_id, m.label, m.note, source])?;
        for (pos, s) in m.sections.iter().enumerate() {
            let section = self.run("INSERT INTO menu_sections (menu_id, pos, key, label, heading) VALUES (?, ?, ?, ?, ?)", params![menu, pos as i64, s.key, s.label, s.heading])?;
            for (pos, i) in s.items.iter().enumerate() {
                self.run("INSERT INTO menu_items (section_id, pos, dish_id, it, en, de) VALUES (?, ?, ?, ?, ?, ?)", params![section, pos as i64, i.dish_id, i.it, i.en, i.de])?;
            }
        }
        Ok(menu)
    }
    pub fn save_menu(&self, mut m: Menu) -> Res<Menu> {
        if !is_iso_date(&m.date) { fail!("Scegli una data valida.") }
        let kind = self.menu_type(m.type_id)?;
        (m.label, m.note) = (text(&m.label), text(&m.note));
        for s in &mut m.sections {
            for i in &mut s.items { (i.it, i.en, i.de) = (text(&i.it), text(&i.en), text(&i.de)) }
            s.items.retain(|i| !(i.it.is_empty() && i.en.is_empty() && i.de.is_empty()));
        }
        if m.sections.iter().all(|s| s.items.is_empty()) { fail!("Scegli almeno un piatto prima di salvare.") }
        if self.exists("SELECT 1 FROM menus WHERE date = ? AND type_id = ? AND label = ? COLLATE NOCASE AND id IS NOT ?", params![m.date, m.type_id, m.label, m.id])? {
            let labelled = if m.label.is_empty() { String::new() } else { format!(" con etichetta “{}”", m.label) };
            fail!("In questo giorno c’è già un menu “{}”{labelled}. Apri quello, oppure dai un’etichetta a questo menu.", kind.name)
        }
        let tx = self.db.unchecked_transaction()?;
        let source: Option<String> = self.maybe("SELECT source FROM menus WHERE id = ?", [m.id])?;
        match source { Some(_) => { self.run("DELETE FROM menus WHERE id = ?", [m.id])?; } None => m.id = None }
        let id = self.insert_menu(&m, source.as_deref().unwrap_or(""))?;
        tx.commit()?;
        self.menu(id)
    }
    pub fn delete_menu(&self, id: i64) -> Res<()> { self.run("DELETE FROM menus WHERE id = ?", [id])?; Ok(()) }

    // ---- dishes and courses ------------------------------------------------
    pub fn save_dish(&self, d: DishInput) -> Res<Dish> {
        let (it, en, de) = (required(&d.it, "Il nome italiano")?, required(&d.en, "Il nome inglese")?, required(&d.de, "Il nome tedesco")?);
        if !self.exists("SELECT 1 FROM courses WHERE id = ?", [d.course_id])? { fail!("Scegli una portata per il piatto.") }
        let others = self.all("SELECT it, archived FROM dishes WHERE course_id = ? AND id IS NOT ?", params![d.course_id, d.id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?;
        if let Some((name, archived)) = others.into_iter().find(|(name, _)| name.to_lowercase() == it.to_lowercase()) {
            fail!("“{name}” è già presente in questa portata{}.", if archived { " (è archiviato: puoi ripristinarlo)" } else { "" })
        }
        let id = match d.id {
            None => self.run("INSERT INTO dishes (course_id, it, en, de) VALUES (?, ?, ?, ?)", params![d.course_id, it, en, de])?,
            Some(id) => { self.run("UPDATE dishes SET course_id = ?, it = ?, en = ?, de = ? WHERE id = ?", params![d.course_id, it, en, de, id])?; id }
        };
        self.dishes()?.into_iter().find(|x| x.id == id).ok_or(Problem("Questo piatto non esiste più.".into()))
    }
    pub fn archive_dish(&self, id: i64, archived: bool) -> Res<()> {
        if !archived && self.exists("SELECT 1 FROM dishes WHERE id = ? AND (it = '' OR en = '' OR de = '')", [id])? { fail!("Aggiungi le traduzioni mancanti prima di ripristinare questo piatto.") }
        self.run("UPDATE dishes SET archived = ? WHERE id = ?", params![archived, id])?;
        Ok(())
    }
    pub fn delete_dish(&self, id: i64) -> Res<()> {
        if self.exists("SELECT 1 FROM menu_items WHERE dish_id = ?", [id])? { fail!("Questo piatto compare in menu passati, quindi può solo essere archiviato.") }
        self.run("DELETE FROM dishes WHERE id = ?", [id])?;
        Ok(())
    }
    pub fn save_course(&self, id: Option<i64>, name: &str) -> Res<()> {
        let name = required(name, "Il nome della portata")?;
        match id {
            None => self.run("INSERT INTO courses (name, pos) VALUES (?, (SELECT coalesce(max(pos), 0) + 1 FROM courses))", [name])?,
            Some(id) => self.run("UPDATE courses SET name = ? WHERE id = ?", params![name, id])?,
        };
        Ok(())
    }
    pub fn delete_course(&self, id: i64) -> Res<()> {
        if self.exists("SELECT 1 FROM dishes WHERE course_id = ?", [id])? { fail!("Questa portata contiene ancora dei piatti. Prima spostali in un’altra portata.") }
        if let Some(t) = self.types()?.iter().find(|t| t.sections.iter().any(|s| s.course_id == id)) { fail!("Il tipo di menu “{}” usa questa portata.", t.name) }
        self.run("DELETE FROM courses WHERE id = ?", [id])?;
        Ok(())
    }

    // ---- menu types and templates ------------------------------------------
    pub fn save_type(&self, mut t: MenuType) -> Res<MenuType> {
        t.name = required(&t.name, "Il nome")?;
        if t.sections.is_empty() { fail!("Aggiungi almeno una sezione.") }
        if !t.default_on.is_empty() && !is_iso_date(&format!("2024-{}", t.default_on)) { fail!("La data automatica non è valida.") }
        if !self.exists("SELECT 1 FROM templates WHERE id = ?", [t.template_id])? { fail!("Scegli un modello Word.") }
        let mut keys = HashSet::new();
        for s in &mut t.sections {
            (s.label, s.key, s.heading) = (required(&s.label, "Il nome della sezione")?, text(&s.key), text(&s.heading));
            let (label, key) = (&s.label, &s.key);
            if !key.starts_with(|c: char| c.is_ascii_lowercase()) || !key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
                fail!("Il campo nel modello di “{label}” può contenere solo lettere minuscole senza accenti, cifre e _.")
            }
            if RESERVED.contains(&key.as_str()) { fail!("“{key}” è riservato; scegli un altro campo nel modello per “{label}”.") }
            if !keys.insert(key.clone()) { fail!("Due sezioni usano lo stesso campo nel modello, “{key}”.") }
            if s.count.fract() != 0.0 || !(1.0..=20.0).contains(&s.count) { fail!("“{label}” deve avere da 1 a 20 piatti.") }
            if !self.exists("SELECT 1 FROM courses WHERE id = ?", [s.course_id])? { fail!("Scegli da quale portata prendere i piatti di “{label}”.") }
        }
        let pattern = Some(text(&t.file_pattern)).filter(|p| !p.is_empty()).unwrap_or("MENU {yy}.{mm}.{dd}".into());
        let values = named_params! { ":name": t.name, ":title": text(&t.title), ":template": t.template_id, ":pattern": pattern, ":on": t.default_on, ":archived": t.archived, ":sections": to_json(&t.sections)?, ":id": t.id };
        self.run("INSERT INTO menu_types (id, name, title, template_id, file_pattern, default_on, archived, sections) VALUES (:id, :name, :title, :template, :pattern, :on, :archived, :sections)
            ON CONFLICT(id) DO UPDATE SET name = :name, title = :title, template_id = :template, file_pattern = :pattern, default_on = :on, archived = :archived, sections = :sections", values)?;
        self.menu_type(t.id.unwrap_or_else(|| self.db.last_insert_rowid()))
    }
    pub fn delete_type(&self, id: i64) -> Res<()> {
        if self.exists("SELECT 1 FROM menus WHERE type_id = ?", [id])? { fail!("Alcuni menu passati usano questo tipo, quindi può solo essere nascosto.") }
        self.run("DELETE FROM menu_types WHERE id = ?", [id])?;
        Ok(())
    }
    pub fn add_template(&self, name: &str, data: &[u8]) -> Res<i64> {
        self.run(&format!("INSERT INTO templates (name, data, updated_at) VALUES (?, ?, {NOW})"), params![required(name, "Il nome del modello")?, data])
    }
    pub fn replace_template(&self, id: i64, data: &[u8]) -> Res<()> { self.run(&format!("UPDATE templates SET data = ?, updated_at = {NOW} WHERE id = ?"), params![data, id])?; Ok(()) }
    pub fn rename_template(&self, id: i64, name: &str) -> Res<()> { self.run("UPDATE templates SET name = ? WHERE id = ?", params![required(name, "Il nome del modello")?, id])?; Ok(()) }
    pub fn delete_template(&self, id: i64) -> Res<()> {
        let used: Vec<String> = self.types()?.into_iter().filter(|t| t.template_id == id).map(|t| t.name).collect();
        if !used.is_empty() { fail!("Questo modello è usato da: {}.", used.join(", ")) }
        self.run("DELETE FROM templates WHERE id = ?", [id])?;
        Ok(())
    }

    // ---- settings and backup -----------------------------------------------
    pub fn setting(&self, key: &str) -> Res<Option<String>> { self.maybe("SELECT value FROM settings WHERE key = ?", [key]) }
    pub fn set_setting(&self, key: &str, value: &str) -> Res<()> {
        self.run("INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])?;
        Ok(())
    }
    pub fn backup_to(&self, file: &Path) -> Res<()> {
        let mut part = file.as_os_str().to_owned();
        part.push(".part");
        let part = PathBuf::from(part);
        remove(&part)?;
        self.db.execute("VACUUM INTO ?", [part.to_string_lossy()])?;
        fs::rename(&part, file)?;
        Ok(())
    }
    /// Replaces all data with a backup; the current data is kept next to it as a safety copy.
    pub fn restore_from(&mut self, file: &Path) -> Res<PathBuf> {
        let probe = || -> rusqlite::Result<i64> {
            let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            for t in ["menus", "dishes"] { db.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get::<_, i64>(0))?; }
            db.query_row("PRAGMA user_version", [], |r| r.get(0))
        };
        match probe() { Err(_) => fail!("Questo file non è un backup di Menu Builder."), Ok(v) if v > VERSION => fail!("Questo backup è stato creato da una versione più recente di Menu Builder."), Ok(_) => {} }
        let safety = self.safety_copy("before-restore")?;
        // Close the database so its file can be replaced
        drop(std::mem::replace(&mut self.db, Connection::open_in_memory()?));
        let replace = |from: &Path| -> std::io::Result<()> {
            for end in ["-wal", "-shm"] { let mut p = self.path.as_os_str().to_owned(); p.push(end); remove(Path::new(&p))? }
            fs::copy(from, &self.path).map(|_| ())
        };
        let result = replace(file);
        if result.is_err() { replace(&safety)? }
        self.db = connect(&self.path)?;
        self.prepare()?;
        result?;
        Ok(safety)
    }
}

fn connect(path: &Path) -> Res<Connection> {
    let db = Connection::open(path)?;
    db.set_prepared_statement_cache_capacity(64);
    db.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
    Ok(db)
}
fn remove(path: &Path) -> std::io::Result<()> { match fs::remove_file(path) { Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e), _ => Ok(()) } }
/// Whole numbers are written without a decimal point, as in earlier versions.
fn to_json(sections: &[Section]) -> Res<String> {
    Ok(serde_json::to_string(&sections.iter().map(|s| serde_json::json!({ "key": s.key, "label": s.label, "heading": s.heading, "courseId": s.course_id, "count": s.count as i64 })).collect::<Vec<_>>())?)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
