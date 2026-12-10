-- Profile deletion (#137): a player can delete their profile. Everything that identifies them or
-- lets them in is removed; the player row itself stays as an anonymous record under the same ID,
-- so that the games, actions, seats and challenges other players keep still refer to something.
-- Nothing here deletes anyone: applying the migration changes no existing row.
--
-- Contract: https://github.com/Aha43/FriendlyGames/issues/137 (version 3) and docs/backend.md.

-- A live player must never look like a deleted one. Deleted rows are stored as
-- 'Deleted player <random>' (unique under players_display_name_unique, never shown as such).
do $$
declare
  taken integer;
begin
  select count(*) into taken from public.players
   where lower(normalize(btrim(display_name), NFC) collate "und-x-icu") like 'deleted player%';
  if taken > 0 then
    raise exception '% player name(s) begin with "Deleted player"; rename them first (docs/backend.md, "Profile deletion")', taken
      using errcode = 'unique_violation';
  end if;
end;
$$;

-- 1. The anonymous record. `deletion_proof` lets the request that deleted the profile be answered
--    again for 24 hours after its answer was lost: SHA-256 over the device credential and the
--    request ID. It is read by that one route only and lets nobody in.
alter table public.players
  add column deleted_at timestamptz,
  add column deletion_proof bytea check (deletion_proof is null or octet_length(deletion_proof) = 32),
  add column deletion_proof_at timestamptz,
  add constraint deletion_proof_together check ((deletion_proof is null) = (deletion_proof_at is null)),
  add constraint deletion_proof_only_when_deleted check (deletion_proof is null or deleted_at is not null);
create unique index players_deletion_proof on public.players (deletion_proof) where deletion_proof is not null;

-- 2. Another player's invitation that named the deleted player's address keeps working as a
--    link; only the address is removed, and this says so.
alter table public.game_invitations add column recipient_removed_at timestamptz;
alter table public.challenge_links add column recipient_removed_at timestamptz;

-- 3. The email lock. A profile deletion takes it exclusively for its address before it removes
--    that address from other players' invitations; every write of an invited address takes it
--    shared. So such a write is either committed before the deletion looks (and is scrubbed), or
--    starts after the deletion committed (an address that then belongs to nobody).
create function public.email_lock_key(email text) returns bigint
  language sql immutable as $$ select hashtextextended('friendlygames:email:' || lower(btrim(email)), 0) $$;

create function public.order_invited_email_write() returns trigger
  language plpgsql as $$
begin
  if new.invited_email is not null and btrim(new.invited_email) <> '' then
    perform pg_advisory_xact_lock_shared(public.email_lock_key(new.invited_email));
  end if;
  return new;
end;
$$;
create trigger order_invited_email_write before insert or update of invited_email on public.game_invitations
  for each row execute function public.order_invited_email_write();
create trigger order_invited_email_write before insert or update of invited_email on public.challenge_links
  for each row execute function public.order_invited_email_write();

-- 4. No new tie to a deleted player, whatever version of the function asks. Each check reads the
--    player row FOR KEY SHARE: it waits for a deletion in progress (which holds FOR UPDATE) and
--    then refuses, and it never blocks the FOR NO KEY UPDATE that challenge and friend-invitation
--    creation take on a player's row for their caps.
create function public.refuse_deleted_player(player uuid) returns void
  language plpgsql as $$
declare
  gone timestamptz;
begin
  if player is null then return; end if;
  select deleted_at into gone from public.players where id = player for key share;
  if gone is not null then
    raise exception 'player % has deleted their profile', player using errcode = 'P0D01';
  end if;
end;
$$;

create function public.refuse_deleted_player_id() returns trigger
  language plpgsql as $$ begin perform public.refuse_deleted_player(new.player_id); return new; end; $$;
create function public.refuse_deleted_creator() returns trigger
  language plpgsql as $$ begin perform public.refuse_deleted_player(new.created_by); return new; end; $$;
create function public.refuse_deleted_accepter() returns trigger
  language plpgsql as $$ begin perform public.refuse_deleted_player(new.accepted_by); return new; end; $$;
create function public.refuse_deleted_connection() returns trigger
  language plpgsql as $$
begin
  perform public.refuse_deleted_player(new.player_low);
  perform public.refuse_deleted_player(new.player_high);
  return new;
end;
$$;

create trigger refuse_deleted_player before insert on public.player_credentials
  for each row execute function public.refuse_deleted_player_id();
create trigger refuse_deleted_player before insert on public.game_participants
  for each row execute function public.refuse_deleted_player_id();
create trigger refuse_deleted_player before insert or update of player_id on public.challenge_seats
  for each row execute function public.refuse_deleted_player_id();
create trigger refuse_deleted_player before insert on public.player_connections
  for each row execute function public.refuse_deleted_connection();
create trigger refuse_deleted_creator before insert on public.friend_invitations
  for each row execute function public.refuse_deleted_creator();
create trigger refuse_deleted_accepter before update of accepted_by on public.friend_invitations
  for each row execute function public.refuse_deleted_accepter();
create trigger refuse_deleted_creator before insert on public.games
  for each row execute function public.refuse_deleted_creator();
create trigger refuse_deleted_creator before insert on public.challenges
  for each row execute function public.refuse_deleted_creator();

revoke all on function public.email_lock_key(text), public.order_invited_email_write(), public.refuse_deleted_player(uuid),
  public.refuse_deleted_player_id(), public.refuse_deleted_creator(), public.refuse_deleted_accepter(), public.refuse_deleted_connection()
  from public, anon, authenticated;
