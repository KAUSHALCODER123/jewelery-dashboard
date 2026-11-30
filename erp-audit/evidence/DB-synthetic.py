import sqlite3,pathlib
d=sqlite3.connect(':memory:'); d.executescript(pathlib.Path('electron/schema.sql').read_text(encoding='utf8'))
d.executemany('INSERT INTO sale(prefix,bill_no,bill_date) VALUES(?,?,?)', [('S',str(i),'2026-01-01') for i in range(1,10001)])
d.executemany('INSERT INTO sale_item(sale_id,item_name) VALUES(?,?)', [(i,'ring') for i in range(1,10001)])
d.executemany('INSERT INTO loose_stock(doc_type,doc_id,direction) VALUES(?,?,?)', [('SALE',i,'OUT') for i in range(1,10001)])
d.executemany('INSERT INTO ledger_entry(entry_date,doc_type,doc_id,particulars) VALUES(?,?,?,?)', [('2026-01-01','SALE',i,'sale') for i in range(1,10001)])
d.execute('ANALYZE')
for q in ['SELECT * FROM sale_item WHERE sale_id=5000','SELECT * FROM loose_stock WHERE doc_type="SALE" AND doc_id=5000','SELECT * FROM ledger_entry WHERE doc_type="SALE" AND doc_id=5000', 'SELECT * FROM sale WHERE bill_date BETWEEN "2026-01-01" AND "2026-01-02"']:
 print(q,d.execute('EXPLAIN QUERY PLAN '+q).fetchall())
print('python repr sum:',repr(d.execute('SELECT SUM(x) FROM (SELECT 0.1 x UNION ALL SELECT 0.1 UNION ALL SELECT 0.1)').fetchone()[0]))
