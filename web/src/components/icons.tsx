import type { LucideIcon } from "lucide-react";
import {
  ArrowLeft as LucideArrowLeft,
  ArrowRight as LucideArrowRight,
  ArrowUp as LucideArrowUp,
  ArrowUpRight as LucideArrowUpRight,
  Check as LucideCheck,
  ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft,
  ChevronRight as LucideChevronRight,
  CircleAlert as LucideCircleAlert,
  CircleCheck as LucideCircleCheck,
  CircleDashed as LucideCircleDashed,
  CircleSlash as LucideCircleSlash,
  CircleX as LucideCircleX,
  Clock as LucideClock,
  Code as LucideCode,
  Command as LucideCommand,
  Copy as LucideCopy,
  CornerDownLeft as LucideCornerDownLeft,
  Crosshair as LucideCrosshair,
  Gauge as LucideGauge,
  Ellipsis as LucideEllipsis,
  File as LucideFile,
  Folder as LucideFolder,
  Globe as LucideGlobe,
  House as LucideHouse,
  Key as LucideKey,
  Layers2 as LucideLayers2,
  LayoutGrid as LucideLayoutGrid,
  Lock as LucideLock,
  Microchip as LucideMicrochip,
  Minus as LucideMinus,
  Monitor as LucideMonitor,
  Moon as LucideMoon,
  NotepadText as LucideNotepadText,
  PanelLeftClose as LucidePanelLeftClose,
  PanelLeftOpen as LucidePanelLeftOpen,
  Play as LucidePlay,
  Plug as LucidePlug,
  Plus as LucidePlus,
  RefreshCw as LucideRefreshCw,
  Save as LucideSave,
  Search as LucideSearch,
  SearchCheck as LucideSearchCheck,
  Settings as LucideSettings,
  ShieldAlert as LucideShieldAlert,
  ShieldCheck as LucideShieldCheck,
  Square as LucideSquare,
  SquarePen as LucideSquarePen,
  Sun as LucideSun,
  Target as LucideTarget,
  Trash as LucideTrash,
  X as LucideX,
} from "lucide-react";
import type { SVGProps } from "react";

/**
 * The one module the dashboard takes its icons from. The glyphs are Lucide (ISC licence, see THIRD_PARTY_NOTICES.md); this file is the
 * only place that imports `lucide-react`, so a page asks for an icon by the name the app uses ("Trash", "IconNavScans") and never by
 * the library's. Add a new icon here, with a Lucide glyph, rather than importing the library or drawing an <svg> in a page. No other
 * icon library is used.
 *
 * Every icon is 16px by default, takes `size`, `className`, `style` and the usual SVG props, is hidden from screen readers (the
 * button or link around it carries the label) and never shrinks inside a flex row.
 *
 * Lucide draws on a 24-unit grid with a 2-unit stroke, so `strokeWidth` is in those units: the default 2 draws a line 1.33px wide at
 * 16px, and 1.75 gives a thinner line for a large empty-state icon.
 */
export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number };

/** Wraps one Lucide glyph in the dashboard's defaults. `defaults` are the icon's own look; a prop given at the call site wins. */
function icon(Glyph: LucideIcon, name: string, defaults: Partial<IconProps> = {}) {
  const Icon = ({ size = 16, style, ...props }: IconProps) => (
    <Glyph size={size} aria-hidden="true" focusable="false" {...defaults} {...props} style={{ flexShrink: 0, ...style }} />
  );
  Icon.displayName = name;
  return Icon;
}

/** A solid weight, for glyphs that carry little ink (a small triangle or arrow) and would look faint beside the others. */
const HEAVY = 2.33;

export const ChevronRight = icon(LucideChevronRight, "ChevronRight");
export const ChevronDown = icon(LucideChevronDown, "ChevronDown");
/** The back arrow of the app is a chevron, not a shaft with a head: the pages that say "Back" use this one. */
export const ArrowLeft = icon(LucideChevronLeft, "ArrowLeft");
/** A long back arrow (shaft and head), for the "Go back" button of the 404 and error pages. */
export const BackArrow = icon(LucideArrowLeft, "BackArrow");
export const ArrowRight = icon(LucideArrowRight, "ArrowRight");
export const ArrowUp = icon(LucideArrowUp, "ArrowUp", { strokeWidth: HEAVY });
export const ArrowUpRight = icon(LucideArrowUpRight, "ArrowUpRight");
export const Check = icon(LucideCheck, "Check");
export const Copy = icon(LucideCopy, "Copy");
export const RefreshCw = icon(LucideRefreshCw, "RefreshCw");
export const Folder = icon(LucideFolder, "Folder");
export const File = icon(LucideFile, "File");
export const Play = icon(LucidePlay, "Play", { strokeWidth: HEAVY });
/** The stop button: a solid square. */
export const Square = icon(LucideSquare, "Square", { fill: "currentColor", strokeWidth: 1 });
/** A dotted ring: a state that has not started. */
export const Circle = icon(LucideCircleDashed, "Circle");
export const X = icon(LucideX, "X");
export const XCircle = icon(LucideCircleX, "XCircle");
export const CheckCircle2 = icon(LucideCircleCheck, "CheckCircle2");
export const CircleAlert = icon(LucideCircleAlert, "CircleAlert");
export const CircleSlash = icon(LucideCircleSlash, "CircleSlash");
export const Search = icon(LucideSearch, "Search");
export const ShieldCheck = icon(LucideShieldCheck, "ShieldCheck");
export const Save = icon(LucideSave, "Save");
export const Monitor = icon(LucideMonitor, "Monitor");
export const Moon = icon(LucideMoon, "Moon");
export const Sun = icon(LucideSun, "Sun");
export const PanelLeftClose = icon(LucidePanelLeftClose, "PanelLeftClose");
export const PanelLeftOpen = icon(LucidePanelLeftOpen, "PanelLeftOpen");
export const Dots = icon(LucideEllipsis, "Dots");
export const Clock = icon(LucideClock, "Clock");
export const Trash = icon(LucideTrash, "Trash");
/** A pencil on a sheet: write a new message. */
export const Compose = icon(LucideSquarePen, "Compose");
export const Plug = icon(LucidePlug, "Plug");
export const Notes = icon(LucideNotepadText, "Notes");
export const Plus = icon(LucidePlus, "Plus");
export const Minus = icon(LucideMinus, "Minus");
export const Target = icon(LucideTarget, "Target");
export const Code = icon(LucideCode, "Code");
export const Key = icon(LucideKey, "Key");
export const Microchip = icon(LucideMicrochip, "Microchip");
export const Lock = icon(LucideLock, "Lock");
export const Globe = icon(LucideGlobe, "Globe");
export const CommandKey = icon(LucideCommand, "CommandKey");
export const ReturnKey = icon(LucideCornerDownLeft, "ReturnKey");

/** The sidebar's own entries (see nav-icons.tsx for the list the navigation takes). */
export const IconNavHome = icon(LucideHouse, "IconNavHome");
export const IconNavOverview = icon(LucideLayoutGrid, "IconNavOverview");
export const IconNavScans = icon(LucideSearchCheck, "IconNavScans");
export const IconNavPentests = icon(LucideCrosshair, "IconNavPentests");
export const IconNavBenchmarks = icon(LucideGauge, "IconNavBenchmarks");
export const IconNavProjects = icon(LucideLayers2, "IconNavProjects");
export const IconNavShield = icon(LucideShieldAlert, "IconNavShield");
export const IconNavSettings = icon(LucideSettings, "IconNavSettings");

/**
 * The GitHub mark, the one icon here that is not a Lucide glyph (Lucide has no brand marks): a solid mark that names GitHub next to
 * a project that comes from a GitHub repository. Its outline is GitHub's own Octicons "mark-github" (MIT licence; see
 * THIRD_PARTY_NOTICES.md). The mark is GitHub's trademark and is used only to say "GitHub".
 */
export const GitHub = ({ size = 14, style, ...props }: IconProps) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" fill="currentColor" {...props} style={{ flexShrink: 0, ...style }}>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);
