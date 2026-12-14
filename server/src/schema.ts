import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per game room; the full authoritative game state lives in `state`
// as JSON (seats, hands, trick, bets, chat). `phase`/`is_public` are mirrored
// out of the JSON so the public-room list can query without parsing.
export const rooms = sqliteTable("rooms", {
  code: text("code").primaryKey(),
  state: text("state").notNull(),
  isPublic: integer("is_public").notNull().default(0),
  phase: text("phase").notNull().default("lobby"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Persistent per-player profile, keyed by the client-generated player key
// kept in localStorage. Wins are split by table composition.
export const playerStats = sqliteTable("player_stats", {
  playerKey: text("player_key").primaryKey(),
  name: text("name").notNull().default(""),
  games: integer("games").notNull().default(0),
  winsBots: integer("wins_bots").notNull().default(0),
  winsMixed: integer("wins_mixed").notNull().default(0),
  winsPvp: integer("wins_pvp").notNull().default(0),
  streak: integer("streak").notNull().default(0),
  bestStreak: integer("best_streak").notNull().default(0),
  trucosWon: integer("trucos_won").notNull().default(0),
  trucosAccepted: integer("trucos_accepted").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
