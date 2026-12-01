import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DestructiveActionDialog } from "./DestructiveActionDialog.tsx";

describe("DestructiveActionDialog", () => {
  it("does not expose a closed destructive dialog to the accessibility tree", () => {
    render(
      <DestructiveActionDialog
        actionLabel="Delete location"
        description="This cannot be undone."
        failureMessage="Location was not deleted."
        isOpen={false}
        title="Delete this location?"
        onAction={async () => true}
        onOpenChange={(isOpen) => {
          void isOpen;
        }}
      />,
    );

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete location" })).not.toBeInTheDocument();
  });

  it.each(["unsuccessful", "rejected"])(
    "keeps %s action feedback inside the active alert dialog",
    async (outcome) => {
      const user = userEvent.setup();
      const onOpenChange = vi.fn();

      render(
        <DestructiveActionDialog
          actionLabel="Delete bottle"
          description="This cannot be undone."
          failureMessage="Bottle was not deleted. Try again."
          isOpen
          title="Delete this bottle?"
          onAction={async () => {
            if (outcome === "rejected") throw new Error("delete failed");
            return false;
          }}
          onOpenChange={(isOpen) => {
            onOpenChange(isOpen);
          }}
        />,
      );

      const dialog = screen.getByRole("alertdialog", { name: "Delete this bottle?" });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Delete bottle" }));

      expect(await screen.findByText("Bottle was not deleted. Try again.")).toBeVisible();
      expect(dialog).toContainElement(screen.getByRole("alert"));
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getByRole("alert").querySelector('[role="alert"], [aria-live]')).toBeNull();
      expect(onOpenChange).not.toHaveBeenCalledWith(false);
    },
  );

  it("blocks repeat activation and closes only after success", async () => {
    const user = userEvent.setup();
    let resolveAction: ((result: boolean) => void) | undefined;
    const onAction = vi.fn(
      async () =>
        new Promise<boolean>((resolve) => {
          resolveAction = resolve;
        }),
    );
    const onOpenChange = vi.fn();

    // A user can activate Delete before the browser paints the opening dialog.
    const openingFrames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(window, "requestAnimationFrame");
    try {
      requestFrame.mockImplementation((frame) => openingFrames.push(frame));
      render(
        <DestructiveActionDialog
          actionLabel="Delete site"
          description="This cannot be undone."
          failureMessage="Site was not deleted. Try again."
          isOpen
          title="Delete this site?"
          onAction={onAction}
          onOpenChange={(isOpen) => {
            onOpenChange(isOpen);
          }}
        />,
      );
    } finally {
      requestFrame.mockRestore();
    }

    const action = screen.getByRole("button", { name: "Delete site" });
    await user.dblClick(action);
    act(() => {
      for (const frame of openingFrames) frame(0);
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(action).toHaveAttribute("aria-busy", "true");
    expect(action).toHaveAttribute("aria-disabled", "true");
    expect(action).toHaveFocus();
    await user.keyboard("{Enter} ");
    await user.click(action);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    resolveAction?.(true);
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    // The owner has received the close request but still renders the dialog.
    await user.click(action);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores the result of a previous opening after the owner closes and reopens", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<boolean>();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const props = {
      actionLabel: "Delete bottle",
      description: "This cannot be undone.",
      failureMessage: "Bottle was not deleted.",
      title: "Delete this bottle?",
      onAction: async () => first.promise,
      onOpenChange,
    };
    const view = render(<DestructiveActionDialog {...props} isOpen />);
    await user.click(screen.getByRole("button", { name: "Delete bottle" }));
    view.rerender(<DestructiveActionDialog {...props} isOpen={false} />);
    view.rerender(<DestructiveActionDialog {...props} isOpen />);
    await act(async () => {
      first.resolve(true);
      await first.promise;
    });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("keeps keyboard focus cycling inside the active dialog", async () => {
    const user = userEvent.setup();
    render(
      <DestructiveActionDialog
        actionLabel="Delete capture"
        description="This cannot be undone."
        failureMessage="Capture was not deleted."
        isOpen
        title="Delete this capture?"
        onAction={async () => false}
        onOpenChange={(isOpen) => {
          void isOpen;
        }}
      />,
    );

    const cancel = screen.getByRole("button", { name: "Cancel" });
    const action = screen.getByRole("button", { name: "Delete capture" });
    await waitFor(() => {
      expect(cancel).toHaveFocus();
    });
    await user.tab({ shift: true });
    expect(action).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
  });

  it("restores focus to the section when a confirmed dialog closes after the next frames", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    function content(open: boolean) {
      return (
        <>
          <h2 id="sites" tabIndex={-1}>
            Sites
          </h2>
          <button type="button">Delete site</button>
          {open ? (
            <DestructiveActionDialog
              actionLabel="Confirm deletion"
              description="This cannot be undone."
              fallbackFocus={() => document.querySelector<HTMLHeadingElement>("#sites")}
              failureMessage="Site was not deleted."
              isOpen
              title="Delete this site?"
              onAction={async () => true}
              onOpenChange={onOpenChange}
            />
          ) : null}
        </>
      );
    }
    const view = render(content(false));
    screen.getByRole("button", { name: "Delete site" }).focus();
    view.rerender(content(true));
    await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // The owner can commit the requested close after the next pair of animation frames.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
    view.rerender(content(false));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Sites" })).toHaveFocus();
    });
  });

  it("restores safe focus when an animation frame runs before the failure commit", async () => {
    const user = userEvent.setup();
    let resolveAction: ((result: boolean) => void) | undefined;
    render(
      <DestructiveActionDialog
        actionLabel="Delete capture"
        description="This cannot be undone."
        failureMessage="Capture was not deleted."
        isOpen
        title="Delete this capture?"
        onAction={async () =>
          new Promise<boolean>((resolve) => {
            resolveAction = resolve;
          })
        }
        onOpenChange={vi.fn<(isOpen: boolean) => void>()}
      />,
    );
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await user.click(screen.getByRole("button", { name: "Delete capture" }));
    expect(cancel).toHaveAttribute("aria-disabled", "true");

    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
      frames.push(frame);
      return frames.length;
    });
    try {
      await act(async () => {
        resolveAction?.(false);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        // React has queued its state updates, but the disabled DOM has not committed yet.
        expect(cancel).toHaveAttribute("aria-disabled", "true");
        for (const frame of frames.splice(0)) frame(0);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Capture was not deleted.");
      expect(cancel).not.toHaveAttribute("aria-disabled", "true");
      expect(cancel).toBeEnabled();
      expect(cancel).toHaveFocus();
    } finally {
      requestFrame.mockRestore();
    }
  });
});
