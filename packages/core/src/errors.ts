export type SshManagerLocale = "zh" | "en";

export class SshManagerError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(`[${code}] ${message}`, options);
    this.name = "SshManagerError";
    this.code = code;
  }
}

export function localize(locale: SshManagerLocale, zh: string, en: string): string {
  return locale === "en" ? en : zh;
}
