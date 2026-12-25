-- Load-test data on a scratch database: one key, ss_load_test_key, with 2,000 ready scans (metadata only: viewing signs
-- URLs and reads no files) and 20,000 share links whose tokens are known: 'loadtoken' and the link number, padded to 43.
INSERT INTO api_keys (name, key_hash) VALUES ('load', encode(sha256('ss_load_test_key'::bytea), 'hex'));
INSERT INTO scans (api_key_id, name, filename, format, size_bytes, status, points_in, points_kept, has_color, bounds, center, levels, uploaded_at, ready_at)
SELECT k.id, 'Load scan ' || g, 'scan' || g || '.las', 'las', 70000000, 'ready', 2700000, 2700000, true,
       '{"min":[0,0,0],"max":[40,24,8]}', '[20,12,4]',
       '[{"count":50000,"bytes":750000},{"count":200000,"bytes":3000000},{"count":800000,"bytes":12000000},{"count":1650000,"bytes":24750000}]',
       now(), now()
FROM api_keys k, generate_series(1, 2000) g WHERE k.name = 'load';
INSERT INTO shares (scan_id, token_hash, label, expires_at)
SELECT s.id, encode(sha256(rpad('loadtoken' || g, 43, 'x')::bytea), 'hex'), 'client ' || g, CASE WHEN g % 2 = 0 THEN now() + interval '30 days' END
FROM generate_series(1, 20000) g JOIN scans s ON s.name = 'Load scan ' || (1 + g % 2000);
ANALYZE;
