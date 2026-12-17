/**
 * Failed messages, by `error_code` only (spec C8; docs: sending-messages
 * "Failures"). `error_message` is shown only in Details. "Send again" is
 * always a new message with a new key: iSnap never resends a failed message.
 */
export interface FailureCopy {
  sentence: string;
  sendAgain: 'yes' | 'ask' | 'no';
  /** The line is the likely cause: link to the line panel. */
  lineLink: boolean;
}

const COPY: Record<string, FailureCopy> = {
  carrier_unavailable: { sentence: 'Not sent: the line could not send it within 48 hours.', sendAgain: 'yes', lineLink: true },
  no_terminal_ack: { sentence: 'Unknown: the device took it and never reported. It may have been delivered.', sendAgain: 'ask', lineLink: false },
  carrier_terminated: { sentence: 'Not sent: the line was terminated.', sendAgain: 'no', lineLink: true },
  line_offline_stale: { sentence: 'Not sent: the line stopped reporting and it waited too long.', sendAgain: 'yes', lineLink: true }, // N
  line_protect: { sentence: 'Not sent: the line stayed protected too long.', sendAgain: 'yes', lineLink: true }, // M
  line_down: { sentence: 'Not sent: the line stayed down too long.', sendAgain: 'yes', lineLink: true }, // M
};

export const NO_CODE: FailureCopy = { sentence: "The line's device reported it did not go.", sendAgain: 'yes', lineLink: false };
export const UNKNOWN_CODE: FailureCopy = { sentence: 'Not sent.', sendAgain: 'yes', lineLink: false };
export const ASK_SEND_AGAIN = 'Send it again anyway?';
export const NO_SMS_NOTE = 'This line cannot send SMS.';

export function failureCopy(code: string | null): FailureCopy {
  if (code === null) return NO_CODE;
  return COPY[code] ?? UNKNOWN_CODE;
}
