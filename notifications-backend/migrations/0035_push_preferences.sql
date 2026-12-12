CREATE TABLE IF NOT EXISTS user_push_preferences (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  choice TEXT NOT NULL CHECK(choice IN ('accepted','declined')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,installation_id)
);

INSERT OR IGNORE INTO user_push_preferences(user_id,installation_id,choice,updated_at)
SELECT user_id,installation_id,'accepted',updated_at
FROM user_push_subscriptions WHERE installation_id IS NOT NULL;
