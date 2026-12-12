/**
 * Builds an NPCI-compliant UPI payment deep link (`upi://pay?...`).
 *
 * Unlike `URLSearchParams`, this keeps `@` unencoded in `pa` (VPA) and uses
 * `%20` instead of `+` for spaces in `pn` and `tn`, because Indian UPI apps
 * (BHIM, Google Pay, PhonePe, Paytm) reject `%40` in `pa` and display literal
 * `+` characters in payee names/notes.
 */
export function buildUpiUri(upiId, payeeName, amount, note) {
  let rawUpi = String(upiId ?? "").trim();
  if (!rawUpi) return "";

  // Recover accidentally percent-encoded VPAs such as "9117275135%40Indie"
  if (rawUpi.includes("%")) {
    try {
      rawUpi = decodeURIComponent(rawUpi);
    } catch (_) {}
  }

  const cleanUpi = rawUpi.replace(/[\s&#?]+/g, "");
  if (!cleanUpi) return "";

  const cleanName =
    String(payeeName ?? "")
      .replace(/\s+/g, " ")
      .trim() || "KirayaHub";

  const params = [
    `pa=${cleanUpi}`,
    `pn=${encodeURIComponent(cleanName)}`,
  ];

  const numericAmount = Number(amount);
  if (Number.isFinite(numericAmount) && numericAmount > 0) {
    const rounded = Math.round(numericAmount * 100) / 100;
    const formattedAmount = Number.isInteger(rounded)
      ? String(rounded)
      : rounded.toFixed(2);
    params.push(`am=${formattedAmount}`);
  }

  params.push("cu=INR");

  const cleanNote = String(note ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 50);
  if (cleanNote) {
    params.push(`tn=${encodeURIComponent(cleanNote)}`);
  }

  return `upi://pay?${params.join("&")}`;
}
