-- Challenges (#133): every invited player accepts before a new game starts.
--
-- A challenge is not a game. It is its own record until the last guest accepts; only then is a
-- game row made, already active, exactly as games are made today. So nothing about `games`,
-- its participants, invitations, actions or the finished-game rules changes here, and a client
-- or function from before this migration never sees a challenge.
--
-- Additive: no existing row is rewritten or removed. The one row this migration writes is the
-- cutover switch, set to 'allowed': applying the migration never starts refusing anything.

-- 1. The owner's cutover switch. Legacy immediate starts (POST /games, POST /games/:id/rematch)
--    are refused for new games only while this says 'refused'. A legacy start that would create
--    a game reads this row `for share` in its transaction, and the cutover command updates it,
--    so the two are ordered: a game is either committed before the cutover takes effect, or the
--    request sees 'refused' and writes nothing.
create table public.api_settings (
  key text primary key check (key = 'legacy_starts'),
  value text not null check (value in ('allowed', 'refused')),
  updated_at timestamptz not null default now()
);
insert into public.api_settings (key, value) values ('legacy_starts', 'allowed');

-- 2. A challenge. `created_by` + `create_request_id` is the retry key, as for games: a request ID
--    is only ever looked up together with its creator. `game_id` is set when the last guest
--    accepts. Once that game is deleted the row is reduced to a tombstone (see the trigger):
--    type, options and roster are gone and `game_deleted_at` is set.
create table public.challenges (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.players (id) on delete cascade,
  create_request_id uuid not null,
  game_type text,
  options jsonb,
  rematch_of uuid references public.games (id) on delete set null,
  -- The game a rematch was asked of, as asked: no foreign key, so it stays when that game is
  -- deleted and a retry under the same request ID can still be told from a different request.
  rematch_source uuid,
  state text not null default 'pending' check (state in ('pending', 'started', 'declined', 'cancelled')),
  game_id uuid references public.games (id) on delete set null,
  game_deleted_at timestamptz,
  -- Who declined or cancelled it: lets that player's repeated request be answered as before.
  closed_by uuid references public.players (id) on delete set null,
  revision integer not null default 0 check (revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (created_by, create_request_id),
  -- Never "started" with nothing to show for it: the game, or the record of its deletion.
  constraint started_has_game check (state <> 'started' or game_id is not null or game_deleted_at is not null),
  constraint game_only_when_started check (state = 'started' or (game_id is null and game_deleted_at is null)),
  -- Everything but a tombstone knows what it is a challenge to.
  constraint described_unless_tombstone check (game_deleted_at is not null or (game_type is not null and options is not null))
);
create index challenges_game on public.challenges (game_id) where game_id is not null;
create index challenges_pending_host on public.challenges (created_by) where state = 'pending';
-- Rematch requests from both players converge: one pending rematch challenge per finished game.
create unique index challenges_one_pending_rematch on public.challenges (rematch_of) where state = 'pending' and rematch_of is not null;

-- 2b. Both players may ask for the same rematch; the second request joins the first one's
--     challenge. Its own request ID is recorded here, so that its retry is answered from that
--     challenge whatever has happened to it since, and never makes a new one. With the creator's
--     pair on `challenges`, this is every (player, request ID) that ever led to a challenge.
create table public.challenge_request_aliases (
  player_id uuid not null references public.players (id) on delete cascade,
  request_id uuid not null,
  challenge_id uuid not null references public.challenges (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (player_id, request_id)
);
create index challenge_request_aliases_challenge on public.challenge_request_aliases (challenge_id);

-- 3. Its seats, in turn order; position 0 is the host, who is ready by creating. `seat` is the
--    seat in the game to be (white/black, p1..p4), fixed at creation so that starting never
--    depends on anything that may be deleted meanwhile. A link seat has no player until its
--    holder answers.
create table public.challenge_seats (
  challenge_id uuid not null references public.challenges (id) on delete cascade,
  position smallint not null check (position between 0 and 3),
  seat text not null check (seat in ('white', 'black', 'p1', 'p2', 'p3', 'p4')),
  player_id uuid references public.players (id) on delete cascade,
  accepted_at timestamptz,
  primary key (challenge_id, position),
  unique (challenge_id, seat),
  unique (challenge_id, player_id),
  constraint accepted_by_someone check (accepted_at is null or player_id is not null)
);
create index challenge_seats_player on public.challenge_seats (player_id) where player_id is not null;

-- 4. The link of a challenge made by email (chess family). Only the token's hash is stored. The
--    invited email is private to the host. A tombstone keeps the hash alone.
create table public.challenge_links (
  challenge_id uuid primary key references public.challenges (id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  invited_email text check (char_length(invited_email) <= 254),
  claimed_by uuid references public.players (id) on delete set null,
  claimed_at timestamptz
);

-- 5. In-app notices: a challenge the reader hosted or had accepted was declined or cancelled.
--    The optional reason lives only here and goes when the notice is acknowledged.
create table public.player_notices (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.players (id) on delete cascade,
  kind text not null check (kind in ('challenge_declined', 'challenge_cancelled')),
  challenge_id uuid not null references public.challenges (id) on delete cascade,
  actor_id uuid references public.players (id) on delete set null,
  reason_preset text check (reason_preset in ('unknown_game', 'no_time')),
  reason_text text check (char_length(reason_text) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (player_id, challenge_id)
);
create index player_notices_reader on public.player_notices (player_id, created_at);

-- 6. A deleted game leaves nothing about its players, type or content (#93). The same holds for
--    the challenge it came from: whoever deletes the game, with whatever version of the API,
--    the database reduces the challenge to its tombstone. What stays: the challenge ID, each
--    request that led to it (player and request ID: the creator's, and for a rematch both asked
--    for, the other player's), so that no retry can ever create it again, and the link's token hash.
create function public.reduce_challenge_of_deleted_game() returns trigger
  language plpgsql as $$
begin
  delete from public.challenge_seats where challenge_id in (select id from public.challenges where game_id = old.id);
  delete from public.player_notices where challenge_id in (select id from public.challenges where game_id = old.id);
  update public.challenge_links set invited_email = null, claimed_by = null, claimed_at = null
   where challenge_id in (select id from public.challenges where game_id = old.id);
  update public.challenges
     set game_deleted_at = now(), game_id = null, game_type = null, options = null, rematch_of = null, rematch_source = null, closed_by = null,
         revision = revision + 1, updated_at = now()
   where game_id = old.id;
  return old;
end;
$$;
create trigger reduce_challenge_of_deleted_game before delete on public.games
  for each row execute function public.reduce_challenge_of_deleted_game();

-- Clients never touch these tables: the Edge Function connects as the owner.
alter table public.api_settings enable row level security;
alter table public.challenges enable row level security;
alter table public.challenge_request_aliases enable row level security;
alter table public.challenge_seats enable row level security;
alter table public.challenge_links enable row level security;
alter table public.player_notices enable row level security;
revoke all on public.api_settings, public.challenges, public.challenge_request_aliases, public.challenge_seats, public.challenge_links, public.player_notices
  from anon, authenticated;
