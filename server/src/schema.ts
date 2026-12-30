import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const articles = sqliteTable("articles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dedupeKey: text("dedupe_key").notNull().unique(),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  url: text("url").notNull(),
  source: text("source").notNull(),
  category: text("category").notNull(),
  related: integer("related").notNull().default(0),
  relatedTerms: text("related_terms").notNull().default(""),
  alsoSeen: text("also_seen").notNull().default("[]"),
  publishedAt: integer("published_at"),
  firstSeenAt: integer("first_seen_at").notNull(),
  // 高价值判定（规则打分，-1 = 尚未判定，刷新时回溯补判）
  hvScore: integer("hv_score").notNull().default(-1),
  hvLevel: text("hv_level").notNull().default(""),
  hvHorizon: text("hv_horizon").notNull().default(""),
  hvDomain: text("hv_domain").notNull().default(""),
  hvTypes: text("hv_types").notNull().default(""),
  hvSignals: text("hv_signals").notNull().default(""),
  hvReason: text("hv_reason").notNull().default(""),
  hvAction: text("hv_action").notNull().default(""),
  hvWindow: text("hv_window").notNull().default(""),
  // 机会判定（与高价值分开打分，同一事件可同时入选）
  oppScore: integer("opp_score").notNull().default(-1),
  oppAction: text("opp_action").notNull().default(""),
  oppWindow: text("opp_window").notNull().default(""),
});

export const hotItems = sqliteTable("hot_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  board: text("board").notNull(),
  rank: integer("rank").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  heat: text("heat"),
  tag: text("tag"),
  fetchedAt: integer("fetched_at").notNull(),
});

export const favorites = sqliteTable("favorites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  refUrl: text("ref_url").notNull().unique(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  source: text("source").notNull(),
  summary: text("summary").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

export const sourceStatus = sqliteTable("source_status", {
  sourceKey: text("source_key").primaryKey(),
  name: text("name").notNull(),
  ok: integer("ok").notNull().default(0),
  itemCount: integer("item_count").notNull().default(0),
  latencyMs: integer("latency_ms"),
  error: text("error"),
  checkedAt: integer("checked_at"),
  succeededAt: integer("succeeded_at"),
});

export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
