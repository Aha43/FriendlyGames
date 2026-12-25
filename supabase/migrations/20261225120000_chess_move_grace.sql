-- Chess grace setting (#190; contract: the issue's revised contract and docs/sprint-13.md).
--
-- A shared Chess or Fischer Random game either offers five seconds of Undo before a move is sent,
-- or does not. The choice is made when the challenge is created and never changes. It is a
-- presentation option that the site acts on (#191): the server holds no move and runs no timer.
--
-- The database, not the function, carries the choice from the challenge to its game and from a
-- finished game to its rematch, and keeps it fixed. An earlier function that knows nothing of it
-- therefore cannot lose an "off": it makes the same rows it always made, and the triggers below
-- do the rest. Rehearsed with a5faad9 in tests/backend/migrations/chess-move-grace.test.ts.
--
-- Additive. No existing row is rewritten: the new column has a constant default, which is a
-- change to the catalogue alone. `keep_finished_games_unchanged` is untouched, and no exception
-- is added to it: a finished game's choice can never change.

-- 0. One challenge per game, checked before anything is changed. The function has never linked
--    two challenges to one game. If such rows exist all the same, the migration stops here and
--    changes nothing; nothing is cleaned up automatically.
do $$
begin
  if exists (select 1 from public.challenges where game_id is not null group by game_id having count(*) > 1) then
    raise exception 'two challenges are linked to one game: the chess grace migration changes nothing until that is resolved by hand'
      using errcode = 'unique_violation';
  end if;
end;
$$;

-- 1. The challenge's choice lives in its options: `"grace": false` for off, no key for on. Only
--    false is ever stored, and only for the two chess types. The tombstone of a deleted game's
--    challenge has no options (see `reduce_challenge_of_deleted_game`), so the choice goes too.
alter table public.challenges add constraint challenge_grace_off_for_chess_only
  check (options is null or not (options ? 'grace') or (options -> 'grace' = 'false'::jsonb and game_type in ('chess', 'chess960')));

-- 2. The game's choice. True for every existing game and for every game of another type.
alter table public.games add column move_grace boolean not null default true;
alter table public.games add constraint game_grace_off_for_chess_only
  check (move_grace or game_type in ('chess', 'chess960'));

-- 3. One challenge per game, so that "the challenge a game came from" is one row.
drop index public.challenges_game;
create unique index challenges_one_per_game on public.challenges (game_id) where game_id is not null;

-- 4. A challenge's choice is fixed from its creation: not added, removed or changed while the
--    challenge is described. Reducing it to a tombstone (options to null) is as before.
create function public.keep_challenge_grace() returns trigger
  language plpgsql as $$
begin
  if new.options is not null and (old.options -> 'grace') is distinct from (new.options -> 'grace') then
    raise exception 'challenge %: the grace setting cannot be changed', old.id using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger keep_challenge_grace before update on public.challenges
  for each row execute function public.keep_challenge_grace();

-- 5. A rematch inherits. The challenge for one takes the finished game's choice whatever the
--    request said (the function refuses a request that asks for another; an earlier function
--    never asks). If that game is already gone, the challenge keeps what it was given.
create function public.inherit_challenge_grace() returns trigger
  language plpgsql as $$
declare
  source_grace boolean;
begin
  if new.rematch_source is null or new.options is null then
    return new;
  end if;
  select move_grace into source_grace from public.games where id = new.rematch_source;
  if not found then
    return new;
  end if;
  new.options := case when source_grace then new.options - 'grace' else new.options || '{"grace": false}'::jsonb end;
  return new;
end;
$$;
create trigger inherit_challenge_grace before insert on public.challenges
  for each row execute function public.inherit_challenge_grace();

--    And so does the game itself, when it is made as a rematch: through a challenge (whose
--    choice is the same game's) or by the earlier direct "Play again".
create function public.inherit_game_grace() returns trigger
  language plpgsql as $$
declare
  source_grace boolean;
begin
  if new.rematch_of is null then
    return new;
  end if;
  select move_grace into source_grace from public.games where id = new.rematch_of;
  if found then
    new.move_grace := source_grace;
  end if;
  return new;
end;
$$;
create trigger inherit_game_grace before insert on public.games
  for each row execute function public.inherit_game_grace();

-- 6. The transfer, once: when a challenge is first linked to the game it started, that game
--    takes the challenge's choice. Every function version makes this same update when the last
--    guest accepts. Nothing else a challenge does ever reaches the game.
create function public.transfer_challenge_grace() returns trigger
  language plpgsql as $$
declare
  chosen boolean := coalesce((new.options ->> 'grace')::boolean, true);
begin
  update public.games set move_grace = chosen where id = new.game_id and move_grace is distinct from chosen;
  return null;
end;
$$;
create trigger transfer_challenge_grace after update on public.challenges
  for each row when (old.game_id is null and new.game_id is not null)
  execute function public.transfer_challenge_grace();

-- 7. A game's choice is fixed. It may only ever become the choice of the one challenge that
--    names this game, and only while nothing has been done in the game. That challenge's own
--    choice cannot change (4) and there is only one (3), so after the transfer no update of any
--    challenge, and nothing else, can change it: not after a move, and not after the end, where
--    `keep_finished_games_unchanged` refuses every change as it always has.
create function public.keep_game_grace() returns trigger
  language plpgsql as $$
begin
  if old.status = 'finished' or old.revision <> 0 or new.revision <> 0
     or not exists (
       select 1 from public.challenges c
        where c.game_id = old.id and coalesce((c.options ->> 'grace')::boolean, true) = new.move_grace
     ) then
    raise exception 'game %: the grace setting cannot be changed', old.id using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger keep_game_grace before update on public.games
  for each row when (old.move_grace is distinct from new.move_grace)
  execute function public.keep_game_grace();

revoke all on function public.keep_challenge_grace(), public.inherit_challenge_grace(), public.inherit_game_grace(),
  public.transfer_challenge_grace(), public.keep_game_grace() from public, anon, authenticated;
