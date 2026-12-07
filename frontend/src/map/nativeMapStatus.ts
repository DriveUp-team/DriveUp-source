/** Debug status is optional on older/release APKs. Never infer an SDK error from a slow start. */
export function nativeMapSdkFailure(
  value: unknown,
  owner: string,
  revision: number,
): boolean | null {
  const status = value as Record<string, unknown> | null;
  if (
    !status ||
    status.owner !== owner ||
    status.revision !== revision ||
    status.visible !== true
  )
    return null;
  const sdk = status.sdk as Record<string, unknown> | null;
  if (!sdk || typeof sdk.failed !== "boolean") return null;
  if (sdk.phase === "FAILED" && sdk.failed === true) return true;
  if (
    sdk.failed === false &&
    ((sdk.phase === "READY" && status.ready === true) ||
      sdk.phase === "STARTING")
  )
    return false;
  return null;
}
