import { NumberField } from "@base-ui/react/number-field";
import { Minus, Plus } from "../icons";
import { t } from "../../i18n";
export interface NumberInputProps {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  /** Step for the buttons and arrow keys; 1 by default. */
  step?: number;
  /** Decimal places shown and accepted; 0 (whole numbers) by default. */
  fractionDigits?: number;
}
export function NumberInput({
  value,
  onValueChange,
  "aria-label": label,
  step = 1,
  fractionDigits = 0,
  ...props
}: NumberInputProps) {
  return (
    <NumberField.Root
      {...props}
      value={Number.isFinite(value) ? value : null}
      onValueChange={(next) => onValueChange(next ?? Number.NaN)}
      step={step}
      smallStep={step}
      format={{ useGrouping: false, maximumFractionDigits: fractionDigits }}
      className="number-field"
    >
      <NumberField.Group className="control-field number-group">
        <NumberField.Input className="number-input" aria-label={label} />
        <NumberField.Decrement
          className="number-step"
          aria-label={label ? t("Decrease {label}", { label }) : t("Decrease value")}
        >
          <Minus size={12} />
        </NumberField.Decrement>
        <NumberField.Increment
          className="number-step"
          aria-label={label ? t("Increase {label}", { label }) : t("Increase value")}
        >
          <Plus size={12} />
        </NumberField.Increment>
      </NumberField.Group>
    </NumberField.Root>
  );
}
