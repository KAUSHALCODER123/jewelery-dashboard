import sqlite3, pathlib
s=pathlib.Path('electron/schema.sql').read_text(encoding='utf-8'); d=sqlite3.connect(':memory:'); d.executescript(s)
d.executescript("CREATE TABLE sample_money(v REAL); INSERT INTO sample_money VALUES (0.1),(0.1),(0.1);")
print('SUM drift:',d.execute('select printf(\'%.17f\',sum(v)),sum(v)=0.3 from sample_money').fetchone())
for q in ["SELECT * FROM sale WHERE bill_date BETWEEN '2026-01-01' AND '2026-12-31'", "SELECT * FROM sale_item WHERE sale_id=1", "SELECT * FROM purchase_item WHERE purchase_id=1", "SELECT * FROM loose_stock WHERE doc_type='SALE' AND doc_id=1", "SELECT * FROM ledger_entry WHERE doc_type='SALE' AND doc_id=1", "SELECT * FROM purchase WHERE invoice_date BETWEEN '2026-01-01' AND '2026-12-31'"]:
 print(q, d.execute('EXPLAIN QUERY PLAN '+q).fetchall())
print('tables:',d.execute("select count(*) from sqlite_master where type='table'").fetchone())
