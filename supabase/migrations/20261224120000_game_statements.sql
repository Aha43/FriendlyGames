-- One current written statement per seated player at a shared game (#188; contract:
-- docs/decisions/0005-game-statements.md).
--
-- Additive: one new table and two triggers. No existing table, column, check, index or row is
-- changed; `keep_finished_games_unchanged` is untouched, and statements never write a game row.
--
-- Adds no rollback floor. An earlier function does not know the table and need not: the
-- database itself removes statements with their game (the cascade below) and with their author's
-- profile (the trigger below), whatever version of the function deletes either. Rehearsed with
-- a5faad9 in tests/backend/migrations/game-statements.test.ts.
--
-- Not reversed once statements exist without losing them; no function version needs it reversed.

-- 1. The current statement of one seat. Only a seated player can have a row: the key points at
--    the seat, and seats go with their game. `text` is null once cleared: the row stays, with
--    its version, so that a late request written against an earlier version cannot bring a text
--    back. `request_id` is the last accepted write and nothing earlier. No replaced text is
--    kept anywhere, and there is no time column: what is not stored cannot be shown.
create table public.game_statements (
  game_id uuid not null,
  player_id uuid not null,
  text text,
  version integer not null check (version > 0),
  request_id uuid not null,
  primary key (game_id, player_id),
  foreign key (game_id, player_id) references public.game_participants (game_id, player_id) on delete cascade,
  -- A backstop only: the function validates before it writes. Counted in code points.
  constraint statement_length check (text is null or char_length(text) between 1 and 280)
);
create index game_statements_player on public.game_statements (player_id);

-- 2. A deleted profile leaves no statement, in finished games too. Deleting a profile keeps the
--    player's row and seats as an anonymous record (#137), so no foreign key removes anything:
--    this does, inside the deleting transaction, for any function that sets `deleted_at`.
create function public.clear_statements_of_deleted_player() returns trigger
  language plpgsql as $$
begin
  delete from public.game_statements where player_id = new.id;
  return null;
end;
$$;
create trigger clear_statements_of_deleted_player after update of deleted_at on public.players
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.clear_statements_of_deleted_player();

-- 3. And none is written for one afterwards (#137's rule for every tie to a player).
create trigger refuse_deleted_player before insert or update on public.game_statements
  for each row execute function public.refuse_deleted_player_id();

-- Clients never touch the table: the Edge Function connects as the owner.
alter table public.game_statements enable row level security;
revoke all on public.game_statements from anon, authenticated;
revoke all on function public.clear_statements_of_deleted_player() from public, anon, authenticated;
