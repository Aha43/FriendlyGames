-- Word duel as a fourth game type, for two players (#176; contract: docs/decisions/0004-word-duel.md).
-- This is the proposal reviewed in #175, unchanged below this header.
--
-- Additive: only checks are widened, every existing row already satisfies them and none is
-- rewritten. Chess, Fischer Random and Yatzy keep their seats, results, actions and invitations
-- exactly as they are. No table, column, index, trigger or function is added, changed or
-- dropped. Challenges need no change: their game type and options are validated by the
-- function, not by a check.
--
-- Not reversed once a duel exists: the older checks cannot be put back over duel rows, and need
-- not be, since every earlier function works on the wider ones (rehearsed with 4317032 in
-- tests/backend/migrations/wordduel-format.test.ts).

-- A game is standard chess, Chess960, Yatzy or a Word duel.
alter table public.games drop constraint games_game_type_check;
alter table public.games add constraint games_game_type_check
  check (game_type in ('chess', 'chess960', 'yatzy', 'wordduel'));

-- A finished Word duel names the winning seat (p1 or p2), or `draw`, or `none`: the game ended
-- before both words were locked and has no result at all. `none` is not a draw.
alter table public.games drop constraint games_result_check;
alter table public.games add constraint games_result_check
  check (result in ('white', 'black', 'draw', 'scored', 'p1', 'p2', 'none'));

-- How it ended: both finished guessing (`duel-complete`, with a winner or a draw), one resigned
-- after both words were locked (the existing `resignation`), or one left before that (`left-setup`).
alter table public.games drop constraint games_termination_check;
alter table public.games add constraint games_termination_check
  check (termination in (
    'checkmate', 'resignation', 'stalemate',
    'insufficient-material', 'threefold-repetition', 'fifty-move-rule',
    'scorecards-complete',
    'duel-complete', 'left-setup'
  ));

-- Seats: the existing ordered seats p1 and p2 (p1 is the challenger). No change to the check.

-- Locking a word, guessing and leaving are actions. NO WORD IS EVER WRITTEN HERE: the saved
-- game's payload is the one place a word is kept. A guess is stored as the number of the
-- guesser's attempt ("attempt:1" to "attempt:6"), which is what a retry is matched by; the
-- word itself is then compared with that attempt in the payload. A locked word and a leave
-- carry no notation at all, like a resignation.
alter table public.game_actions drop constraint game_actions_kind_check;
alter table public.game_actions add constraint game_actions_kind_check
  check (kind in ('move', 'resign', 'castle', 'throw', 'score', 'word', 'guess', 'leave'));
alter table public.game_actions drop constraint game_actions_move_check;
alter table public.game_actions add constraint game_actions_move_check
  check (
    (kind in ('move', 'castle') and move ~ '^[a-h][1-8][a-h][1-8][qrbn]?$')
    or (kind = 'throw' and move ~ '^keep:(0?1?2?3?4?)$' and char_length(move) <= 9)
    or (kind = 'score' and move ~ '^row:[a-zA-Z]{3,13}$')
    or (kind = 'guess' and move ~ '^attempt:[1-6]$')
    or (kind in ('resign', 'word', 'leave') and move is null)
  );
alter table public.game_actions drop constraint move_has_notation;
alter table public.game_actions add constraint move_has_notation
  check ((kind in ('move', 'castle', 'throw', 'score', 'guess')) = (move is not null));
