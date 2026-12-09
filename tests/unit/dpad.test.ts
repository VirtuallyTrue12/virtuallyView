import { describe, expect, it } from 'vitest';
import { nearestInDirection, type Box, type Candidate } from '../../apps/web/src/lib/dpad';

const box = (left: number, top: number, width = 100, height = 60): Box => ({ left, top, right: left + width, bottom: top + height });
const from = box(300, 300);

describe('nearestInDirection', () => {
  it('moves right to the closest control in the same row', () => {
    const items: Candidate<string>[] = [
      { item: 'near', box: box(420, 300) },
      { item: 'far', box: box(700, 300) },
    ];
    expect(nearestInDirection(from, items, 'right')).toBe('near');
  });

  it('never picks a control behind the direction of travel', () => {
    const items: Candidate<string>[] = [{ item: 'left', box: box(100, 300) }];
    expect(nearestInDirection(from, items, 'right')).toBeNull();
    expect(nearestInDirection(from, items, 'left')).toBe('left');
  });

  it('moves down to the card below, not the one off to the side', () => {
    const items: Candidate<string>[] = [
      { item: 'side', box: box(420, 300) },
      { item: 'below', box: box(300, 420) },
    ];
    expect(nearestInDirection(from, items, 'down')).toBe('below');
  });

  it('prefers a control in line over a nearer one far off to the side', () => {
    // Straight below (200px down, no sideways offset) versus diagonal (120px down, 130px across).
    // Sideways counts to the nearest edge: straight 200, diagonal 120 + 2 * 80 = 280, so straight wins.
    const items: Candidate<string>[] = [
      { item: 'diagonal', box: box(430, 420) },
      { item: 'straight', box: box(300, 500) },
    ];
    expect(nearestInDirection(from, items, 'down')).toBe('straight');
  });

  it('moves down onto a wide row straight below, not past it to a narrow card further down', () => {
    // A season's episode rows span the page; the "More like this" card below them sits right under the button.
    const items: Candidate<string>[] = [
      { item: 'episode', box: box(150, 420, 1600, 200) },
      { item: 'card further down', box: box(300, 1800, 260, 500) },
    ];
    expect(nearestInDirection(from, items, 'down')).toBe('episode');
  });

  it('does not count a neighbour in the same row that sits a pixel lower as below', () => {
    const items: Candidate<string>[] = [
      { item: 'neighbour', box: box(416, 301) },
      { item: 'below', box: box(300, 700) },
    ];
    expect(nearestInDirection(from, items, 'down')).toBe('below');
    // A focused episode row grows a little; the row above it, a pixel further right, is not "to the right".
    expect(nearestInDirection(box(140, 300, 1640, 210), [{ item: 'row above', box: box(161, 80, 1600, 200) }], 'right')).toBeNull();
  });

  it('moves up and left the same way', () => {
    expect(nearestInDirection(from, [{ item: 'above', box: box(300, 120) }], 'up')).toBe('above');
    expect(nearestInDirection(from, [{ item: 'before', box: box(120, 300) }], 'left')).toBe('before');
  });

  it('moves right to the next button, not to a link below whose middle is a little further right', () => {
    // Two buttons in a row, and a link under the first one that is a little wider than it.
    const start = { left: 481, top: 933, right: 656, bottom: 998 };
    const items: Candidate<string>[] = [
      { item: 'next button', box: { left: 675, top: 933, right: 861, bottom: 998 } },
      { item: 'link below', box: { left: 481, top: 1040, right: 669, bottom: 1062 } }
    ];
    expect(nearestInDirection(start, items, 'right')).toBe('next button');
    expect(nearestInDirection(start, items, 'down')).toBe('link below');
  });

  it('still reaches a card from the small button drawn on top of it', () => {
    const card = box(300, 300, 200, 300);
    const removeButton = box(460, 310, 30, 30);
    expect(nearestInDirection(removeButton, [{ item: 'card', box: card }], 'down')).toBe('card');
  });

  it('does not take a control in the same row for one below or above it', () => {
    // The artist page: a round More button (62 tall) beside My List (66 tall, its centre 5px lower), albums further down.
    const more = { left: 1052, top: 677, right: 1114, bottom: 739 };
    const items: Candidate<string>[] = [
      { item: 'my list', box: { left: 867, top: 680, right: 1035, bottom: 746 } },
      { item: 'album', box: { left: 991, top: 932, right: 1249, bottom: 1266 } },
    ];
    expect(nearestInDirection(more, items, 'down')).toBe('album');
    expect(nearestInDirection(items[0]!.box, [{ item: 'more', box: more }], 'up')).toBeNull();
    expect(nearestInDirection(items[0]!.box, [{ item: 'more', box: more }], 'right')).toBe('more');
  });

  it('moves from a focused dialog to the controls inside it', () => {
    const sheet = { left: 0, top: 0, right: 1920, bottom: 1080 };
    const items: Candidate<string>[] = [{ item: 'tab', box: box(1000, 200) }, { item: 'queue row', box: box(1000, 900) }];
    expect(nearestInDirection(sheet, items, 'up')).toBe('tab');
    expect(nearestInDirection(sheet, items, 'down')).toBe('queue row');
  });

  it('returns null when nothing lies that way', () => {
    expect(nearestInDirection(from, [], 'down')).toBeNull();
  });
});
