CREATE TABLE notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    body TEXT NOT NULL,
    CHECK (length(body) BETWEEN 1 AND 2000)
);
CREATE INDEX notes_by_owner_id ON notes (owner, id DESC);
