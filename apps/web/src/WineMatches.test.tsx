import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WineMatch } from "../shared/wine-matches.ts";
import { useWineMatches, WineMatches as Results } from "./WineMatches.tsx";
import type { ComponentProps } from "react";

function WineMatches({
  siteId,
  excludedId,
  ...props
}: Omit<ComponentProps<typeof Results>, "lookup"> & { siteId: string; excludedId?: string }) {
  const lookup = useWineMatches(siteId, props.wine, props.getAuthHeaders, { excludedId });
  return <Results {...props} lookup={lookup} />;
}

const match = {
  siteId: "home",
  wineVintageId: "first",
  wineryName: "Rikard",
  brandName: null,
  designation: null,
  appellation: null,
  displayName: "Rikard Shiraz",
  vintageYear: 2022,
  vintageLabel: "2022",
  vintageStatus: "year",
  region: "Orange",
  grapeVarieties: ["Shiraz"],
  matchedFields: ["wineryName", "grapeVarieties"],
} satisfies WineMatch;
const auth = async () => ({ authorization: "Bearer token" });
const wine = { wineryName: "Rikard", grapeVarieties: ["Shiraz"] };
const props = {
  siteId: "home",
  wine,
  getAuthHeaders: auth,
  disabled: false,
  onSelect: vi.fn<() => void>(),
};

beforeEach(() => {
  vi.useFakeTimers();
  props.onSelect.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: [match] })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

it("waits for a usable identity and debounces only the authenticated identity read", async () => {
  const { rerender } = render(<WineMatches {...props} siteId="" />);
  await settle();
  rerender(<WineMatches {...props} wine={{ wineryName: "Rikard" }} />);
  await settle();
  rerender(<WineMatches {...props} wine={{ ...wine, vintageStatus: "year", vintageYear: 20 }} />);
  await settle();
  expect(fetch).not.toHaveBeenCalled();
  rerender(<WineMatches {...props} wine={{ ...wine, grapeVarieties: ["Sh"] }} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120);
  });
  rerender(
    <WineMatches
      {...props}
      wine={{
        ...wine,
        wineryName: " Rikard ",
        grapeVarieties: ["", "Shiraz"],
        notes: "private",
        alcoholPercent: Number.NaN,
      }}
    />,
  );
  expect(fetch).not.toHaveBeenCalled();
  await settle();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "/api/wines/matches",
    expect.objectContaining({
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({ siteId: "home", wine }),
    }),
  );
  rerender(<WineMatches {...props} wine={{ ...wine, notes: "unrelated edit" }} />);
  await settle();
  expect(fetch).toHaveBeenCalledOnce();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it("offers retry after a stalled comparison and ignores the late response", async () => {
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  render(<WineMatches {...props} />);
  await settle();
  expect(screen.getByText("Checking for similar wines…")).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  const retry = screen.getByRole("button", { name: "Retry wine matches" });
  await act(async () => {
    pending.resolve(Response.json({ data: [match] }));
    await pending.promise;
  });
  expect(retry).toBeVisible();
  fireEvent.click(retry);
  await settle();
  expect(screen.getByRole("button", { name: /first/u })).toBeVisible();
});
it("immediately drops superseded results and ignores late successful and failed requests", async () => {
  const late = Promise.withResolvers<Response>();
  const failed = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
  const { rerender } = render(<WineMatches {...props} />);
  await settle();
  rerender(<WineMatches {...props} wine={{ ...wine, designation: "Reserve" }} />);
  await settle();
  rerender(<WineMatches {...props} />);
  await settle();
  expect(screen.getByRole("button", { name: /first/u })).toBeVisible();
  await act(async () => {
    late.resolve(Response.json({ data: [{ ...match, wineVintageId: "stale" }] }));
    failed.resolve(new Response(null, { status: 500 }));
    await Promise.all([late.promise, failed.promise]);
  });
  expect(screen.getByRole("button", { name: /first/u })).toBeVisible();
  expect(screen.queryByText("stale")).not.toBeInTheDocument();
  rerender(<WineMatches {...props} siteId="other" />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  await settle();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it("offers distinct choices for identical titles and excludes other sites and the original assignment", async () => {
  const second = { ...match, wineVintageId: " second / ? " };
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      data: [
        match,
        second,
        { ...match, wineVintageId: "current" },
        { ...match, siteId: "other", wineVintageId: "other-site" },
      ],
    }),
  );
  render(<WineMatches {...props} excludedId="current" />);
  await settle();
  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(screen.getAllByText("Matches on winery, grapes")).toHaveLength(2);
  expect(screen.getAllByText("Vintage — entered Unknown, stored 2022")).toHaveLength(2);
  expect(screen.queryByText("other-site")).not.toBeInTheDocument();
  expect(screen.queryByText("current")).not.toBeInTheDocument();
  expect(props.onSelect).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: /Use this wine: 2022 Rikard Shiraz, second/u }),
  );
  expect(props.onSelect).toHaveBeenCalledExactlyOnceWith({
    siteId: "home",
    wineVintageId: " second / ? ",
    brandName: null,
    appellation: null,
    designation: null,
    wineryName: "Rikard",
    displayName: "Rikard Shiraz",
    vintageYear: 2022,
    vintageLabel: "2022",
    vintageStatus: "year",
    region: "Orange",
    grapeVarieties: ["Shiraz"],
  });
});

it("distinguishes a failed check from an empty search and retries without choosing a wine", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ data: [{ ...match, wineVintageId: "" }] }),
  );
  render(<WineMatches {...props} />);
  await settle();
  expect(screen.getByText(/Couldn’t check/u)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry wine matches" }));
  await settle();
  expect(screen.getByRole("button", { name: /first/u })).toBeVisible();
  expect(props.onSelect).not.toHaveBeenCalled();
});
