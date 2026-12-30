use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

static N: AtomicU32 = AtomicU32::new(0);
struct Temp(PathBuf);
impl Drop for Temp { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
fn store() -> (Store, Temp) {
    let dir = std::env::temp_dir().join(format!("menu-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = fs::remove_dir_all(&dir);   // from an earlier run that had the same number
    (Store::open(&dir.join("menu.db")).unwrap(), Temp(dir))
}
fn dish(s: &Store, course: &str, n: usize) -> Dish {
    let c = s.courses().unwrap().into_iter().find(|c| c.name == course).unwrap().id;
    s.dishes().unwrap().into_iter().filter(|d| d.course_id == c && !d.archived).nth(n).unwrap()
}
fn item(d: Dish) -> MenuItem { MenuItem { dish_id: Some(d.id), it: d.it, en: d.en, de: d.de } }
fn input(d: &Dish) -> DishInput { DishInput { id: Some(d.id), course_id: d.course_id, it: d.it.clone(), en: d.en.clone(), de: d.de.clone() } }
fn menu(s: &Store, date: &str) -> Menu {
    let section = |key: &str, items| MenuSection { key: key.into(), label: key.into(), heading: String::new(), items };
    Menu { id: None, date: date.into(), type_id: 1, type_name: String::new(), label: String::new(), note: String::new(), sections: vec![
        section("primi", vec![item(dish(s, "Primi", 0)), item(dish(s, "Primi", 1))]), section("secondi", vec![item(dish(s, "Secondi", 0))])] }
}
fn past_menus() -> usize { serde_json::from_str::<Vec<SeedMenu>>(history()).unwrap().len() }
#[track_caller]
fn refused<T>(r: Res<T>, part: &str) { let e = r.err().expect("should be refused").0; assert!(e.contains(part), "{e}") }

#[test]
fn seed_has_every_daily_menu_and_complete_current_dishes() {
    let (s, _t) = store();
    assert_eq!(s.history().unwrap().len(), past_menus());
    let active: Vec<_> = s.dishes().unwrap().into_iter().filter(|d| !d.archived).collect();
    assert_eq!(active.len(), 59);
    assert!(active.iter().all(|d| !d.it.is_empty() && !d.en.is_empty() && !d.de.is_empty()));
    let counts: Vec<Vec<f64>> = s.types().unwrap().iter().map(|t| t.sections.iter().map(|x| x.count).collect()).collect();
    assert_eq!(counts, [vec![2.0, 2.0], vec![1.0, 1.0, 1.0]]);
}
#[test]
fn checks_dates() {
    for ok in ["2026-12-26", "2024-02-29", "2000-02-29"] { assert!(is_iso_date(ok), "{ok}") }
    for bad in ["2026-02-29", "1900-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "2026-1-01", "", "26-12-2026", "2026-12-2è"] { assert!(!is_iso_date(bad), "{bad}") }
}
#[test]
fn menus_save_update_delete() {
    let (s, _t) = store();
    let mut m = s.save_menu(menu(&s, "2026-12-27")).unwrap();
    assert_eq!(m.sections[0].items.len(), 2);
    m.sections[0].items.pop();
    assert_eq!(s.save_menu(m.clone()).unwrap().id, m.id);
    assert_eq!(s.menu(m.id.unwrap()).unwrap().sections[0].items.len(), 1);
    s.delete_menu(m.id.unwrap()).unwrap();
    assert!(s.menus_on("2026-12-27").unwrap().is_empty());
    assert!(!s.exists("SELECT 1 FROM menu_items i LEFT JOIN menu_sections x ON x.id = i.section_id WHERE x.id IS NULL", []).unwrap());
}
#[test]
fn an_imported_menu_keeps_its_source_when_edited() {
    let (s, _t) = store();
    let mut m = s.menus_on("2026-12-26").unwrap().remove(0);
    m.note = " a\n b ".into();
    assert_eq!(s.save_menu(m.clone()).unwrap().note, "a b");
    assert_eq!(s.one::<String>("SELECT source FROM menus WHERE id = ?", [m.id]).unwrap(), "MENU 26.12.26.docx");
}
#[test]
fn menus_refuse_empty_and_duplicates_unless_labelled() {
    let (s, _t) = store();
    refused(s.save_menu(Menu { sections: vec![], ..menu(&s, "2026-12-27") }), "almeno un piatto");
    refused(s.save_menu(menu(&s, "2026-02-30")), "data valida");
    s.save_menu(menu(&s, "2026-12-27")).unwrap();
    refused(s.save_menu(menu(&s, "2026-12-27")), "c’è già");
    s.save_menu(Menu { label: "Veg".into(), ..menu(&s, "2026-12-27") }).unwrap();
    refused(s.save_menu(Menu { label: "veg".into(), ..menu(&s, "2026-12-27") }), "con etichetta “veg”");
    assert_eq!(s.menus_on("2026-12-27").unwrap().len(), 2);
}
#[test]
fn past_menus_stay_unchanged_when_a_dish_is_edited() {
    let (s, _t) = store();
    let (d, m) = (dish(&s, "Primi", 0), s.save_menu(menu(&s, "2026-12-27")).unwrap());
    s.save_dish(DishInput { it: "Nome nuovo".into(), ..input(&d) }).unwrap();
    assert_eq!(s.menu(m.id.unwrap()).unwrap().sections[0].items[0].it, d.it);
}
#[test]
fn finds_the_previous_menu_and_last_served() {
    let (s, _t) = store();
    assert_eq!(s.previous_menu("2026-12-27", 1).unwrap().unwrap().date, "2026-12-26");
    assert!(s.previous_menu("2000-01-01", 1).unwrap().is_none());
    // A dish of that menu that had been served before
    let first = |id: &i64| s.dishes().unwrap().into_iter().find(|d| d.id == *id).unwrap().uses > 1;
    let served = s.menus_on("2026-12-26").unwrap()[0].sections.iter().flat_map(|x| &x.items).filter_map(|i| i.dish_id).find(first).unwrap();
    assert_eq!(s.last_served("2026-12-27").unwrap()[&served], "2026-12-26");
    assert!(s.last_served("2026-12-26").unwrap()[&served].as_str() < "2026-12-26");
}
#[test]
fn dishes_need_three_languages_and_a_unique_name() {
    let (s, _t) = store();
    let d = dish(&s, "Primi", 0);
    refused(s.save_dish(DishInput { id: None, it: "X".into(), de: " ".into(), ..input(&d) }), "tedesco");
    refused(s.save_dish(DishInput { id: None, it: d.it.to_uppercase(), ..input(&d) }), "già presente");
}
#[test]
fn used_dishes_are_archived_and_unused_ones_deleted() {
    let (s, _t) = store();
    refused(s.delete_dish(dish(&s, "Primi", 0).id), "archiviato");
    let n = s.save_dish(DishInput { id: None, course_id: 2, it: "Prova".into(), en: "Test".into(), de: "Probe".into() }).unwrap();
    s.delete_dish(n.id).unwrap();
    assert!(s.dishes().unwrap().iter().all(|d| d.id != n.id));
    let incomplete = s.dishes().unwrap().into_iter().find(|d| d.archived && d.de.is_empty()).unwrap();
    refused(s.archive_dish(incomplete.id, false), "traduzioni");
}
#[test]
fn validates_menu_types() {
    let (s, _t) = store();
    let t = s.types().unwrap().remove(0);
    let new = s.save_type(MenuType { id: None, name: "Pranzo".into(), ..t.clone() }).unwrap();
    assert_eq!((new.name.as_str(), new.id != t.id, s.types().unwrap().len()), ("Pranzo", true, 3));
    assert_eq!(s.save_type(MenuType { title: "X".into(), ..t.clone() }).unwrap().id, t.id);
    assert_eq!(s.menu_type(t.id.unwrap()).unwrap().title, "X");
    let one = |f: &dyn Fn(&mut Section)| { let mut x = t.sections[0].clone(); f(&mut x); MenuType { sections: vec![x], ..t.clone() } };
    refused(s.save_type(one(&|x| x.key = "date".into())), "riservato");
    refused(s.save_type(one(&|x| x.key = "Primi 1".into())), "minuscole");
    refused(s.save_type(one(&|x| x.count = 1.5)), "da 1 a 20");
    refused(s.save_type(MenuType { sections: vec![t.sections[0].clone(), t.sections[0].clone()], ..t.clone() }), "Due sezioni");
    refused(s.delete_type(t.id.unwrap()), "nascosto");
    refused(s.delete_template(t.template_id), "usato da");
    refused(s.delete_course(2), "piatti");
}
#[test]
fn backup_restores_earlier_data_and_rejects_other_files() {
    let (mut s, t) = store();
    let file = t.0.join("b.menubackup");
    s.backup_to(&file).unwrap(); s.backup_to(&file).unwrap();
    s.save_menu(menu(&s, "2026-12-27")).unwrap();
    let safety = s.restore_from(&file).unwrap();
    assert!(s.menus_on("2026-12-27").unwrap().is_empty());
    assert_eq!(s.history().unwrap().len(), past_menus());
    fs::write(&file, "not a database").unwrap();
    refused(s.restore_from(&file), "non è un backup");
    refused(s.restore_from(&t.0.join("missing")), "non è un backup");
    assert_eq!(s.history().unwrap().len(), past_menus());
    s.restore_from(&safety).unwrap();
    assert_eq!(s.menus_on("2026-12-27").unwrap().len(), 1);
}

/// Data as version 1 left it: the imported texts, before any correction.
fn version_1() -> (PathBuf, Temp) {
    let (s, t) = store();
    let path = s.path.clone();
    drop(s);
    for end in ["", "-wal", "-shm"] { let _ = fs::remove_file(format!("{}{end}", path.display())); }
    let s = Store { db: connect(&path).unwrap(), path: path.clone() };
    s.db.execute_batch(SCHEMA).unwrap(); s.seed().unwrap(); s.db.execute_batch("PRAGMA user_version = 1").unwrap();
    s.db.execute_batch("UPDATE templates SET name = 'Universale (any structure)' WHERE id = 3").unwrap();
    (path, t)
}
#[test]
fn update_corrects_dishes_but_neither_history_nor_the_users_own_edits() {
    let (path, t) = version_1();
    let old = Store { db: connect(&path).unwrap(), path: path.clone() };
    let before = old.history().unwrap();
    let get = |s: &Store, id: i64| s.dishes().unwrap().into_iter().find(|d| d.id == id);
    assert_eq!(get(&old, 35).unwrap().it, "Fettucine ai porcini");
    old.save_dish(DishInput { en: "My own words".into(), ..input(&get(&old, 258).unwrap()) }).unwrap();
    let uses = |s: &Store, ids: &[i64]| -> i64 { ids.iter().filter_map(|i| get(s, *i)).map(|d| d.uses).sum() };
    let (pappardelle, gulasch, scaloppina) = (uses(&old, &[54, 58]), uses(&old, &[42, 43]), uses(&old, &[408, 413, 414]));
    drop(old);

    let s = Store::open(&path).unwrap();
    assert_eq!(get(&s, 35).unwrap().it, "Fettuccine ai porcini");
    assert_eq!(get(&s, 253).unwrap().de, "Gegrillter Käse mit gegrilltem Gemüse");
    let own = get(&s, 258).unwrap();
    assert_eq!((own.en.as_str(), own.de.starts_with("Lokaler Käse")), ("My own words", true));
    // Misspelt copies became one dish, which keeps all its days
    assert_eq!((get(&s, 58).is_none(), get(&s, 54).unwrap().uses), (true, pappardelle));
    assert_eq!((get(&s, 43).is_none(), get(&s, 42).unwrap().uses), (true, gulasch));
    let one = get(&s, 413).unwrap();
    assert_eq!((one.uses, one.en.as_str(), one.de.as_str()), (scaloppina, "Escalope in white wine with rostinchen", "Escalope in Weißwein mit Rostinchen"));
    assert_eq!(s.dishes().unwrap().len(), 482);
    // Every past menu still reads as it was printed
    let texts = |h: &[Menu]| -> Vec<String> { h.iter().map(|m| format!("{} {:?}", m.date, m.sections.iter().flat_map(|s| s.items.iter().map(|i| (&i.it, &i.en, &i.de))).collect::<Vec<_>>())).collect() };
    let after = s.history().unwrap();
    assert_eq!(texts(&before), texts(&after));
    for w in ["Imported", "File is", "printed", "used", "date "] { assert!(after.iter().all(|m| !m.note.contains(w)), "{w}") }
    assert_eq!(after.iter().filter(|m| !m.note.is_empty()).count(), before.iter().filter(|m| !m.note.is_empty()).count());
    assert_eq!(s.templates().unwrap()[2].name, "Universale (qualsiasi struttura)");
    // The data as it was is kept, and the update runs only once
    let copies = || fs::read_dir(&t.0).unwrap().filter(|f| f.as_ref().unwrap().file_name().to_string_lossy().starts_with("before-update")).count();
    assert_eq!(copies(), 1);
    drop(s);
    let s = Store::open(&path).unwrap();
    assert_eq!((copies(), s.one::<i64>("PRAGMA user_version", []).unwrap()), (1, VERSION));
}
#[test]
fn every_correction_matches_an_imported_dish() {
    let seed: Seed = serde_json::from_str(SEED).unwrap();
    for c in serde_json::from_str::<Vec<Correction>>(CORRECTIONS).unwrap() {
        let d = seed.dishes.iter().find(|d| d.id == c.id).unwrap();
        assert_eq!(match c.lang.as_str() { "it" => &d.it, "en" => &d.en, _ => &d.de }, &c.old);
    }
}
