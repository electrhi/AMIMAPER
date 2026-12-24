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

## Coordinated migration
The reviewed migration retains file-scoped uniqueness, removes the conflicting global unique index, keeps an indexed legacy lookup and unscoped uniqueness, and preserves the service-role-only RPC signature. A legacy request without data_file can update a single existing match or insert a legacy unscoped row as before; it rejects ambiguous matches rather than overwriting another dataset. New callers should always send data_file. Existing row count and a digest are checked inside the locked transaction. A short lock timeout aborts rather than waiting indefinitely. The migration must pass the exact isolated PostgreSQL fixture before production. Rollback after new cross-file duplicates exist cannot blindly recreate the old unique index; preserve both datasets and review instead. No client source upgrade is included for ExcelOpsStudio.
