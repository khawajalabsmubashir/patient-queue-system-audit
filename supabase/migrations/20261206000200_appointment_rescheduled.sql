SET search_path=queuecare,pg_catalog;
ALTER TABLE appointments ADD COLUMN rescheduled INTEGER NOT NULL DEFAULT 0 CHECK(rescheduled IN (0,1));
RESET search_path;
