import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check, Minus } from "../nucleo-icons";
export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Some, not all, of what it stands for: the box of a "select all" over a partly selected list. */
  indeterminate?: boolean;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
}
export function Checkbox(props: CheckboxProps) {
  return (
    <BaseCheckbox.Root {...props} className="control-checkbox">
      <BaseCheckbox.Indicator className="checkbox-indicator">
        {props.indeterminate ? <Minus size={12} /> : <Check size={12} />}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
