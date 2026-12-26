import { Miniflare, type MiniflareWorkerConfig } from "miniflare";
import path from "node:path";
import project from "../cloudflare.config.ts";
import { localId } from "./local-d1.ts";

// Share only runtime settings with the application. No live bindings or dev registry.
export function localWorker(
  state: string,
  config: Pick<MiniflareWorkerConfig, "name" | "manifest" | "assets" | "exports" | "env">,
): Miniflare {
  return new Miniflare({
    host: "127.0.0.1",
    port: 0,
    cf: false,
    enableDevRegistry: false,
    resourcePersistencePath: path.join(state, "v3"),
    workers: [
      {
        config: {
          ...config,
          compatibilityDate: project.worker.compatibilityDate,
          compatibilityFlags: project.worker.compatibilityFlags,
          env: {
            ...config.env,
            DB: { type: "d1", id: localId },
            IMAGE_BUCKET: { type: "r2", name: "synthetic-labels" },
          },
        },
      },
    ],
  });
}
