ALTER TABLE orders ADD COLUMN manual_card_units INTEGER CHECK(manual_card_units BETWEEN 1 AND 999);
ALTER TABLE orders ADD COLUMN card_credited_at TEXT;

CREATE TRIGGER credit_manual_paddock_card_order
AFTER UPDATE OF status ON orders
WHEN NEW.manual_card_units IS NOT NULL
  AND OLD.card_credited_at IS NULL
  AND NEW.status = 'validated'
BEGIN
  INSERT INTO paddock_cards(user_id,total,remaining,created_at,updated_at)
  VALUES(NEW.user_id,NEW.manual_card_units,NEW.manual_card_units,NEW.updated_at,NEW.updated_at)
  ON CONFLICT(user_id) DO UPDATE SET
    total=paddock_cards.remaining+excluded.total,
    remaining=paddock_cards.remaining+excluded.remaining,
    created_at=excluded.created_at,
    updated_at=excluded.updated_at;

  UPDATE orders SET card_credited_at=NEW.updated_at WHERE id=NEW.id;
END;
