import { Button } from "@astryxdesign/core/Button";
import { useEffect, useRef, type ReactElement } from "react";
import type { StockController } from "./useStockController.ts";

export function StockFeedback({
  stock,
}: {
  readonly stock: StockController | undefined;
}): ReactElement | null {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) notice.current?.focus();
  }, [stock?.feedback]);
  if (!stock || !stock.feedback) return null;
  const { message, failed, retry, undo, resumeRack } = stock.feedback;
  return (
    <div className="stock-feedback" ref={notice} tabIndex={-1}>
      <span role={failed === true ? "alert" : "status"}>{message}</span>
      {retry ? (
        <Button
          label="Retry stock change"
          onClick={() => {
            void stock.send(retry);
          }}
        />
      ) : (
        <>
          {resumeRack === undefined ? null : (
            <Button
              label="Resume count"
              variant="ghost"
              onClick={() => {
                stock.resumeRack?.(resumeRack);
              }}
            />
          )}
          {stock.feedback.receiptId === undefined ? null : (
            <Button
              label="Review receipt"
              variant="ghost"
              onClick={() => {
                stock.reviewReceipt?.(stock.feedback?.receiptId);
              }}
            />
          )}
          {undo ? (
            <Button
              label="Undo"
              isDisabled={stock.blocked}
              onClick={() => {
                void stock.send(undo);
              }}
            />
          ) : null}
          <button
            className="dismiss-stock"
            type="button"
            aria-label="Dismiss"
            onClick={stock.dismiss}
          >
            ×
          </button>
        </>
      )}
    </div>
  );
}
