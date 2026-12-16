import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeEventSource, item } from "./test/fakeEventSource";
import { clearTranscriptCache, DEFAULT_ITEM_LIMIT, getItemLimit, setItemLimit, useTranscript } from "./useTranscript";

beforeEach(() => {
  localStorage.clear();
  FakeEventSource.instances = [];
  clearTranscriptCache();
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => vi.unstubAllGlobals());

it("restores a session's loaded conversation from cache when it is selected again", () => {
  const { result, rerender } = renderHook(({ id }) => useTranscript(id), { initialProps: { id: "a" as string | null } });
  const first = item({ text: "one" });
  FakeEventSource.latest().emit("item", first);
  rerender({ id: "b" });
  expect(result.current.items).toEqual([]);
  rerender({ id: "a" });
  expect(result.current.items).toEqual([first]); // present before the new stream sends anything
});

it("resumes after the newest cached event instead of replaying the whole transcript", () => {
  const { rerender } = renderHook(({ id }) => useTranscript(id), { initialProps: { id: "a" as string | null } });
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/a/stream");
  const one = item();
  const two = item();
  FakeEventSource.latest().emit("item", one);
  FakeEventSource.latest().emit("item", two);
  rerender({ id: "b" });
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/b/stream"); // nothing cached: full load
  rerender({ id: "a" });
  expect(FakeEventSource.latest().url).toBe(`/api/hub/sessions/a/stream?after=${two.seq}`);
});

it("does not duplicate cached items when the server replays the transcript", () => {
  const { result, rerender } = renderHook(({ id }) => useTranscript(id), { initialProps: { id: "a" as string | null } });
  const first = item({ text: "one" });
  FakeEventSource.latest().emit("item", first);
  rerender({ id: "b" });
  rerender({ id: "a" });
  const next = item({ text: "two" });
  FakeEventSource.latest().emit("item", first);
  FakeEventSource.latest().emit("item", next);
  expect(result.current.items.map((i) => i.key)).toEqual([first.key, next.key]);
});

it("renders only the newest items by default and loads more on request", () => {
  const { result } = renderHook(() => useTranscript("a"));
  const total = DEFAULT_ITEM_LIMIT * 2 + 5;
  const all = Array.from({ length: total }, (_, i) => item({ text: `m${i}` }));
  for (const it of all) FakeEventSource.latest().emit("item", it);
  expect(result.current.items).toHaveLength(DEFAULT_ITEM_LIMIT);
  expect(result.current.items[result.current.items.length - 1]).toEqual(all[all.length - 1]);
  expect(result.current.hiddenCount).toBe(total - DEFAULT_ITEM_LIMIT);
  act(() => result.current.loadMore());
  expect(result.current.items).toHaveLength(DEFAULT_ITEM_LIMIT * 2);
  act(() => result.current.loadMore());
  expect(result.current.items).toHaveLength(total);
  expect(result.current.hiddenCount).toBe(0);
});

it("resets the window when switching sessions", () => {
  const { result, rerender } = renderHook(({ id }) => useTranscript(id), { initialProps: { id: "a" } });
  for (let i = 0; i < DEFAULT_ITEM_LIMIT + 10; i++) FakeEventSource.latest().emit("item", item());
  act(() => result.current.loadMore());
  expect(result.current.hiddenCount).toBe(0);
  rerender({ id: "b" });
  rerender({ id: "a" });
  expect(result.current.items).toHaveLength(DEFAULT_ITEM_LIMIT);
  expect(result.current.hiddenCount).toBe(10);
});

it("uses the configured limit for the window and for each load-more page", () => {
  setItemLimit(20);
  const { result } = renderHook(() => useTranscript("a"));
  for (let i = 0; i < 50; i++) FakeEventSource.latest().emit("item", item());
  expect(result.current.items).toHaveLength(20);
  expect(result.current.hiddenCount).toBe(30);
  act(() => result.current.loadMore());
  expect(result.current.items).toHaveLength(40);
});

it("falls back to the default for a missing or invalid stored limit", () => {
  expect(getItemLimit()).toBe(DEFAULT_ITEM_LIMIT);
  localStorage.setItem("fyrd.transcriptItemLimit", "3");
  expect(getItemLimit()).toBe(DEFAULT_ITEM_LIMIT);
  localStorage.setItem("fyrd.transcriptItemLimit", "abc");
  expect(getItemLimit()).toBe(DEFAULT_ITEM_LIMIT);
  setItemLimit(250);
  expect(getItemLimit()).toBe(250);
});

it("never returns the previous session's items, not even in the first render after a switch", () => {
  const renders: { id: string | null; keys: string[] }[] = [];
  const { rerender } = renderHook(
    ({ id }) => {
      const t = useTranscript(id);
      renders.push({ id, keys: t.items.map((i) => i.key) });
      return t;
    },
    { initialProps: { id: "a" as string | null } },
  );
  const first = item({ text: "from a" });
  FakeEventSource.latest().emit("item", first);
  rerender({ id: "b" });
  const b = item({ text: "from b" });
  FakeEventSource.latest().emit("item", b);
  rerender({ id: null });
  expect(renders.filter((r) => r.id === "b" || r.id === null).flatMap((r) => r.keys)).not.toContain(first.key);
  expect(renders.filter((r) => r.id === "b").some((r) => r.keys.includes(b.key))).toBe(true);
});
