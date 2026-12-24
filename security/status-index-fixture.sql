\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE meters_fixture(data_file text NOT NULL,meter_id text NOT NULL,address text NOT NULL,status text);
CREATE UNIQUE INDEX fixture_legacy_unique ON meters_fixture(meter_id,address);
CREATE UNIQUE INDEX fixture_dataset_unique ON meters_fixture(data_file,meter_id,address);
INSERT INTO meters_fixture VALUES('old.xlsx','001','가상','완료');
DO $$ BEGIN
 BEGIN
  INSERT INTO meters_fixture VALUES('new.xlsx','001','가상','불가') ON CONFLICT(data_file,meter_id,address) DO UPDATE SET status=excluded.status;
  RAISE EXCEPTION 'Legacy conflict not reproduced';
 EXCEPTION WHEN unique_violation THEN NULL;
 END;
END $$;
DROP INDEX fixture_legacy_unique;
INSERT INTO meters_fixture VALUES('new.xlsx','001','가상','불가') ON CONFLICT(data_file,meter_id,address) DO UPDATE SET status=excluded.status;
DO $$ BEGIN
 IF (SELECT count(*) FROM meters_fixture)<>2 OR NOT EXISTS(SELECT 1 FROM meters_fixture WHERE data_file='old.xlsx' AND status='완료') OR NOT EXISTS(SELECT 1 FROM meters_fixture WHERE data_file='new.xlsx' AND status='불가') THEN RAISE EXCEPTION 'Dataset isolation failed'; END IF;
 BEGIN
  INSERT INTO meters_fixture VALUES('new.xlsx','001','가상','완료') ON CONFLICT(meter_id,address) DO UPDATE SET status=excluded.status;
  RAISE EXCEPTION 'Legacy admin dependency not reproduced';
 EXCEPTION WHEN invalid_column_reference THEN NULL;
 END;
END $$;
ROLLBACK;
\echo PASS duplicate index conflict reproduced and isolated file status retention; legacy conflict target requires migration
