// Which season the park shows (#140). One calendar for everyone, by the date in Oslo: winter
// December–February, spring March–May, summer June–August, autumn September–November. It is
// not a guess at where the player is: nothing is asked for and no location is read.
//
// The season is decoration only. It is worked out from the clock each time, never stored, and
// no rule, saved game or request depends on it.
import { useEffect, useState } from 'react';

export const SEASONS = ['winter', 'spring', 'summer', 'autumn'] as const;
export type Season = (typeof SEASONS)[number];

const osloMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', month: 'numeric' });

/** The season on this instant's calendar date in Oslo. */
export function seasonAt(now: Date): Season {
  const month = Number(osloMonth.format(now));
  if (month === 12 || month <= 2) return 'winter';
  if (month <= 5) return 'spring';
  if (month <= 8) return 'summer';
  return 'autumn';
}

/**
 * A season asked for in the page address, for looking at the artwork: `?season=winter` before
 * the `#`. It lasts as long as the address does. Nothing is saved, so it is no setting.
 */
export function previewSeason(search: string): Season | null {
  const asked = new URLSearchParams(search).get('season');
  return SEASONS.find((season) => season === asked) ?? null;
}

/**
 * Today's season, checked when the page loads and each time it comes back to the foreground.
 * A page left open and in view across midnight keeps its scene until then: the park never
 * changes under a move being made.
 */
export function useSeason(): Season {
  const [season, setSeason] = useState(() => seasonAt(new Date()));
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') setSeason(seasonAt(new Date()));
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);
  return season;
}
