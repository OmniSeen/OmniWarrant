import { MARK_PATH, MARK_VIEW_BOX } from "../brand-mark";

/**
 * The OmniWarrant mark. It takes the color of the text around it (`currentColor`), so one drawing serves both themes.
 * The geometry lives in brand-mark.ts, shared with the welcome screen and the favicon.
 */
export function OmniWarrantMark({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox={MARK_VIEW_BOX} width={size} height={size} fill="currentColor" fillRule="evenodd" aria-hidden="true" className="omniwarrant-mark">
      <path d={MARK_PATH} />
    </svg>
  );
}
