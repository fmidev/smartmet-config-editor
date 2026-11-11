import { createHmac, randomBytes } from "node:crypto";

/**
 * Secret handling. Secret values are replaced by a `Secret` while a file is parsed, so the raw
 * value never reaches a tree, a finding, a report or a log. Two secrets can still be compared
 * through their fingerprints, which use a key generated per process and never stored.
 */

const RUN_KEY = randomBytes(32);

/** A redacted secret value. */
export class Secret {
  readonly fingerprint: string;

  constructor(value: string) {
    this.fingerprint = createHmac("sha256", RUN_KEY).update(value).digest("hex").slice(0, 16);
  }

  toString(): string {
    return "<secret>";
  }

  toJSON(): string {
    return "<secret>";
  }
}

// Setting names whose values are credentials. Deliberately broad: redacting a harmless value
// costs little, showing a password costs a lot.
const SECRET_NAME =
  /pass(wd|word)?|secret|token|api_?key|credential|conn(ection)?[_-]?str|connection-string|(^|[_.-])user(name)?([_.-]|$)|^user/i;

/** True if a setting with this name holds a credential. */
export function isSecretName(name: string | undefined): boolean {
  return name !== undefined && SECRET_NAME.test(name);
}

// Credentials embedded in otherwise ordinary strings.
const SECRET_VALUE = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/i, // scheme://user:password@host
  /\b(password|passwd|pwd)\s*=/i, // key=value connection strings
];

/** True if the string value embeds a credential. */
export function hasEmbeddedSecret(value: string): boolean {
  return SECRET_VALUE.some((re) => re.test(value));
}

/** Returns the value, or a Secret if the name or the value says it is a credential. */
export function redact(name: string | undefined, value: string, inherited = false): string | Secret {
  if (inherited || isSecretName(name) || hasEmbeddedSecret(value)) return new Secret(value);
  return value;
}
