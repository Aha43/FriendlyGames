import { CHESS960_CASTLING, CHESS960_SUMMARY } from '../games/registry';
import Disclosure from './Disclosure';

/** A short, always-available explanation of Fischer Random (not a tutorial). */
export default function AboutChess960() {
  return (
    <Disclosure title="About Fischer Random (Chess960)">
      <p>{CHESS960_SUMMARY}</p>
      <p>{CHESS960_CASTLING}</p>
    </Disclosure>
  );
}
