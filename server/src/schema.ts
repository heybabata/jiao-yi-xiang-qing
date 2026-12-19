import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Selected company, stored only in this space (singleton row). It used to
// sync to the Korea server's trade-state endpoint; that server was
// reinstalled and the endpoint is gone.
export const tradeState = sqliteTable("trade_state", {
  id: integer("id").primaryKey(),
  symbol: text("symbol").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
