import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

export async function enabledButton(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const button = screen.getByRole("button", { name });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-disabled", "true");
    return button;
  });
}
