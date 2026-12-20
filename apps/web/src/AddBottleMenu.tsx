import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import type { ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";

export function AddBottleMenu({
  onAddBottle,
  onPhotograph,
}: {
  readonly onAddBottle: () => void;
  readonly onPhotograph: () => void;
}): ReactElement {
  return (
    <DropdownMenu
      alignment="end"
      button={{
        id: "add-bottle-trigger",
        label: "Add bottle",
        icon: <CellarIcon name="plus" />,
        variant: "primary",
      }}
      hasChevron={false}
      items={[
        {
          label: "Find or enter a wine",
          description: "Search or enter details manually",
          icon: <CellarIcon name="plus" />,
          onClick: onAddBottle,
        },
        {
          label: "Photograph labels",
          description: "Review photos before adding",
          icon: <CellarIcon name="camera" />,
          onClick: onPhotograph,
        },
      ]}
    />
  );
}
