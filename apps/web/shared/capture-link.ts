export type CaptureLink = { readonly id: string; readonly revision: number };

const prefix = "#capture?";

export function captureConfirmationUrl(base: string, id: string, revision: number): string {
  const url = new URL("/?area=captures", base);
  url.hash = prefix + new URLSearchParams({ id, revision: String(revision) }).toString();
  return url.href;
}

export function captureLinkFromHash(hash: string): CaptureLink | undefined {
  if (!hash.startsWith(prefix)) return undefined;
  const parameters = new URLSearchParams(hash.slice(prefix.length));
  const id = parameters.get("id");
  const revision = parameters.get("revision");
  if (
    id === null ||
    id === "" ||
    revision === null ||
    !/^\d+$/u.test(revision) ||
    !Number.isSafeInteger(Number(revision))
  )
    return undefined;
  return { id, revision: Number(revision) };
}
