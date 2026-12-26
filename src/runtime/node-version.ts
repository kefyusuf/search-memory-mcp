/** Node versions supported by package.json engines (>=22.22.2 <26). */
export function isSupportedNodeVersion(version: string): boolean {
  const [major, minor = 0, patch = 0] = version.replace(/^v/, "").split(".").map(Number);
  if (major === 22) {
    if (minor !== 22) return minor > 22;
    return patch >= 2;
  }
  return major > 22 && major <= 25;
}
