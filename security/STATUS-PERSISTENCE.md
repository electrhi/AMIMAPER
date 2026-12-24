# Status persistence incident — review only
The deployed main branch writes on conflict (data_file,meter_id,address).
The production database also has a legacy unique index on (meter_id,address).
The two uniqueness rules conflict for the same meter/address in different files.
Do not drop the production index yet: the legacy upsert_meters_admin(jsonb) function uses the old conflict target and does not receive data_file in its current insert.
Before a production change:
1. Verify the actual ExcelOpsStudio version and every status-writing client/SQL function.
2. Define the required file scope for all legacy writes; never infer the file from the meter/address alone.
3. Back up data and index definitions. Test replacement RPC and dataset uniqueness in staging, including rollback and duplicates across datasets.
4. Obtain explicit approval for coordinated DB change and deployment. Do not silently move or overwrite existing statuses between files.
The fixture only operates on a temporary table. This branch adds failure feedback to the UI; it does not resolve the production index conflict by itself.
