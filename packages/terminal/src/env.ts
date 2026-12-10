/** The env of a plain shell: the Kedalion process env without any `KEDALION_*` variable, plus the profile env. */
export function plainShellEnv(
  base: Record<string, string | undefined>,
  profileEnv?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || k.toUpperCase().startsWith("KEDALION_")) continue;
    out[k] = v;
  }
  return { ...out, ...profileEnv };
}
