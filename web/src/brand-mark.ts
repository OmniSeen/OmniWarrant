/**
 * The OmniWarrant mark, drawn for this project: a shield whose hem is cut in a "W", with an "O" ring and a dot in it.
 * It is one set of shapes on a 24 x 24 grid, so that the sidebar, the welcome screen, the Assistant and the browser
 * tab (web/public/favicon.svg) all draw the same thing. tests/web/brand-mark.test.ts keeps the favicon in step with it.
 */

/** The grid the mark is drawn on. */
export const MARK_VIEW_BOX = "0 0 24 24";

/** The corners of the shield, from the top and clockwise: shoulders, the two points of the "W" hem and the notch between them. */
export const MARK_SHIELD_POINTS: readonly (readonly [number, number])[] = [
  [12, 2],
  [21.5, 5],
  [21.5, 13],
  [16.75, 21.75],
  [12, 18.25],
  [7.25, 21.75],
  [2.5, 13],
  [2.5, 5],
];

/** The ring and the dot: both are centred on the same point, so the ring reads as an "O" around the dot. */
export const MARK_CENTER: readonly [number, number] = [12, 10.25];
/** The radius of the ring cut out of the shield. */
export const MARK_RING_RADIUS = 5.75;
/** The radius of the dot left standing in the middle of the ring. */
export const MARK_DOT_RADIUS = 2.5;

/** A full circle as a path: two half turns, so that it needs no knowledge of where the arc starts. */
function circle([x, y]: readonly [number, number], radius: number): string {
  return `M${x} ${y - radius}a${radius} ${radius} 0 1 0 0 ${2 * radius}a${radius} ${radius} 0 1 0 0 ${-2 * radius}Z`;
}

/** The shield with the ring cut out of it. Fill it with the even-odd rule. */
export const MARK_BODY_PATH =
  `M${MARK_SHIELD_POINTS.map(([x, y]) => `${x} ${y}`).join("L")}Z` + circle(MARK_CENTER, MARK_RING_RADIUS);

/** The dot in the middle of the ring: a shape of its own, so that the welcome screen can bring it in last. */
export const MARK_DOT_PATH = circle(MARK_CENTER, MARK_DOT_RADIUS);

/** The whole mark as one path. Fill it with the even-odd rule: the ring is a hole in the shield and the dot fills it again. */
export const MARK_PATH = MARK_BODY_PATH + MARK_DOT_PATH;
