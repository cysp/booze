import { useCallback, useEffect, useRef } from "react";

export function useReturnFocus(
  isOpen: boolean,
  fallbackSelector: string,
): (trigger?: HTMLElement | null) => void {
  const targets = useRef<readonly (HTMLElement | null)[]>([]);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (wasOpenRef.current && !isOpen) {
      const target = targets.current.find((element) => element?.isConnected === true);
      (target ?? document.querySelector<HTMLElement>(fallbackSelector))?.focus();
      targets.current = [];
    }
    wasOpenRef.current = isOpen;
  }, [fallbackSelector, isOpen]);

  return useCallback((trigger = focusedHTMLElement()) => {
    targets.current = [trigger, trigger?.closest<HTMLElement>("[data-return-focus]") ?? null];
  }, []);
}

function focusedHTMLElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}
