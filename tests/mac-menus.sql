-- Menus for trying the finished Mac app: an invented one, the same today, and one that needs a second sheet.
INSERT INTO menus (id, date, type_id, updated_at) VALUES (1, '2026-12-26', 1, ''), (2, date('now', 'localtime'), 1, ''), (3, '2026-11-28', 1, '');
INSERT INTO menu_sections (id, menu_id, pos, key, label, heading) SELECT id * 10, id, 0, 'primi', 'Primi', '' FROM menus UNION ALL SELECT id * 10 + 1, id, 1, 'secondi', 'Secondi', '' FROM menus;
INSERT INTO menu_items (section_id, pos, dish_id, it, en, de)
  SELECT m.id * 10 + (d.id IN (253, 188)), CASE d.id WHEN 12 THEN 0 WHEN 86 THEN 1 WHEN 253 THEN 0 ELSE 1 END, d.id, d.it, d.en, d.de FROM menus m JOIN dishes d ON d.id IN (12, 86, 253, 188) WHERE m.id < 3;
INSERT INTO menu_items (section_id, pos, dish_id, it, en, de) SELECT 30 + (id > 90), id, id, it, en, de FROM dishes WHERE id BETWEEN 84 AND 96;
