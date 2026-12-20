import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { z } from "zod";

import { deliveryProgressSchema } from "../shared/delivery.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import type { CatalogueSummary } from "../shared/catalogue-summary.ts";

type Destination = { siteId: string; storageLocationId: string };
const session = z.object({
  destination: z.object({ siteId: z.string(), storageLocationId: z.string() }).optional(),
  deliveryId: z.uuid(),
  supplier: z.string().max(160),
  acquiredAt: z.string(),
});
type Defaults = { acquiredAt: string; supplier: string };
type Delivery = Defaults & {
  deliveryId: string | undefined;
  destination?: Destination | undefined;
  remember: (id: string | undefined, destination: Destination, defaults?: Defaults) => void;
  start: () => void;
  finish: () => void;
  setDefaults: (defaults: Defaults) => void;
};
const empty = { acquiredAt: "", supplier: "" };
function noDelivery(): void {
  /* Standalone entry has no delivery to update. */
}
const DeliveryContext = createContext<Delivery>({
  ...empty,
  deliveryId: undefined,
  start: noDelivery,
  finish: noDelivery,
  setDefaults: noDelivery,
  remember: noDelivery,
});

export function useDelivery(): Delivery {
  return useContext(DeliveryContext);
}

function resume(key: string) {
  try {
    const result = session.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function DeliveryProvider({
  scope,
  children,
}: {
  readonly scope: string;
  readonly children: ReactNode;
}): ReactElement {
  const key = "booze:delivery:v1:" + encodeURIComponent(scope);
  const [current, setCurrent] = useState(() => resume(key));
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    try {
      if (current === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(current));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }, [current, key]);
  return (
    <DeliveryContext.Provider
      value={{
        ...(current ?? empty),
        deliveryId: current?.deliveryId,
        start() {
          setCurrent({ ...empty, deliveryId: crypto.randomUUID() });
        },
        finish() {
          setCurrent(null);
        },
        setDefaults(defaults) {
          setCurrent((value) =>
            value === null || value.deliveryId !== current?.deliveryId
              ? value
              : { ...value, ...defaults },
          );
        },
        remember(id, { siteId, storageLocationId }, defaults) {
          // A completion from a different delivery, or a superseded form,
          // must not rewind choices made while waiting for the server.
          setCurrent((value) => {
            if (value === null || value.deliveryId !== id || value !== current) return value;
            return { ...value, ...defaults, destination: { siteId, storageLocationId } };
          });
        },
      }}
    >
      {temporary && current !== null ? (
        <p role="alert">
          Delivery progress is only available until you reload. Saved bottles stay in inventory.
        </p>
      ) : null}
      {children}
    </DeliveryContext.Provider>
  );
}

export function DeliveryProgress({
  canWrite,
  getAuthHeaders,
  summary,
  onPhotos,
}: {
  readonly canWrite: boolean;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly summary: CatalogueSummary;
  readonly onPhotos: () => void;
}): ReactElement | null {
  const { deliveryId: currentId, acquiredAt, supplier, finish, setDefaults } = useDelivery();
  const deliveryId = canWrite ? currentId : undefined;
  const [result, setResult] = useState<z.infer<typeof deliveryProgressSchema> | null>(null);
  const [failedId, setFailedId] = useState<string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (deliveryId === undefined) return noDelivery;
    const abort = new AbortController();

    void (async () => {
      try {
        const response = await fetch("/api/deliveries/" + deliveryId, {
          headers: await getAuthHeaders(),
          signal: abort.signal,
        });
        if (!response.ok) throw new Error("Delivery read failed");
        const next = deliveryProgressSchema.parse(await response.json());
        if (next.deliveryId !== deliveryId) throw new Error("Wrong delivery");
        if (!abort.signal.aborted) {
          setResult(next);
          setFailedId(undefined);
        }
      } catch {
        if (!abort.signal.aborted) setFailedId(deliveryId);
      }
    })();
    return () => {
      abort.abort();
    };
  }, [getAuthHeaders, summary, deliveryId, attempt]);
  if (deliveryId === undefined) return null;
  const failed = failedId === deliveryId;
  const progress = !failed && result?.deliveryId === deliveryId ? result : null;
  return (
    <section className="delivery-progress" aria-label="Current delivery">
      <div className="card-title">
        <div>
          <strong>Current delivery</strong>
          {failed ? (
            <Button
              variant="ghost"
              label="Retry delivery totals"
              onClick={() => {
                retry((a) => a + 1);
              }}
            />
          ) : (
            <p role="status">
              {progress
                ? `${progress.added} added · ${progress.pending} photo sets pending · ${progress.putAway} to put away`
                : "Checking delivery…"}
            </p>
          )}
        </div>
        <Button variant="secondary" label="Finish delivery" onClick={finish} />
      </div>
      <details>
        <summary>
          Delivery details{supplier ? " · " + supplier : ""}
          {acquiredAt ? " · " + acquiredAt : ""}
        </summary>
        <p className="field-hint">
          Add one wine at a time. These defaults apply to the next wine. Finishing leaves saved
          bottles and unfinished photo reviews in the cellar.
        </p>
        <div className="field-row">
          <TextInput
            htmlName="deliverySupplier"
            label="Supplier"
            value={supplier}
            onChange={(value) => {
              setDefaults({ acquiredAt, supplier: value.slice(0, 160) });
            }}
          />
          <label>
            Acquired on
            <input
              type="date"
              value={acquiredAt}
              onChange={(event) => {
                setDefaults({ supplier, acquiredAt: event.target.value });
              }}
            />
          </label>
        </div>
      </details>
      {progress && progress.pending > 0 ? (
        <Button variant="ghost" label="View pending photos" onClick={onPhotos} />
      ) : null}
    </section>
  );
}
