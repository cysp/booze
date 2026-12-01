// oxlint-disable import/max-dependencies -- Exercises durable launch across intake, HTTP, D1, and Workflow handoff.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { Hono } from "hono";
import { problemResponseForError } from "./api/http.ts";
import { userIdForClerkUser } from "./api/ids.ts";
import type { Bindings } from "./api/types.ts";
import { createBottleCapture } from "./capture-intake.ts";
import { ensureCaptureWorkflowStarted, reconcileCaptureWorkflows } from "./capture-start.ts";
import { beginCaptureWorkflow, createCaptureRun, updateCaptureRun } from "./capture-store.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { multipartBucket } from "./multipart-support.ts";
import { bottleCaptureRoutes } from "./routes/bottle-captures.ts";

const app = new Hono<{ Bindings: Bindings }>()
  .route("/", bottleCaptureRoutes)
  .onError(problemResponseForError);

function setup(
  start: (id: string) => Promise<void> = async () => {
    /* Successful launch fixture. */
  },
) {
  const sqlite = migratedDatabase();
  const userId = userIdForClerkUser("dev:tester");
  sqlite.prepare("INSERT INTO users(id,clerk_user_id) VALUES(?,'dev:tester')").run(userId);
  sqlite.exec("INSERT INTO sites(id,name) VALUES('site','Cellar')");
  sqlite
    .prepare("INSERT INTO site_memberships(site_id,user_id,role) VALUES('site',?,'owner')")
    .run(userId);
  const storage = multipartBucket();
  const d1 = asD1(sqlite);
  const input = {
    bucket: storage.bucket,
    database: createD1Client(d1),
    operationId: crypto.randomUUID(),
    files: [new File(["photo"], "label.jpg", { type: "image/jpeg" })],
    siteId: "site",
    userId,
    quantity: 1,
    storageLocationId: null,
    positionHint: null,
  };
  const launches: string[] = [];
  async function launch(id: string) {
    launches.push(id);
    await start(id);
    return { id };
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The route fixture implements the Workflow creation operations under test.
  const bindings = {
    DB: d1,
    IMAGE_BUCKET: storage.bucket,
    BOTTLE_CAPTURE_WORKFLOW: {
      async create({ id }: { readonly id: string }) {
        return launch(id);
      },
      async createBatch({ instances }: { readonly instances: readonly { readonly id: string }[] }) {
        return {
          created: await Promise.all(instances.map(async ({ id }) => launch(id))),
          errors: [],
        };
      },
    },
  } as unknown as Bindings;
  async function submit() {
    const body = new FormData();
    body.set("operationId", input.operationId);
    body.set("siteId", "site");
    body.set("quantity", "1");
    for (const file of input.files) body.append("images", file);
    return app.request(
      "http://localhost/additions/bottle-captures",
      { method: "POST", headers: { "x-dev-user": "tester" }, body },
      bindings,
    );
  }
  return { sqlite, d1, input, bindings, launches, submit, ...storage };
}

await describe("durable capture launch intent", async () => {
  await it("launches a queued receipt replay after the intake request died before handoff", async () => {
    const fixture = setup();
    const saved = await createBottleCapture(fixture.input);
    assert.equal(saved.status, "queued");
    assert.deepEqual(fixture.launches, []);
    const replay = await fixture.submit();
    assert.equal(replay.status, 201, await replay.clone().text());
    assert.deepEqual(fixture.launches, [saved.captureId]);
    assert.equal(fixture.objects.size, 1);
    assert.equal(fixture.counts.completed, 1);
  });

  await it("retains the queued owner when the Workflow create acknowledgement is unknown", async () => {
    const fixture = setup(async () => {
      throw new Error("Create acknowledgement lost");
    });
    const response = await fixture.submit();
    assert.equal(response.status, 201, await response.clone().text());
    const capture = fixture.sqlite
      .prepare("SELECT id,status,workflow_instance_id,error_message FROM bottle_captures")
      .get();
    assert.equal(capture?.["status"], "queued");
    assert.equal(capture["workflow_instance_id"], capture["id"]);
    assert.match(String(capture["error_message"]), /automatically/iu);
  });

  await it("ensures an already queued retry without allocating another owner", async () => {
    const fixture = setup();
    const saved = await createBottleCapture(fixture.input);
    const response = await app.request(
      `http://localhost/bottle-captures/${saved.captureId}/retry`,
      { method: "POST", headers: { "x-dev-user": "tester" } },
      fixture.bindings,
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(fixture.launches, [saved.captureId]);
    assert.equal(
      fixture.sqlite.prepare("SELECT workflow_instance_id FROM bottle_captures").get()?.[
        "workflow_instance_id"
      ],
      saved.captureId,
    );
  });

  await it("recognizes only the documented existing-instance code after an unknown acknowledgement", async (context) => {
    context.mock.method(console, "error", () => {
      /* Expected injected platform failures. */
    });
    for (const code of [10405, 10415, 99999]) {
      const fixture = setup();
      const saved = await createBottleCapture(fixture.input);
      const result = await ensureCaptureWorkflowStarted({
        captureId: saved.captureId,
        database: fixture.input.database,
        workflow: batchBinding(async () => ({
          created: [],
          errors: [
            {
              index: 0,
              id: saved.captureId,
              code,
              message: "An instance with this ID already exists.",
            },
          ],
        })),
      });
      assert.equal(result.errorMessage === undefined, code === 10405);
      assert.equal(
        fixture.sqlite.prepare("SELECT status FROM bottle_captures").get()?.["status"],
        "queued",
      );
    }
  });

  for (const terminal of ["errored", "terminated", "complete"] as const) {
    await it(`allows retry when the existing Workflow is ${terminal} but D1 is still queued`, async () => {
      const fixture = setup();
      const saved = await createBottleCapture(fixture.input);
      await ensureCaptureWorkflowStarted({
        captureId: saved.captureId,
        database: fixture.input.database,
        workflow: batchBinding(
          async () => ({
            created: [],
            errors: [{ index: 0, id: saved.captureId, code: 10405, message: "exists" }],
          }),
          () => terminal,
        ),
      });
      assert.equal(
        fixture.sqlite.prepare("SELECT status FROM bottle_captures").get()?.["status"],
        "failed",
      );
      const retry = await app.request(
        `http://localhost/bottle-captures/${saved.captureId}/retry`,
        { method: "POST", headers: { "x-dev-user": "tester" } },
        fixture.bindings,
      );
      assert.equal(retry.status, 200);
      assert.equal(fixture.launches.length, 1);
      assert.notEqual(fixture.launches[0], saved.captureId);
    });
  }

  await it("recovers an ended extraction and allows a deliberate retry of the same capture", async () => {
    const fixture = setup();
    const { database } = fixture.input;
    const { captureId } = await createBottleCapture(fixture.input);
    const owner = { database, captureId, workflowInstanceId: captureId };
    assert.ok(await beginCaptureWorkflow(owner));
    const runId = `run_${captureId}`;
    assert.ok(await createCaptureRun({ ...owner, runId }));
    fixture.sqlite.exec("UPDATE bottle_captures SET updated_at = '2000-01-01 00:00:00'");
    await reconcileCaptureWorkflows({
      database,
      workflow: batchBinding(
        async () => assert.fail("Extraction already started"),
        () => "terminated",
      ),
    });
    const retry = await app.request(
      `http://localhost/bottle-captures/${captureId}/retry`,
      { method: "POST", headers: { "x-dev-user": "tester" } },
      fixture.bindings,
    );
    assert.equal(retry.status, 200, await retry.clone().text());
    assert.equal(fixture.launches.length, 1);
    assert.notEqual(fixture.launches[0], captureId);
    const run = fixture.sqlite
      .prepare("SELECT status,completed_at FROM bottle_capture_runs WHERE id=?")
      .get(runId);
    assert.equal(run?.["status"], "failed");
    assert.equal(typeof run["completed_at"], "string");
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS n FROM bottles").get()?.["n"], 0);
  });

  await it("restores a durable review only if it belongs to the ended extraction", async () => {
    for (const sameOwner of [true, false]) {
      const fixture = setup();
      const { database } = fixture.input;
      const { captureId } = await createBottleCapture(fixture.input);
      const owner = { database, captureId, workflowInstanceId: captureId };
      assert.ok(await beginCaptureWorkflow(owner));
      const run = await createCaptureRun({ ...owner, runId: `run_${captureId}` });
      assert.ok(run);
      fixture.sqlite
        .prepare(
          "UPDATE bottle_capture_runs SET status='needs_review', import_candidate_json=? WHERE id=?",
        )
        .run('{"wine":{"designation":"Saved review"}}', run.runId);
      const expectedOwner = sameOwner ? captureId : "next-owner";
      fixture.sqlite
        .prepare(
          "UPDATE bottle_captures SET workflow_instance_id=?, updated_at='2000-01-01 00:00:00' WHERE id=?",
        )
        .run(expectedOwner, captureId);
      await reconcileCaptureWorkflows({
        database,
        workflow: batchBinding(
          async () => assert.fail("Extraction already started"),
          (id) => {
            assert.equal(id, expectedOwner);
            return "complete";
          },
        ),
      });
      assert.equal(
        fixture.sqlite.prepare("SELECT status FROM bottle_captures WHERE id=?").get(captureId)?.[
          "status"
        ],
        sameOwner ? "needs_review" : "failed",
      );
      const saved = fixture.sqlite
        .prepare("SELECT status, import_candidate_json FROM bottle_capture_runs WHERE id=?")
        .get(run.runId);
      assert.equal(saved?.["status"], "needs_review");
      assert.equal(saved["import_candidate_json"], '{"wine":{"designation":"Saved review"}}');
    }
  });

  await it("recovers a saved failure diagnostic only for its own extraction", async () => {
    const diagnostic = "Label extraction failed because the image could not be decoded.";
    const fallback =
      "Extraction ended before it finished processing this capture. Retry extraction.";
    for (const sameOwner of [true, false]) {
      const fixture = setup();
      const { database } = fixture.input;
      const { captureId } = await createBottleCapture(fixture.input);
      const owner = { database, captureId, workflowInstanceId: captureId };
      assert.ok(await beginCaptureWorkflow(owner));
      const runId = `run_${captureId}`;
      assert.ok(await createCaptureRun({ ...owner, runId }));
      assert.ok(
        await updateCaptureRun({ database, runId, status: "failed", errorMessage: diagnostic }),
      );
      fixture.sqlite
        .prepare(
          "UPDATE bottle_captures SET workflow_instance_id=?, updated_at='2000-01-01 00:00:00' WHERE id=?",
        )
        .run(sameOwner ? captureId : "next-owner", captureId);
      await reconcileCaptureWorkflows({
        database,
        workflow: batchBinding(
          async () => assert.fail("Extraction already started"),
          () => "errored",
        ),
      });
      const capture = fixture.sqlite
        .prepare("SELECT status,error_message FROM bottle_captures WHERE id=?")
        .get(captureId);
      assert.equal(capture?.["status"], "failed");
      assert.equal(capture["error_message"], sameOwner ? diagnostic : fallback);
    }
  });

  await it("leaves active, unknown and replaced owners alone and keeps a concurrent review", async () => {
    const fixture = setup();
    const owners = ["running", "paused", "unknown", "replaced", "reviewed", "recent"];
    const insert = fixture.sqlite
      .prepare(`INSERT INTO bottle_captures(id,site_id,user_id,status,workflow_instance_id,updated_at)
      VALUES(?,'site',?,'extracting',?,coalesce(?,CURRENT_TIMESTAMP))`);
    for (const id of owners)
      insert.run(id, fixture.input.userId, id, id === "recent" ? null : "2000-01-01 00:00:00");
    const inspected: string[] = [];
    await reconcileCaptureWorkflows({
      database: fixture.input.database,
      workflow: batchBinding(
        async () => assert.fail("Extraction already started"),
        (id) => {
          inspected.push(id);
          if (id === "running" || id === "paused" || id === "unknown") return id;
          if (id === "reviewed")
            fixture.sqlite.exec(
              "UPDATE bottle_captures SET status='needs_review' WHERE id='reviewed'",
            );
          if (id === "replaced")
            fixture.sqlite.exec(
              "UPDATE bottle_captures SET workflow_instance_id='replacement' WHERE id='replaced'",
            );
          return "errored";
        },
      ),
    });
    assert.deepEqual(inspected.toSorted(), owners.filter((id) => id !== "recent").toSorted());
    for (const id of owners) {
      const capture = fixture.sqlite
        .prepare("SELECT status,workflow_instance_id FROM bottle_captures WHERE id=?")
        .get(id);
      assert.equal(capture?.["status"], id === "reviewed" ? "needs_review" : "extracting");
      assert.equal(capture["workflow_instance_id"], id === "replaced" ? "replacement" : id);
    }
  });

  await it("keeps one Workflow ID when replay and maintenance overlap", async () => {
    const fixture = setup();
    const saved = await createBottleCapture(fixture.input);
    const instances = new Set<string>();
    const workflow = batchBinding(async ({ instances: requested }) => {
      const id = requested[0]?.id;
      assert.ok(id !== undefined);
      if (instances.has(id))
        return { created: [], errors: [{ index: 0, id, code: 10405, message: "exists" }] };
      instances.add(id);
      return { created: [{ id }], errors: [] };
    });
    await Promise.all([
      ensureCaptureWorkflowStarted({
        captureId: saved.captureId,
        database: fixture.input.database,
        workflow,
      }),
      reconcileCaptureWorkflows({ database: fixture.input.database, workflow }),
    ]);
    assert.deepEqual([...instances], [saved.captureId]);
  });

  await it("bounds maintenance and rotates unavailable owners so later captures get a turn", async (context) => {
    context.mock.method(console, "error", () => {
      /* Expected injected platform failures. */
    });
    const fixture = setup();
    const checks: string[] = [];
    const launches: string[] = [];
    const workflow = batchBinding(
      async ({ instances }) => {
        const id = instances[0]?.id;
        assert.ok(id !== undefined);
        launches.push(id);
        throw new Error("Launch unavailable");
      },
      (id) => {
        checks.push(id);
        throw new Error("Status unavailable");
      },
    );
    for (let index = 0; index < 140; index += 1) {
      fixture.sqlite
        .prepare(`INSERT INTO bottle_captures(id,site_id,user_id,status,workflow_instance_id,updated_at)
        VALUES (?,'site',?,?,?,'2000-01-01 00:00:00')`)
        .run(
          `capture_${index.toString().padStart(3, "0")}`,
          fixture.input.userId,
          index >= 70 && index < 130 ? "extracting" : "queued",
          `owner_${index}`,
        );
    }
    const pass = { database: fixture.input.database, workflow };
    await reconcileCaptureWorkflows(pass);
    assert.equal(launches.length, 50);
    assert.equal(checks.length, 0);
    await reconcileCaptureWorkflows(pass);
    assert.equal(new Set(launches).size, 70);
    assert.equal(checks.length, 30);
    await reconcileCaptureWorkflows(pass);
    assert.equal(new Set(launches).size, 80);
    assert.equal(new Set(checks).size, 60);
    assert.equal(
      fixture.sqlite
        .prepare("SELECT count(*) AS n FROM bottle_captures WHERE status='extracting'")
        .get()?.["n"],
      60,
    );
    assert.equal(
      fixture.sqlite
        .prepare("SELECT count(*) AS n FROM bottle_captures WHERE status='queued'")
        .get()?.["n"],
      80,
    );
  });

  await it("does not relaunch completed or historical importing records during maintenance", async () => {
    const fixture = setup();
    for (const status of [
      "needs_review",
      "failed",
      "imported",
      "importing",
      "uploading",
      "upload_failed",
    ]) {
      fixture.sqlite
        .prepare(`INSERT INTO bottle_captures(id,site_id,user_id,status,workflow_instance_id)
        VALUES (?,'site',?,?,?)`)
        .run(status, fixture.input.userId, status, `${status}_owner`);
    }
    await reconcileCaptureWorkflows({
      database: fixture.input.database,
      workflow: fixture.bindings.BOTTLE_CAPTURE_WORKFLOW,
    });
    assert.deepEqual(fixture.launches, []);
  });

  await it("uses a platform-safe new owner while preserving an opaque historical capture ID", async () => {
    const fixture = setup();
    const id = " legacy/capture 🍷 ";
    fixture.sqlite
      .prepare("INSERT INTO bottle_captures(id,site_id,user_id,status) VALUES(?,'site',?,'failed')")
      .run(id, fixture.input.userId);
    const response = await app.request(
      `http://localhost/bottle-captures/${encodeURIComponent(id)}/retry`,
      { method: "POST", headers: { "x-dev-user": "tester" } },
      fixture.bindings,
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(fixture.sqlite.prepare("SELECT id FROM bottle_captures").get()?.["id"], id);
    assert.match(fixture.launches[0] ?? "", /^[0-9a-f-]{36}$/u);
  });

  await it("retries a settled capture by body ID and permits deletion only after processing settles", async (context) => {
    const { sqlite, input, launches, bindings } = setup();
    context.after(() => {
      sqlite.close();
    });
    const id = "..";
    sqlite
      .prepare("INSERT INTO bottle_captures(id,site_id,user_id,status) VALUES(?,'site',?,'failed')")
      .run(id, input.userId);
    const request = async (action: string) =>
      app.request(
        "http://localhost/bottle-captures/" + action,
        {
          method: "POST",
          headers: { "x-dev-user": "tester", "content-type": "application/json" },
          body: JSON.stringify({ id }),
        },
        bindings,
      );
    assert.equal((await request("retry")).status, 200);
    assert.equal(launches.length, 1);
    assert.equal((await request("delete")).status, 409);
    sqlite.prepare("UPDATE bottle_captures SET status='failed' WHERE id=?").run(id);
    assert.equal((await request("delete")).status, 204);
    assert.equal(sqlite.prepare("SELECT id FROM bottle_captures WHERE id=?").get(id), undefined);
  });

  await it("rejects a stale retry snapshot when saved corrections change before reservation", async () => {
    const fixture = setup();
    fixture.sqlite
      .prepare(
        "INSERT INTO bottle_captures(id,site_id,user_id,status,workflow_instance_id) VALUES('capture','site',?,'needs_review','old')",
      )
      .run(fixture.input.userId);
    const batch = fixture.d1.batch.bind(fixture.d1);
    fixture.d1.batch = async (statements) => {
      fixture.sqlite.exec(
        "UPDATE bottle_captures SET review_revision=1,review_candidate_json='{}'",
      );
      return batch(statements);
    };
    const response = await app.request(
      "http://localhost/bottle-captures/capture/retry",
      { method: "POST", headers: { "x-dev-user": "tester" } },
      fixture.bindings,
    );
    assert.equal(response.status, 409);
    assert.equal(
      fixture.sqlite.prepare("SELECT workflow_instance_id FROM bottle_captures").get()?.[
        "workflow_instance_id"
      ],
      "old",
    );
    assert.deepEqual(fixture.launches, []);
  });

  await it("finishes a retry whose owner reservation committed but lost its D1 acknowledgement", async () => {
    for (const continuation of ["retry", "maintenance"]) {
      const fixture = setup();
      fixture.sqlite
        .prepare(`INSERT INTO bottle_captures(id,site_id,user_id,status,workflow_instance_id)
        VALUES('capture','site',?,'failed','old')`)
        .run(fixture.input.userId);
      const batch = fixture.d1.batch.bind(fixture.d1);
      let first = true;
      fixture.d1.batch = async <T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
        const result = await batch<T>(statements);
        if (first) {
          first = false;
          throw new Error("Reservation committed; D1 acknowledgement lost");
        }
        return result;
      };
      const interrupted = await app.request(
        "http://localhost/bottle-captures/capture/retry",
        { method: "POST", headers: { "x-dev-user": "tester" } },
        fixture.bindings,
      );
      assert.equal(interrupted.status, 500);
      const capture = fixture.sqlite
        .prepare("SELECT status,workflow_instance_id FROM bottle_captures")
        .get();
      assert.equal(capture?.["status"], "queued");
      const owner = capture["workflow_instance_id"];
      assert.notEqual(owner, "old");
      assert.deepEqual(fixture.launches, []);
      if (continuation === "retry") {
        const response = await app.request(
          "http://localhost/bottle-captures/capture/retry",
          { method: "POST", headers: { "x-dev-user": "tester" } },
          fixture.bindings,
        );
        assert.equal(response.status, 200);
      } else {
        await reconcileCaptureWorkflows({
          database: fixture.input.database,
          workflow: fixture.bindings.BOTTLE_CAPTURE_WORKFLOW,
        });
      }
      assert.deepEqual(fixture.launches, [owner]);
      assert.equal(
        fixture.sqlite.prepare("SELECT workflow_instance_id FROM bottle_captures").get()?.[
          "workflow_instance_id"
        ],
        owner,
      );
    }
  });
});

function batchBinding(
  createBatch: (input: {
    readonly instances: readonly { readonly id?: string }[];
  }) => Promise<unknown>,
  getStatus: (id: string) => InstanceStatus["status"] = () => "running",
): Pick<Workflow, "createBatch" | "get"> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fixture returns the documented object-form Workflow createBatch results.
  return {
    createBatch,
    get: async (id: string) => ({ status: async () => ({ status: getStatus(id) }) }),
  } as unknown as Pick<Workflow, "createBatch" | "get">;
}
