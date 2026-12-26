import { bindings, defineConfig, exports as workerExports, triggers } from "cf/config";

const worker = "booze";
const workflow = "booze-cellar-readings";

// oxlint-disable import/no-default-export -- Cloudflare loads the default project configuration.
export default defineConfig({
  worker: {
    name: worker,
    compatibilityDate: "2026-12-10",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./worker/index.ts",
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
      },
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/healthz", "/mcp", "/.well-known/*"],
    },
    domains: ["booze.chikachow.org"],
    triggers: [triggers.scheduled({ schedule: "9 * * * *" })],
    env: {
      AI_GATEWAY_URL: bindings.text(
        "https://gateway.ai.cloudflare.com/v1/4e7d0e9ce74b7a6ea034ccedc67ead45/chikachow/openrouter/v1/chat/completions",
      ),
      CLERK_SECRET_KEY: bindings.secret(),
      CELLAR_OWNER_SUBJECT: bindings.secret(),
      CELLAR_SITE_ID: bindings.secret(),
      CF_AIG_TOKEN: bindings.secret(),
      DB: bindings.d1({
        name: "booze",
        id: "695e2162-ebcd-4231-ab56-63d3f619753d",
      }),
      IMAGE_BUCKET: bindings.r2({ name: "booze-images" }),
      CELLAR_READING_WORKFLOW: bindings.workflow({
        name: workflow,
        worker,
        exportName: "CellarReadingWorkflow",
      }),
      IMAGES: bindings.images({}),
      PROGRAMS: bindings.rateLimit({
        namespace: "20261223",
        simple: { limit: 20, period: 60 },
      }),
      CELLAR_LOADER: bindings.workerLoader(),
    },
    exports: {
      CellarReadingWorkflow: workerExports.workflow({ name: workflow }),
    },
  },
});
