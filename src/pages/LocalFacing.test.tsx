// Face each player (#204): on one device laid flat between two people, Black's artwork is turned
// to face the player at the top. Display only: squares, names, moves and saves are as before.
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import PlayBoard from '../components/PlayBoard';
import { chessRules } from '../games/chess';
import { newGame } from '@shared/chess/game.ts';

const CHESS_KEY = 'friendlygames.localChess';
const FISCHER_KEY = 'friendlygames.localChess960';
const board = () => screen.getByRole('grid', { name: 'Chess board' });
const square = (name: string) => within(board()).getByRole('gridcell', { name: new RegExp(`^${name},`) });
const choice = () => screen.getByRole('checkbox', { name: 'Face each player' });
const turned = () => [...board().querySelectorAll('img.piece-turned')].map((img) => img.closest<HTMLElement>('[data-square]')!.dataset.square!).sort();
const isTurned = (name: string) => square(name).querySelector('img.piece')!.classList.contains('piece-turned');
const names = () => [...board().querySelectorAll('[data-square]')].map((el) => el.getAttribute('aria-label'));

async function clickMoves(user: ReturnType<typeof userEvent.setup>, ...moves: string[]) {
  for (const m of moves) {
    await user.click(square(m.slice(0, 2)));
    await user.click(square(m.slice(2, 4)));
  }
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '#/local';
});

describe('Face each player', () => {
  it('is off until chosen, then turns every Black piece and no White one, and nothing else', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(choice()).not.toBeChecked();
    expect(turned()).toEqual([]);
    const before = names();
    const order = [...board().querySelectorAll('[data-square]')].map((el) => (el as HTMLElement).dataset.square);

    await user.click(choice());
    expect(choice()).toBeChecked();
    expect(turned()).toEqual(['a7', 'a8', 'b7', 'b8', 'c7', 'c8', 'd7', 'd8', 'e7', 'e8', 'f7', 'f8', 'g7', 'g8', 'h7', 'h8']);
    // Names, the order of the squares and the board's own orientation are untouched.
    expect(names()).toEqual(before);
    expect([...board().querySelectorAll('[data-square]')].map((el) => (el as HTMLElement).dataset.square)).toEqual(order);
    expect(order[0]).toBe('a8');
    expect(board().style.transform).toBe('');

    await user.click(choice());
    expect(turned()).toEqual([]);
  });

  it('keeps each piece facing its player through moves and a capture by either side', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await clickMoves(user, 'e2e4', 'd7d5');
    expect(isTurned('d5')).toBe(true);
    expect(isTurned('e4')).toBe(false);
    await clickMoves(user, 'e4d5'); // White takes: the piece now on d5 is White's
    expect(square('d5')).toHaveAccessibleName('d5, white pawn');
    expect(isTurned('d5')).toBe(false);
    await clickMoves(user, 'd8d5'); // Black takes back
    expect(square('d5')).toHaveAccessibleName('d5, black queen');
    expect(isTurned('d5')).toBe(true);
    expect(JSON.parse(localStorage.getItem(CHESS_KEY)!)).toEqual({ schemaVersion: 1, initialFen: newGame().initialFen, moves: ['e2e4', 'd7d5', 'e4d5', 'd8d5'] });
  });

  it('changing the choice keeps the game and the selected piece; arrow keys go where they went', async () => {
    const user = userEvent.setup();
    render(<App />);
    await clickMoves(user, 'e2e4');
    await user.click(square('e7'));
    expect(square('e7')).toHaveAttribute('aria-selected', 'true');
    await user.click(choice());
    expect(square('e7')).toHaveAttribute('aria-selected', 'true');
    expect(square('e5')).toHaveAccessibleName('e5, empty, legal move');
    await user.click(square('e5'));
    expect(square('e5')).toHaveAccessibleName('e5, black pawn');
    expect(isTurned('e5')).toBe(true);
    await user.click(choice());
    expect(screen.getByRole('status')).toHaveTextContent('White to move');
    expect(JSON.parse(localStorage.getItem(CHESS_KEY)!).moves).toEqual(['e2e4', 'e7e5']);

    await user.click(choice());
    square('e5').focus();
    await user.keyboard('{ArrowUp}');
    expect(square('e6')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(square('d6')).toHaveFocus();
  });

  it('turns the promotion artwork for Black only, leaves the words alone, and the promoted piece faces its player', async () => {
    localStorage.setItem(CHESS_KEY, JSON.stringify(newGame('8/P7/8/8/8/k7/p6K/8 b - - 0 1')));
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await clickMoves(user, 'a2a1');
    const dialog = screen.getByRole('dialog', { name: 'Promote pawn to' });
    const art = () => [...dialog.querySelectorAll('img')];
    expect(art()).toHaveLength(4);
    expect(art().every((img) => img.classList.contains('piece-turned'))).toBe(true);
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Queen', 'Rook', 'Bishop', 'Knight', 'Cancel']);
    // The dialog is modal: the choice outside it cannot be used until promotion is settled.
    expect(choice().closest('[inert]')).not.toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(choice().closest('[inert]')).toBeNull();
    expect(square('a2')).toHaveAccessibleName('a2, black pawn');
    expect(square('a2')).toHaveFocus();

    await clickMoves(user, 'a2a1');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rook' }));
    expect(square('a1')).toHaveAccessibleName('a1, black rook');
    expect(isTurned('a1')).toBe(true);
    expect(square('a1')).toHaveFocus();

    // White promotes upright.
    await clickMoves(user, 'a7a8');
    const white = screen.getByRole('dialog', { name: 'Promote pawn to' });
    expect([...white.querySelectorAll('img')].some((img) => img.classList.contains('piece-turned'))).toBe(false);
    await user.keyboard('{Enter}');
    expect(square('a8')).toHaveAccessibleName('a8, white queen');
    expect(isTurned('a8')).toBe(false);
  });

  it('without the choice, promotion artwork is upright for Black too', async () => {
    localStorage.setItem(CHESS_KEY, JSON.stringify(newGame('8/8/8/8/8/k7/p6K/8 b - - 0 1')));
    const user = userEvent.setup();
    render(<App />);
    await clickMoves(user, 'a2a1');
    expect(screen.getByRole('dialog').querySelector('.piece-turned')).toBeNull();
  });

  it('standard castling by both sides: king and rook face their own player', async () => {
    localStorage.setItem(CHESS_KEY, JSON.stringify(newGame('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1')));
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await clickMoves(user, 'e1g1', 'e8c8');
    expect(square('g1')).toHaveAccessibleName('g1, white king');
    expect(square('f1')).toHaveAccessibleName('f1, white rook');
    expect(square('c8')).toHaveAccessibleName('c8, black king');
    expect(square('d8')).toHaveAccessibleName('d8, black rook');
    expect(turned()).toEqual(['c8', 'd8', 'h8']);
  });

  it('a new game keeps the choice and nothing about it is saved', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await clickMoves(user, 'e2e4');
    await user.click(screen.getByRole('button', { name: 'New game' }));
    await user.click(screen.getByRole('button', { name: 'Start over' }));
    expect(choice()).toBeChecked();
    expect(turned()).toHaveLength(16);
    expect(Object.keys(JSON.parse(localStorage.getItem(CHESS_KEY)!)).sort()).toEqual(['initialFen', 'moves', 'schemaVersion']);
    expect(Object.keys(localStorage)).toEqual([CHESS_KEY]);
    expect(sessionStorage.length).toBe(0);
  });

  it('starts ordinary again after a reload and in the other game type, with both saved games kept', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(choice());
    await clickMoves(user, 'e2e4');
    first.unmount();

    render(<App />); // a reload
    expect(choice()).not.toBeChecked();
    expect(turned()).toEqual([]);
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');

    await user.click(choice());
    await user.click(screen.getByRole('link', { name: 'Fischer Random' }));
    expect(await screen.findByRole('region', { name: 'Fischer Random: White vs Black' })).toBeInTheDocument();
    expect(choice()).not.toBeChecked();
    expect(turned()).toEqual([]);
    await user.click(screen.getByRole('link', { name: 'Chess' }));
    expect(square('e4')).toHaveAccessibleName('e4, white pawn');
    expect(JSON.parse(localStorage.getItem(CHESS_KEY)!).moves).toEqual(['e2e4']);
  });

  it('Fischer Random: the castle controls work as before and the castled Black pieces are turned', async () => {
    window.location.hash = '#/local/chess960';
    // Kf between Rb and Rg for both sides, nothing in the way.
    const fen = '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1';
    localStorage.setItem(FISCHER_KEY, JSON.stringify({ schemaVersion: 1, initialFen: fen, moves: [] }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await user.click(square('f1'));
    await user.click(screen.getByRole('button', { name: 'Castle queenside: king to c1, rook to d1' }));
    expect(isTurned('c1')).toBe(false);
    await user.click(square('f8'));
    await user.click(screen.getByRole('button', { name: 'Castle kingside: king to g8, rook to f8' }));
    expect(square('g8')).toHaveAccessibleName('g8, black king');
    expect(square('f8')).toHaveAccessibleName('f8, black rook');
    expect(isTurned('g8')).toBe(true);
    expect(isTurned('f8')).toBe(true);
    expect(JSON.parse(localStorage.getItem(FISCHER_KEY)!).moves).toEqual(['f1b1', 'f8g8']);
    expect(localStorage.getItem(CHESS_KEY)).toBeNull();
  });
});

// Board markings (#209): with players facing each other, the far player gets their own copy of
// the coordinates, and the names shown on legal squares and under a finger face whoever is to
// move. Real square names, order, hit targets and keys are as before.
describe('Face each player: board markings', () => {
  const coords = (selector: string) =>
    [...board().querySelectorAll<HTMLElement>(selector)].map((el) => `${el.closest<HTMLElement>('[data-square]')!.dataset.square}=${el.textContent}`);
  const label = (name: string) => square(name).querySelector<HTMLElement>('.target-label');
  const bubble = () => document.querySelector<HTMLElement>('.square-name');
  const touch = (name: string) => fireEvent.pointerDown(square(name), { pointerType: 'touch' });
  const NEAR_RANKS = ['a8=8', 'a7=7', 'a6=6', 'a5=5', 'a4=4', 'a3=3', 'a2=2', 'a1=1'];
  const NEAR_FILES = ['a1=a', 'b1=b', 'c1=c', 'd1=d', 'e1=e', 'f1=f', 'g1=g', 'h1=h'];

  for (const [type, hash] of [['Chess', '#/local'], ['Fischer Random', '#/local/chess960']] as const) {
    it(`${type}: off, the coordinates are today's; on, the far edge gets the same real names, turned, and nothing is renamed`, async () => {
      window.location.hash = hash;
      const user = userEvent.setup();
      render(<App />);
      expect(coords('.coord-rank')).toEqual(NEAR_RANKS);
      expect(coords('.coord-file')).toEqual(NEAR_FILES);
      expect(board().querySelector('.coord-far')).toBeNull();
      const before = names();

      expect(board()).not.toHaveClass('board-facing');
      await user.click(choice());
      // The board is marked, which is what gives each label its plate over a piece.
      expect(board()).toHaveClass('board-facing');
      // The near player's are untouched.
      expect(coords('.coord-rank:not(.coord-far)')).toEqual(NEAR_RANKS);
      expect(coords('.coord-file:not(.coord-far)')).toEqual(NEAR_FILES);
      // The far player's: each file named on its own top square, each rank on its own right-hand square.
      expect(coords('.coord-file.coord-far')).toEqual(['a8=a', 'b8=b', 'c8=c', 'd8=d', 'e8=e', 'f8=f', 'g8=g', 'h8=h']);
      expect(coords('.coord-rank.coord-far')).toEqual(['h8=8', 'h7=7', 'h6=6', 'h5=5', 'h4=4', 'h3=3', 'h2=2', 'h1=1']);
      // Only the two shared corners are set beside the near label.
      expect(coords('.coord-beside')).toEqual(['a8=a', 'h1=1']);
      expect([...board().querySelectorAll('.coord')].every((el) => el.getAttribute('aria-hidden') === 'true')).toBe(true);
      expect(names()).toEqual(before);

      await user.click(choice());
      expect(board().querySelector('.coord-far')).toBeNull();
      expect(board().querySelectorAll('.coord')).toHaveLength(16);
    });
  }

  it('names on legal squares face the player to move, and a capture square’s name too; changing the choice keeps the selection', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await user.click(square('e2'));
    expect(label('e4')).toHaveTextContent('e4');
    expect(label('e4')).not.toHaveClass('label-turned');
    await user.click(square('e4'));

    // Black to move: the same real names, turned.
    await user.click(square('d7'));
    expect(label('d5')).toHaveTextContent('d5');
    expect(label('d5')).toHaveClass('label-turned');
    expect(label('d6')).toHaveClass('label-turned');
    expect(label('d5')).toHaveAttribute('aria-hidden', 'true');
    expect(square('d5')).toHaveAccessibleName('d5, empty, legal move');
    // Off: upright again, the piece still selected; on: turned again.
    await user.click(choice());
    expect(square('d7')).toHaveAttribute('aria-selected', 'true');
    expect(label('d5')).not.toHaveClass('label-turned');
    await user.click(choice());
    expect(square('d7')).toHaveAttribute('aria-selected', 'true');
    expect(label('d5')).toHaveClass('label-turned');
    await user.click(square('d5'));

    // White to move, with a capture on offer: upright, in the capture style.
    await user.click(square('e4'));
    expect(label('d5')).toHaveClass('target-label-capture');
    expect(label('d5')).not.toHaveClass('label-turned');
    expect(label('e5')).not.toHaveClass('label-turned');
    await user.click(square('d5'));
    // Black to move, capturing back: turned, in the capture style.
    await user.click(square('d8'));
    expect(label('d5')).toHaveClass('target-label-capture');
    expect(label('d5')).toHaveClass('label-turned');
    expect(square('d5')).toHaveAccessibleName('d5, white pawn, capture');
    await user.click(square('d5'));
    expect(square('d5')).toHaveAccessibleName('d5, black queen');
    expect(JSON.parse(localStorage.getItem(CHESS_KEY)!).moves).toEqual(['e2e4', 'd7d5', 'e4d5', 'd8d5']);
  });

  it('the name under a finger faces the player to move, whichever colour is touched, and changes with the turn', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    // White to move: upright above the square, also on a Black piece.
    touch('e7');
    expect(bubble()).toHaveTextContent('e7');
    expect(bubble()).not.toHaveClass('square-name-turned');
    expect(bubble()).toHaveAttribute('aria-hidden', 'true');
    touch('e2');
    expect(bubble()).not.toHaveClass('square-name-turned');
    fireEvent.pointerUp(square('e2'), { pointerType: 'touch' });

    await clickMoves(user, 'e2e4');
    // Black to move: turned, also on a White piece and on an empty square.
    touch('e4');
    expect(bubble()).toHaveTextContent('e4');
    expect(bubble()).toHaveClass('square-name-turned');
    touch('a5');
    expect(bubble()).toHaveTextContent('a5');
    expect(bubble()).toHaveClass('square-name-turned');
    // A bubble still showing follows the choice and the turn.
    await user.click(choice());
    touch('e7');
    expect(bubble()).not.toHaveClass('square-name-turned');
    await user.click(choice());
    touch('e7');
    expect(bubble()).toHaveClass('square-name-turned');
    await clickMoves(user, 'e7e5');
    touch('e5');
    expect(bubble()).not.toHaveClass('square-name-turned');
    // A mouse still shows no bubble.
    fireEvent.pointerUp(square('e5'), { pointerType: 'touch' });
  });

  it('without the choice nothing faces Black: labels and the bubble are as they were on Black’s turn', async () => {
    const user = userEvent.setup();
    render(<App />);
    await clickMoves(user, 'e2e4');
    await user.click(square('d7'));
    expect(label('d5')).not.toHaveClass('label-turned');
    touch('d7');
    expect(bubble()).toHaveTextContent('d7');
    expect(bubble()).not.toHaveClass('square-name-turned');
    expect(board().querySelector('.coord-far')).toBeNull();
  });

  it('after the game ends the bubble faces the side that was to move, and no square is named as a target', async () => {
    // Fool's mate: White is mated and it is White's move. Then the mirror, with Black mated.
    localStorage.setItem(CHESS_KEY, JSON.stringify({ ...newGame(), moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'] }));
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(choice());
    expect(screen.getByRole('status')).toHaveTextContent(/Checkmate/);
    await user.click(square('e1'));
    expect(board().querySelector('.target-label')).toBeNull();
    touch('e1');
    expect(bubble()).not.toHaveClass('square-name-turned');
    first.unmount();

    localStorage.setItem(CHESS_KEY, JSON.stringify({ ...newGame(), moves: ['e2e4', 'f7f6', 'd2d4', 'g7g5', 'd1h5'] }));
    render(<App />);
    await user.click(choice());
    expect(screen.getByRole('status')).toHaveTextContent(/Checkmate/);
    await user.click(square('e8'));
    expect(board().querySelector('.target-label')).toBeNull();
    touch('e8');
    expect(bubble()).toHaveTextContent('e8');
    expect(bubble()).toHaveClass('square-name-turned');
  });

  it('Fischer Random, both turns: labels and bubble face the mover, and the castle controls are as they were', async () => {
    window.location.hash = '#/local/chess960';
    const fen = '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1';
    localStorage.setItem(FISCHER_KEY, JSON.stringify({ schemaVersion: 1, initialFen: fen, moves: [] }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(choice());
    await user.click(square('e2'));
    expect(label('e4')).not.toHaveClass('label-turned');
    touch('e2');
    expect(bubble()).not.toHaveClass('square-name-turned');
    await user.click(square('e4'));
    await user.click(square('f8'));
    expect(label('e8')).toHaveClass('label-turned');
    touch('f8');
    expect(bubble()).toHaveClass('square-name-turned');
    const castle = screen.getByRole('button', { name: 'Castle kingside: king to g8, rook to f8' });
    expect(castle).toHaveTextContent('Castle kingside');
    await user.click(castle);
    expect(square('g8')).toHaveAccessibleName('g8, black king');
    expect(JSON.parse(localStorage.getItem(FISCHER_KEY)!).moves).toEqual(['e2e4', 'f8g8']);
  });
});

describe('boards that are not one-device play', () => {
  it('a board that is not told to face players turns nothing, whichever side is at the bottom', () => {
    const position = chessRules.position(newGame());
    for (const orientation of ['w', 'b'] as const) {
      const { container, unmount } = render(
        <PlayBoard position={position} movable={orientation} orientation={orientation} onAction={() => {}} onNotice={() => {}} explainBlocked={() => ''} />,
      );
      expect(container.querySelectorAll('img.piece')).toHaveLength(32);
      expect(container.querySelector('.piece-turned')).toBeNull();
      expect(container.querySelector('.coord-far, .label-turned, .square-name-turned')).toBeNull();
      expect(container.querySelectorAll('.coord')).toHaveLength(16);
      expect(container.querySelector('.board-facing')).toBeNull();
      unmount();
    }
  });
});
