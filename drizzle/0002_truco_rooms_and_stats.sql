DROP TABLE IF EXISTS entries;
--> statement-breakpoint
DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL DEFAULT 'lobby',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE player_stats (
  player_key TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  games INTEGER NOT NULL DEFAULT 0,
  wins_bots INTEGER NOT NULL DEFAULT 0,
  wins_mixed INTEGER NOT NULL DEFAULT 0,
  wins_pvp INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  trucos_won INTEGER NOT NULL DEFAULT 0,
  trucos_accepted INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
