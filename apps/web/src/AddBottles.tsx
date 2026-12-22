import { Button } from "@astryxdesign/core/Button";
import type { ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";

export function AddBottles({
  onClick,
  continuing = false,
}: {
  readonly continuing?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <Button
      id="add-bottle-trigger"
      label={continuing ? "Add another" : "Add bottles"}
      icon={<CellarIcon name="plus" />}
      variant="primary"
      onClick={onClick}
    />
  );
}
