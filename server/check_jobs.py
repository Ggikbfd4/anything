import sqlite3
import json

db = r"C:\ClipAnythingData\jobs.db"
conn = sqlite3.connect(db)

rows = conn.execute(
    "SELECT id, owner_id, data FROM jobs"
).fetchall()

print("TOTAL JOBS:", len(rows))

for row in rows:
    data = json.loads(row[2])
    print("ID:", row[0])
    print("OWNER:", row[1])
    print("STATUS:", data.get("step"))
    print("MESSAGE:", data.get("message"))
    print("--------------------")

conn.close()
