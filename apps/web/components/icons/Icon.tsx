// The only file that imports Phosphor (DESIGN.md section 9; ESLint enforces it). It uses the
// `ssr` entry, which has no React context, so size and weight are always passed explicitly.
import {
  DesktopIcon,
  LockKeyIcon,
  MoonStarsIcon,
  ProhibitIcon,
  ReceiptIcon,
  SunDimIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react/ssr";

type PhosphorIcon = typeof SunDimIcon;

// Add an icon by adding a line here. Names are Parity's concepts, not Phosphor's. Import the
// `...Icon` names: the bare ones (`SunDim`) are deprecated aliases.
const registry = {
  "theme-light": SunDimIcon,
  "theme-dark": MoonStarsIcon,
  "theme-system": DesktopIcon,
  records: ReceiptIcon,
  void: ProhibitIcon,
  error: WarningCircleIcon,
  locked: LockKeyIcon,
} as const satisfies Record<string, PhosphorIcon>;

export type IconName = keyof typeof registry;
export type IconWeight = "thin" | "light" | "regular" | "bold" | "fill" | "duotone";
/** The sizes DESIGN.md allows: inline, buttons and nav, headers, empty states. */
export type IconSize = 16 | 20 | 24 | 48 | 96;

type IconProps = {
  name: IconName;
  weight?: IconWeight;
  size?: IconSize;
  /** Set for an icon that carries meaning on its own. Without it the icon is decorative. */
  label?: string;
};

export function Icon({ name, weight = "regular", size = 20, label }: IconProps) {
  const Glyph = registry[name];
  return label ? (
    <Glyph weight={weight} size={size} role="img" aria-label={label} />
  ) : (
    <Glyph weight={weight} size={size} aria-hidden="true" />
  );
}
