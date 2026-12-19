DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE trade_state (
  id INTEGER PRIMARY KEY,
  symbol TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
