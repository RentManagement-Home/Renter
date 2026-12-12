import test from "node:test";
import assert from "node:assert/strict";
import { buildUpiUri } from "./upi-helpers.js";

test("preserves raw @ in VPA (no %40) and encodes spaces as %20 (no +) for BHIM/UPI apps", () => {
  const uri = buildUpiUri("9117275135@Indie", "Nishant Raj", 2176, "Rent March 2026 KH-101");
  assert.equal(
    uri,
    "upi://pay?pa=9117275135@Indie&pn=Nishant%20Raj&am=2176&cu=INR&tn=Rent%20March%202026%20KH-101"
  );
  assert.ok(!uri.includes("%40"), "UPI VPA must not encode @ as %40");
  assert.ok(!uri.includes("+"), "UPI parameters must not use + for spaces");
});

test("decodes accidentally percent-encoded VPA and collapses extra whitespace in note", () => {
  const uri = buildUpiUri(" 9117275135%40Indie ", "  Nishant   Raj  ", 2176.5, "Rent   KH-101 ");
  assert.equal(
    uri,
    "upi://pay?pa=9117275135@Indie&pn=Nishant%20Raj&am=2176.50&cu=INR&tn=Rent%20KH-101"
  );
});

test("omits amount when zero/invalid and returns empty string when UPI ID is missing", () => {
  assert.equal(buildUpiUri("", "Nishant Raj", 500, "Rent"), "");
  assert.equal(
    buildUpiUri("owner@upi", "", 0, ""),
    "upi://pay?pa=owner@upi&pn=KirayaHub&cu=INR"
  );
});
