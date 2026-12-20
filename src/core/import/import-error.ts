/**
 * The error raised when a file cannot be imported.
 * @packageDocumentation
 */

/** A file that cannot be imported; its message is shown to the user verbatim. */
export class ImportError extends Error {
  /**
   * Creates the error.
   * @param userMessage - The user-facing explanation, shown verbatim.
   */
  public constructor(userMessage: string) {
    super(userMessage);
    this.name = "ImportError";
  }
}
