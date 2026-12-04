/** The oldest Node.js major smack runs on. */
export const MIN_NODE = 22;

/** Why this Node.js is too old, or undefined. */
export function checkNodeVersion(version: string): string | undefined {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE
    ? undefined
    : `smack needs Node.js ${MIN_NODE} or newer, this is ${version} (on EL8/EL9: dnf module enable nodejs:${MIN_NODE})`;
}
