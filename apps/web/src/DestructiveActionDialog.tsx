import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useEffect, useId, useRef, useState, type ReactElement, type RefObject } from "react";

export type DestructiveActionDialogProps = {
  readonly actionLabel: string;
  readonly description: string;
  readonly fallbackFocus?: () => HTMLElement | null;
  readonly failureMessage: string;
  readonly isOpen: boolean;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly title: string;
  readonly onAction: () => Promise<boolean>;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly onSuccess?: () => void;
};

type DialogAction =
  | { readonly status: "ready" | "pending" | "failed" }
  | { readonly status: "closing"; readonly afterClose: () => void };

export function DestructiveActionDialog(props: DestructiveActionDialogProps): ReactElement {
  return props.isOpen ? <OpenDestructiveActionDialog {...props} /> : <></>;
}

function OpenDestructiveActionDialog({
  actionLabel,
  description,
  fallbackFocus,
  failureMessage,
  returnFocusRef,
  title,
  onAction,
  onOpenChange,
  onSuccess,
}: DestructiveActionDialogProps): ReactElement {
  const action = useRef<DialogAction>({ status: "ready" });
  const [status, setStatus] = useState(action.current.status);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const fallbackReturnFocusRef = useRef<HTMLElement | null>(null);
  const descriptionId = useId();

  function transition(next: DialogAction): void {
    action.current = next;
    setStatus(next.status);
  }

  useEffect(() => {
    const activeElement = document.activeElement;
    if (
      returnFocusRef === undefined &&
      fallbackReturnFocusRef.current === null &&
      activeElement instanceof HTMLElement &&
      activeElement !== confirmRef.current &&
      activeElement !== cancelRef.current
    ) {
      fallbackReturnFocusRef.current = activeElement;
    }
    cancelRef.current?.focus();
    const trapFocus = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Tab") {
        return;
      }
      if (event.shiftKey && document.activeElement === cancelRef.current) {
        event.preventDefault();
        confirmRef.current?.focus();
      } else if (!event.shiftKey && document.activeElement === confirmRef.current) {
        event.preventDefault();
        cancelRef.current?.focus();
      }
    };
    const containFocus = (event: FocusEvent): void => {
      if (event.target !== cancelRef.current && event.target !== confirmRef.current) {
        cancelRef.current?.focus();
      }
    };
    document.addEventListener("keydown", trapFocus);
    document.addEventListener("focusin", containFocus);
    return () => {
      document.removeEventListener("keydown", trapFocus);
      document.removeEventListener("focusin", containFocus);
      // The owner has committed the close and the modal no longer traps focus.
      const previous = action.current;
      action.current = { status: "ready" };
      if (previous.status === "closing") previous.afterClose();
    };
  }, []);

  useEffect(() => {
    // Focus only after React has committed the enabled recovery control.
    if (status === "failed") cancelRef.current?.focus();
  }, [status]);

  async function runAction(): Promise<void> {
    if (action.current.status === "pending" || action.current.status === "closing") return;
    const request = { status: "pending" } as const;
    transition(request);
    let confirmed = false;
    try {
      confirmed = await onAction();
    } catch {
      // A rejected action can be retried in the same dialog.
    }
    if (action.current !== request) return;
    if (confirmed) closeAndRestoreFocus("confirmed");
    else transition({ status: "failed" });
  }

  function changeOpen(nextIsOpen: boolean): void {
    if (action.current.status === "pending" || action.current.status === "closing") return;
    if (nextIsOpen) onOpenChange(true);
    else closeAndRestoreFocus("cancelled");
  }

  function closeAndRestoreFocus(outcome: "confirmed" | "cancelled"): void {
    function afterClose(): void {
      const trigger = returnFocusRef?.current ?? fallbackReturnFocusRef.current;
      const connectedTrigger = trigger?.isConnected === true ? trigger : null;
      const fallback = fallbackFocus?.();
      // A committed deletion can leave its trigger mounted until the next catalogue render.
      const target =
        outcome === "confirmed" ? (fallback ?? connectedTrigger) : (connectedTrigger ?? fallback);
      target?.focus();
      if (outcome === "confirmed") onSuccess?.();
    }
    transition({ status: "closing", afterClose });
    onOpenChange(false);
  }

  return (
    <Dialog
      aria-describedby={descriptionId}
      aria-label={title}
      isOpen
      purpose="form"
      role="alertdialog"
      width={440}
      onOpenChange={changeOpen}
    >
      <DialogHeader title={title} />
      <div className="destructive-dialog-content">
        <p className="field-hint" id={descriptionId}>
          {description}
        </p>
        {status === "failed" ? <Banner role="alert" status="error" title={failureMessage} /> : null}
        <div className="dialog-actions">
          <Button
            ref={cancelRef}
            isDisabled={status === "pending" || status === "closing"}
            label="Cancel"
            variant="ghost"
            onClick={() => {
              changeOpen(false);
            }}
          />
          <Button
            ref={confirmRef}
            isLoading={status === "pending"}
            isDisabled={status === "closing"}
            label={actionLabel}
            variant="destructive"
            onClick={() => {
              void runAction();
            }}
          />
        </div>
      </div>
    </Dialog>
  );
}
