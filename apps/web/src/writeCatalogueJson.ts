export async function writeCatalogueJson(
  path: string,
  method: "PATCH" | "POST",
  headers: Record<string, string>,
  payload: object,
): Promise<Response> {
  return fetch(path, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}
