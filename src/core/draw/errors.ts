/**
 * Error types raised by drawing operations.
 * @packageDocumentation
 */

/** A drawing operation that cannot be performed; its message is shown to the user verbatim. */
export class DrawOpError extends Error {
  /**
   * Creates the error.
   * @param userMessage - The user-facing explanation, shown verbatim.
   */
  public constructor(userMessage: string) {
    super(userMessage);
    this.name = "DrawOpError";
  }
}
