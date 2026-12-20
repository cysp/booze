import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type ReactElement, type Ref } from "react";

import { MIN_BOTTLE_QUANTITY, MAX_BOTTLE_QUANTITY } from "../shared/quantity.ts";

export function QuantityInput({
  ref,
  value,
  onChange,
  onBlur,
  status,
}: {
  readonly ref?: Ref<HTMLInputElement>;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly status?: { readonly message?: string | undefined; readonly type: "error" } | undefined;
}): ReactElement {
  // Keep shortcuts open after blur so the next control stays under the pointer.
  const [showPresets, setShowPresets] = useState(false);
  return (
    <div
      className="quantity-input"
      onFocus={() => {
        setShowPresets(true);
      }}
    >
      <TextInput
        {...(ref === undefined ? {} : { ref })}
        hasClear
        isRequired
        htmlName="quantity"
        inputMode="numeric"
        autoComplete="off"
        label="Quantity"
        description={`Between ${MIN_BOTTLE_QUANTITY} and ${MAX_BOTTLE_QUANTITY} bottles.`}
        value={value}
        {...(status === undefined
          ? {}
          : {
              status: {
                type: status.type,
                ...(status.message === undefined ? {} : { message: status.message }),
              },
            })}
        onChange={onChange}
        onBlur={onBlur}
      />
      {showPresets ? (
        <div className="quantity-presets" role="group" aria-label="Set quantity">
          {["1", "3", "6", "12"].map((count) => (
            <button
              key={count}
              type="button"
              aria-pressed={value === count}
              onClick={() => {
                onChange(count);
              }}
            >
              {count}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
