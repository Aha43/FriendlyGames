// Which part of Your games a player was looking at (#156): the selected tab and how far each list
// is opened. Kept in memory for the life of the page, outside the lobby component, so coming back
// from a table shows the same view. Never in the address or in storage: a reload, or opening the
// app again, starts at Needs you. One player's view is never shown to another.

export const LOBBY_TABS = ['needs', 'waiting', 'finished'] as const;
export type LobbyTab = (typeof LOBBY_TABS)[number];

interface View {
  playerId: string;
  tab: LobbyTab;
  /** How many items each list shows, by list name; absent means its first few. */
  shown: Record<string, number>;
}

let view: View | null = null;

function viewOf(playerId: string): View {
  if (view?.playerId !== playerId) view = { playerId, tab: 'needs', shown: {} };
  return view;
}

export const rememberedTab = (playerId: string): LobbyTab => viewOf(playerId).tab;

export function rememberTab(playerId: string, tab: LobbyTab): void {
  viewOf(playerId).tab = tab;
}

export const rememberedShown = (playerId: string, list: string): number | undefined => viewOf(playerId).shown[list];

export function rememberShown(playerId: string, list: string, count: number): void {
  viewOf(playerId).shown[list] = count;
}

/** Signing out, another identity, a deleted profile, and tests: nothing is carried over. */
export function forgetLobbyView(): void {
  view = null;
}
