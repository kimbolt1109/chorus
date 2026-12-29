import type { Logger } from "./logger.js";

/**
 * Runs one piece of unattended work, such as one schedule of a timer tick. An error is logged and
 * goes no further, because nobody above a timer could handle it and it would end the server.
 * Returns whether the work went well.
 */
export function runGuarded(
  logger: Logger,
  message: string,
  fields: Record<string, unknown>,
  work: () => void,
): boolean {
  try {
    work();
    return true;
  } catch (error) {
    logger.error(message, { ...fields, error });
    return false;
  }
}
