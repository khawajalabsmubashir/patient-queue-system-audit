SET search_path=queuecare,pg_catalog;
CREATE TABLE clinic_expenses (clinic_id TEXT NOT NULL REFERENCES clinics(id), month TEXT NOT NULL CHECK(month ~ '^\d{4}-\d{2}$'), amount INTEGER NOT NULL CHECK(amount>=0), updated_at TEXT NOT NULL, PRIMARY KEY(clinic_id,month));
CREATE INDEX clinic_expenses_month ON clinic_expenses(month,clinic_id);
ALTER TABLE clinic_expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY express_backend ON clinic_expenses FOR ALL TO queuecare_backend USING(true) WITH CHECK(true);
REVOKE ALL ON clinic_expenses FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON clinic_expenses TO queuecare_backend;
RESET search_path;
