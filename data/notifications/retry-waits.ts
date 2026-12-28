/**
 * The waits after each failed attempt to send, as for event rule deliveries. The
 * attempt after the last wait is the last one.
 */
export const RETRY_WAITS_SECONDS = [30, 60, 5 * 60, 30 * 60, 2 * 60 * 60];
