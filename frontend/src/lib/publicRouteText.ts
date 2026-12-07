/** Keep source/limits readable without exposing internal experiment identifiers. */
export function publicRouteText(text: string): string {
  return text
    .replace(/\b(?:(?:SHORT|AS)-\d{3}|(?:ML|LG|XL|S|L|M)\d{2})\b/g, "")
    .replace(/REPLAY\s*/g, "저장 경로 ")
    .replace(/\s+·/g, " ·")
    .trim();
}
