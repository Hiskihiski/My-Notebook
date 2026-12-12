import { it, expect } from "vitest";
import { guardLeaving } from "./page";

it("asks before leaving only while something would be lost", () => {
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  let unsaved = false;
  guardLeaving(() => unsaved);
  expect(asks()).toBe(false);
  unsaved = true;
  expect(asks()).toBe(true);
  guardLeaving(null);
  expect(asks()).toBe(false);
});
