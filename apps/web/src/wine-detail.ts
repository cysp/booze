import { wineDetailResponseSchema, type WineResource } from "../shared/wine-resources.ts";
import { fetchCatalogueDetail, type AuthHeadersProvider } from "./useReadPage.ts";
export type { WineResource } from "../shared/wine-resources.ts";

export async function loadWine(
  siteId: string,
  wineVintageId: string,
  getAuthHeaders: AuthHeadersProvider,
): Promise<WineResource> {
  const response = await fetchCatalogueDetail("/api/wines", wineVintageId, await getAuthHeaders());
  if (!response.ok) throw new Error("Wine unavailable");
  const { data } = wineDetailResponseSchema.parse(await response.json());
  if (data.id !== wineVintageId || data.siteId !== siteId)
    throw new Error("The requested wine could not be loaded.");
  return data;
}
