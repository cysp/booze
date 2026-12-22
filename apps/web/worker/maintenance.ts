export const maintenanceKey = "maintenance/closed";

// One out-of-band marker shared across deployments. No cached decision,
// HTTP toggle or bypass header. Already admitted work still has to drain.
export async function maintenance(bucket: R2Bucket): Promise<boolean> {
  try {
    return (await bucket.head(maintenanceKey)) !== null;
  } catch {
    return true;
  }
}

export async function requireOpen(bucket: R2Bucket): Promise<void> {
  if (await maintenance(bucket)) throw new Error("Cellar maintenance");
}

export function unavailable(): Response {
  return Response.json(
    { error: "maintenance", message: "Cellar maintenance. Retry after reopening." },
    {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "60" },
    },
  );
}
