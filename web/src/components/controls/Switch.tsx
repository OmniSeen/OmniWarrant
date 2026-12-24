import { Switch as BaseSwitch } from "@base-ui/react/switch";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  /** What it switches, for a reader that cannot see the row it sits in. */
  "aria-label"?: string;
}

/** An on/off switch that acts at once (a checkbox is for a choice that is saved with a button). */
export function Switch(props: SwitchProps) {
  return (
    <BaseSwitch.Root {...props} className="control-switch">
      <BaseSwitch.Thumb className="switch-thumb" />
    </BaseSwitch.Root>
  );
}
