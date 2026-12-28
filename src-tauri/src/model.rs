//! The data exchanged with the window; mirrors src/shared/types.ts.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Course { pub id: i64, pub name: String, pub pos: i64, pub dish_count: i64 }

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Dish {
    pub id: i64, pub course_id: i64, pub it: String, pub en: String, pub de: String,
    pub archived: bool, pub uses: i64, pub last_used: Option<String>,
}
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DishInput { pub id: Option<i64>, pub course_id: i64, pub it: String, pub en: String, pub de: String }

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Section { pub key: String, pub label: String, pub heading: String, pub course_id: i64, pub count: f64 }

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MenuType {
    pub id: Option<i64>, pub name: String, pub title: String, pub template_id: i64,
    pub file_pattern: String, pub default_on: String, pub archived: bool, pub sections: Vec<Section>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo { pub id: i64, pub name: String, pub updated_at: String, pub used_by: Vec<String> }

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MenuItem { pub dish_id: Option<i64>, pub it: String, pub en: String, pub de: String }
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MenuSection { pub key: String, pub label: String, pub heading: String, pub items: Vec<MenuItem> }

/// Dish texts are stored with the menu, so later edits to a dish never rewrite the past.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Menu {
    pub id: Option<i64>, pub date: String, pub type_id: i64,
    #[serde(default, skip_deserializing)]
    pub type_name: String,
    pub label: String, pub note: String, pub sections: Vec<MenuSection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap { pub courses: Vec<Course>, pub dishes: Vec<Dish>, pub types: Vec<MenuType>, pub templates: Vec<TemplateInfo>, pub menu_count: i64 }
