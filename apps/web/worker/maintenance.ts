export const maintenanceKey = "maintenance/closed";

// One out-of-band marker shared across deployments. No cached decision,
// HTTP toggle or bypass header. Already admitted work still has to drain.
export async function maintenanceMode(bucket: R2Bucket): Promise<"open" | "closed" | "verify"> {
  try {
    const marker = await bucket.head(maintenanceKey);
    if (marker === null) return "open";
    // Replace the marker in place. Older releases stay closed throughout.
    return marker.size === 0 && marker.customMetadata?.["mode"] === "verify" ? "verify" : "closed";
  } catch {
    return "closed";
  }
}

export async function requireOpen(bucket: R2Bucket): Promise<void> {
  if ((await maintenanceMode(bucket)) !== "open") throw new Error("Cellar maintenance");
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
