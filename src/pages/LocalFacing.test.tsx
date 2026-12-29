// Face each player (#204): on one device laid flat between two people, Black's artwork is turned
// to face the player at the top. Display only: squares, names, moves and saves are as before.
import { render, screen, within } from '@testing-library/react';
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

describe('boards that are not one-device play', () => {
  it('a board that is not told to face players turns nothing, whichever side is at the bottom', () => {
    const position = chessRules.position(newGame());
    for (const orientation of ['w', 'b'] as const) {
      const { container, unmount } = render(
        <PlayBoard position={position} movable={orientation} orientation={orientation} onAction={() => {}} onNotice={() => {}} explainBlocked={() => ''} />,
      );
      expect(container.querySelectorAll('img.piece')).toHaveLength(32);
      expect(container.querySelector('.piece-turned')).toBeNull();
      unmount();
    }
  });
});
