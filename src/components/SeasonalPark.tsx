// The park behind every page, in today's season (#140), and the way to look at the other three.
//
// The season lives here and nowhere else: this component is a sibling of the pages, so a new
// season redraws the backdrop alone. No page, board or form is rendered again by it.
import { useEffect, useState } from 'react';
import { previewSeason, SEASONS, useSeason, type Season } from '../shared/season';
import ParkBackdrop from './ParkBackdrop';

const NAMES: Record<Season, string> = { winter: 'Winter', spring: 'Spring', summer: 'Summer', autumn: 'Autumn' };

/** The address with another season to preview, or none; the page (`#…`) stays where it is. */
function addressWith(season: Season | null): string {
  const url = new URL(window.location.href);
  if (season) url.searchParams.set('season', season);
  else url.searchParams.delete('season');
  return `${url.pathname}${url.search}${url.hash}`;
}

export default function SeasonalPark() {
  const today = useSeason();
  const [preview, setPreview] = useState(() => previewSeason(window.location.search));
  const season = preview ?? today;

  // The few words on the park itself (the credits) are coloured for the ground they stand on.
  useEffect(() => {
    document.documentElement.dataset.season = season;
  }, [season]);

  const show = (next: Season | null) => {
    window.history.replaceState(window.history.state, '', addressWith(next));
    setPreview(next);
  };

  return (
    <>
      <ParkBackdrop season={season} />
      {preview && (
        <nav className="season-preview" aria-label="Season preview">
          <span>Preview</span>
          {SEASONS.map((each) => (
            <button key={each} type="button" aria-pressed={each === preview} onClick={() => show(each)}>
              {NAMES[each]}
            </button>
          ))}
          <button type="button" onClick={() => show(null)}>
            Today
          </button>
        </nav>
      )}
    </>
  );
}
